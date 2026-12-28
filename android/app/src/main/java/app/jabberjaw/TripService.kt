package app.jabberjaw

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date
import java.util.UUID

/** What the trip is doing, for the screen. */
data class TripState(
    val running: Boolean = false,
    val status: String = "Stopped",
    val title: String = "",
    val subject: String = "",
    val text: String = "",
    val error: String = "",
    val storiesTold: Int = 0,

    /** The trip stopped because the server wants a sign-in: the screen opens one. */
    val needsSignIn: Boolean = false,
)

/**
 * Live mode: follows GPS, and over and over asks the server for a story about where the listener
 * is, speaks it, and rests a few seconds. It runs as a foreground service, so it carries on with
 * the screen off or another app open. The trip is kept on the server, as the web app's are, so it
 * shows in Past trips.
 *
 * Start and stop it with `start(context)` and `stop(context)`; watch it through `state`.
 */
class TripService : Service() {
    companion object {
        private val mutableState = MutableStateFlow(TripState())
        val state: StateFlow<TripState> = mutableState.asStateFlow()

        /** The sign-in the state asked for has been opened. */
        fun signInOpened() {
            mutableState.value = mutableState.value.copy(needsSignIn = false)
        }

        private const val CHANNEL = "trip"
        private const val NOTIFICATION = 1
        private const val ACTION_STOP = "app.jabberjaw.STOP"

        /** Seconds of quiet between stories, as in the web app. */
        private const val GAP_MS = 4_000L

        /** Above this speed (m/s, about 7 mph), "auto" counts as driving. */
        private const val DRIVING_SPEED = 3.0

        /** How far apart the trail's points are, as in the web app. */
        private const val TRAIL_STEP_M = 15f

        fun start(context: Context) = context.startForegroundService(Intent(context, TripService::class.java))

        fun stop(context: Context) = context.startService(Intent(context, TripService::class.java).setAction(ACTION_STOP))
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var settings: Settings
    private lateinit var api: Api
    private lateinit var narrator: Narrator
    private var wakeLock: PowerManager.WakeLock? = null

    private var latest: Location? = null
    private val trail = mutableListOf<Location>()
    private val playbacks = JSONArray()
    private var tripId = UUID.randomUUID().toString()
    private var keepsTrips = false

    private val locationListener = LocationListener { location ->
        latest = location
        if (trail.lastOrNull()?.let { it.distanceTo(location) >= TRAIL_STEP_M } != false) trail += location
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (mutableState.value.running) return START_NOT_STICKY

        settings = Settings(this)
        api = Api(settings)
        narrator = Narrator(this, api, scope)
        goForeground()
        listenForLocation()
        wakeLock = (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jabberjaw:trip")
            .apply { acquire(6 * 60 * 60 * 1000L) }

        mutableState.value = TripState(running = true, status = "Finding where you are…")
        scope.launch { run() }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        // A stop can arrive when no trip was started, e.g. from an old notification.
        if (::narrator.isInitialized) {
            // Its own scope, so the trip's end is sent after this service's work is cancelled.
            CoroutineScope(Dispatchers.IO).launch { saveTrip(ended = true) }
            narrator.shutdown()
            (getSystemService(LOCATION_SERVICE) as LocationManager).removeUpdates(locationListener)
            wakeLock?.let { if (it.isHeld) it.release() }
        }

        mutableState.value = mutableState.value.copy(running = false, status = "Stopped")
        scope.cancel()
        super.onDestroy()
    }

    private suspend fun run() {
        while (latest == null) delay(500)

        keepsTrips = try {
            api.startTrip(tripStart())
        } catch (error: ApiException) {
            if (error.needsSignIn) return stopFor(error)
            false
        }

        // How many stories this trip has told. A try that told nothing does not count.
        var number = 0
        while (true) {
            try {
                if (tellOne(number + 1)) number++
                delay(GAP_MS)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: ApiException) {
                // Trying again won't help these: say why, and stop.
                if (error.needsSignIn || error.overLimit) return stopFor(error)
                tryAgainSoon(error)
            } catch (error: Exception) {
                tryAgainSoon(error)
            }
        }
    }

    private suspend fun tryAgainSoon(error: Exception) {
        mutableState.value = mutableState.value.copy(status = "Trying again soon", error = error.message ?: "$error")
        delay(15_000)
    }

    /** Ends the trip, saying why: a sign-in is needed, or today's limit is used up. */
    private fun stopFor(error: ApiException) {
        stopSelf()
        mutableState.value = mutableState.value.copy(error = error.message.orEmpty(), needsSignIn = error.needsSignIn)
    }

    /**
     * Asks for a story where the listener is, speaks it, and notes it. False if nothing was told.
     *
     * `number` is this story's place in the trip, counting from 1: one more than the stories told so
     * far. It is saved with the story's playback (as in the web app's `StoryPlayback`), so Past trips
     * can list the stories in the order they were heard.
     */
    private suspend fun tellOne(number: Int): Boolean {
        val fix = latest!!
        val storyId = UUID.randomUUID().toString()
        val voice = settings.voice
        var subjectId = ""
        var subjectName = ""
        var title = ""
        var startedAt = 0L
        var startedPos: Location? = null

        mutableState.value = mutableState.value.copy(status = "Looking around…", error = "")
        narrator.start(voice, if (keepsTrips) storyId else null)
        api.story(storyRequest(fix, storyId)) { event ->
            when (event.getString("type")) {
                "subject" -> event.getJSONObject("subject").let {
                    subjectId = it.getString("id")
                    subjectName = it.getString("name")
                }
                "title" -> {
                    title = event.getString("title")
                    startedAt = System.currentTimeMillis()
                    startedPos = latest
                    settings.addTold(subjectId, subjectName, title)
                    mutableState.value = mutableState.value.copy(status = "Telling", title = title, subject = subjectName, text = "")
                    updateNotification(title)
                }
                "text" -> {
                    val delta = event.getString("delta")
                    mutableState.value = mutableState.value.copy(text = mutableState.value.text + delta)
                    narrator.push(delta)
                }
                "error" -> mutableState.value = mutableState.value.copy(error = event.getString("message"))
            }
        }

        if (title.isEmpty()) return false

        narrator.finish()
        playbacks.put(
            JSONObject()
                .put("id", storyId)
                .put("number", number)
                .put("startedAt", startedAt)
                .put("startedPos", point(startedPos ?: fix))
                .put("endedAt", System.currentTimeMillis())
                .put("endedPos", point(latest ?: fix)),
        )
        mutableState.value = mutableState.value.copy(status = "Resting", storiesTold = number)
        saveTrip(ended = false)
        return true
    }

    /** The story request, as the web app makes it (src/trip.ts). */
    private fun storyRequest(fix: Location, storyId: String): JSONObject {
        val request = JSONObject()
            .put("position", point(fix))
            .put("mode", mode(fix))
            .put("length", settings.length)
            .put("told", JSONArray(settings.told().take(50)))
            .put("storyId", storyId)
        if (fix.hasBearing()) request.put("heading", fix.bearing.toDouble())
        if (fix.hasSpeed()) request.put("speed", fix.speed.toDouble())
        if (settings.styleNotes.isNotBlank()) request.put("styleNotes", settings.styleNotes)
        if (keepsTrips) request.put("tripId", tripId)
        return request
    }

    private fun mode(fix: Location?): String =
        settings.mode.takeIf { it != "auto" } ?: if ((fix?.speed ?: 0f) > DRIVING_SPEED) "driving" else "walking"

    private fun tripStart() = JSONObject()
        .put("id", tripId)
        .put("startedAt", System.currentTimeMillis())
        .put("source", "gps")
        .put("mode", mode(latest))
        .put("label", "Live on Android, ${DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date())}")

    /** Sends the trail and where each story was told, as the web app does (src/trip-record.ts). */
    private suspend fun saveTrip(ended: Boolean) {
        if (!keepsTrips) return

        val update = JSONObject()
            .put("trail", JSONArray(trail.takeLast(50_000).map(::point)))
            .put("stories", playbacks)
        if (ended) update.put("endedAt", System.currentTimeMillis())
        runCatching { api.updateTrip(tripId, update) }
    }

    private fun point(location: Location) = JSONObject().put("lat", location.latitude).put("lon", location.longitude)

    // Lint cannot see that MainActivity only starts the trip once location is granted, so it would
    // warn that this call can fail without it. Android ends the app's process if the permission is
    // revoked later, so the service never runs without it.
    @SuppressLint("MissingPermission")
    private fun listenForLocation() {
        val manager = getSystemService(LOCATION_SERVICE) as LocationManager
        for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            if (!manager.isProviderEnabled(provider)) continue

            manager.getLastKnownLocation(provider)?.let { if (latest == null) latest = it }
            manager.requestLocationUpdates(provider, 2_000L, 5f, locationListener, Looper.getMainLooper())
        }
    }

    private fun goForeground() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Trip", NotificationManager.IMPORTANCE_LOW))
        val type =
            ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION, notification("Starting a trip"), type)
        } else {
            startForeground(NOTIFICATION, notification("Starting a trip"))
        }
    }

    private fun updateNotification(text: String) =
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(text))

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, TripService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("Jabberjaw")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
    }
}
