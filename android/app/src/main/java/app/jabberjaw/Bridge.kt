package app.jabberjaw

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import kotlinx.coroutines.CoroutineScope
import org.json.JSONObject

/** The version of the bridge, which the web app reads to know what this build offers (src/native.ts). */
private const val BRIDGE_VERSION = 1

/** How often, at most, Android sends a location: every 2 seconds, or 5 meters. */
private const val LOCATION_INTERVAL_MS = 2_000L
private const val LOCATION_MIN_DISTANCE_M = 5f

/** The request code for asking for the location and notification permissions. */
const val PERMISSIONS_REQUEST = 1

/**
 * The bridge between the web app and the phone: the web app calls the methods marked
 * `@JavascriptInterface`, as `window.JabberjawAndroid`, and this sends it events back. The web
 * app's side, and the list of methods and events, is src/native.ts: keep the two in step, and
 * never change what an existing method or event means, since the web app is updated far more
 * often than the app is installed.
 *
 * It lends the web app what a web page cannot do with the phone locked: GPS, speech, timers that
 * keep running, and the trip's notification (TripService), which keeps the app alive.
 *
 * The methods are only obeyed, and events only sent, while the web view shows a page from the
 * Jabberjaw server, so that no other site it opens, such as the sign-in pages, can use them.
 */
class Bridge(
    private val activity: Activity,
    private val web: WebView,
    scope: CoroutineScope,
    private val server: () -> String,
    private val onChooseServer: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val timers = mutableMapOf<String, Runnable>()
    private val speaker = Speaker(activity, scope, server) { id -> send(JSONObject().put("type", "speechDone").put("id", id)) }
    private val locations = activity.getSystemService(LocationManager::class.java)

    /** Whether the web app wants locations, so they start once the permission is granted. */
    private var isLocationWanted = false
    private var isListening = false
    private var isPaused = false

    private val locationListener = LocationListener { location -> send(fixEvent(location)) }

    init {
        TripService.onControl = { action ->
            val pauseOrPlay = if (isPaused) "play" else "pause"
            send(JSONObject().put("type", "control").put("action", if (action == TripService.TOGGLE_PAUSE) pauseOrPlay else action))
        }
    }

    @JavascriptInterface
    fun version(): Int = BRIDGE_VERSION

    /** The app's own version, e.g. "0.1.42", for the web app's settings. */
    @JavascriptInterface
    fun appVersion(): String = activity.packageManager.getPackageInfo(activity.packageName, 0).versionName ?: ""

    /** Asks which Jabberjaw server the app should open. */
    @JavascriptInterface
    fun chooseServer() = onMain { onChooseServer() }

    @JavascriptInterface
    fun startLocation() = onMain {
        isLocationWanted = true
        if (hasLocationPermission()) listen() else askForPermissions()
    }

    @JavascriptInterface
    fun stopLocation() = onMain {
        isLocationWanted = false
        if (isListening) locations.removeUpdates(locationListener)
        isListening = false
    }

    @JavascriptInterface
    fun speak(id: String, text: String, rate: Double) = onMain { speaker.speak(id, text, rate.toFloat()) }

    @JavascriptInterface
    fun prepareServerSpeech(id: String, text: String, voice: String, storyId: String) =
        onMain { speaker.prepareServerSpeech(id, text, voice, storyId) }

    @JavascriptInterface
    fun playServerSpeech(id: String, rate: Double) = onMain { speaker.playServerSpeech(id, rate.toFloat()) }

    @JavascriptInterface
    fun stopSpeech() = onMain {
        speaker.stop()
        setPaused(false)
    }

    @JavascriptInterface
    fun pauseSpeech() = onMain {
        speaker.pause()
        setPaused(true)
    }

    @JavascriptInterface
    fun resumeSpeech() = onMain {
        speaker.resume()
        setPaused(false)
    }

    @JavascriptInterface
    fun setTimer(id: String, ms: Double) = onMain {
        val timer = Runnable {
            timers.remove(id)
            send(JSONObject().put("type", "timer").put("id", id))
        }
        timers[id] = timer
        main.postDelayed(timer, ms.toLong().coerceAtLeast(0))
    }

    @JavascriptInterface
    fun clearTimer(id: String) = onMain { timers.remove(id)?.let(main::removeCallbacks) }

    @JavascriptInterface
    fun tripStarted() = onMain {
        if (!hasNotificationPermission()) askForPermissions()
        TripService.start(activity)
    }

    @JavascriptInterface
    fun tripStopped() = onMain { TripService.stop(activity) }

    @JavascriptInterface
    fun nowPlaying(title: String, subtitle: String) = onMain { TripService.show(title, subtitle) }

    /** The answer to `askForPermissions`, passed on by the activity. */
    fun onPermissionsAnswered() {
        if (!isLocationWanted) return

        if (hasLocationPermission()) {
            listen()

            // The trip's service started before the permission was given, so without GPS: give it GPS now.
            if (TripService.isRunning) TripService.start(activity)
        } else {
            send(
                JSONObject().put("type", "locationError")
                    .put("message", "Jabberjaw needs your location to tell you about where you are."),
            )
        }
    }

    /** Stops everything: the activity is going away. */
    fun shutdown() {
        stopLocation()
        timers.values.forEach(main::removeCallbacks)
        timers.clear()
        speaker.shutdown()
        TripService.onControl = null
    }

    @SuppressLint("MissingPermission") // Only called once hasLocationPermission() is true.
    private fun listen() {
        if (isListening) return

        isListening = true
        for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            if (locations.isProviderEnabled(provider)) {
                locations.requestLocationUpdates(
                    provider, LOCATION_INTERVAL_MS, LOCATION_MIN_DISTANCE_M, locationListener, Looper.getMainLooper(),
                )
            }
        }
    }

    private fun fixEvent(location: Location): JSONObject {
        val fix = JSONObject()
            .put("type", "fix")
            .put("lat", location.latitude)
            .put("lon", location.longitude)
            .put("time", location.time)
        if (location.hasAccuracy()) fix.put("accuracy", location.accuracy.toDouble())
        if (location.hasBearing()) fix.put("heading", location.bearing.toDouble())
        if (location.hasSpeed()) fix.put("speed", location.speed.toDouble())
        return fix
    }

    private fun setPaused(paused: Boolean) {
        isPaused = paused
        TripService.showPaused(paused)
    }

    private fun hasLocationPermission() =
        activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun hasNotificationPermission() =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun askForPermissions() {
        val wanted = buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }.filter { activity.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (wanted.isNotEmpty()) activity.requestPermissions(wanted.toTypedArray(), PERMISSIONS_REQUEST)
    }

    /** Whether the web view shows a page from the Jabberjaw server, which alone may use the bridge. */
    private fun isServerPage() = originOf(web.url) == server()

    /** Runs a call from the web app on the main thread, where the web view and Android's services live. */
    private fun onMain(action: () -> Unit) {
        main.post { if (isServerPage()) action() }
    }

    /** Sends the web app an event, as a `jabberjaw-native` DOM event (src/native.ts). */
    private fun send(event: JSONObject) {
        main.post {
            if (isServerPage()) {
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('jabberjaw-native', { detail: $event }))", null)
            }
        }
    }
}
