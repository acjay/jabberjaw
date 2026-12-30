package app.jabberjaw

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * The trip's foreground service. The trip itself runs in the web app, in MainActivity's web view;
 * this keeps the app running while it does, with the screen off or another app open. It shows the
 * story being told in a notification, with buttons that the web app answers (Bridge.kt), and holds
 * a wake lock so that GPS, speech and the web app's timers keep going. It also keeps the trip's
 * media session (TripSession), which Android Auto and the lock screen show, up to date.
 *
 * Start it with `start(context)` and stop it with `stop(context)`. `onControl` receives the
 * notification's buttons, and the media session's.
 */
class TripService : Service() {
    companion object {
        private const val CHANNEL = "trip"
        private const val NOTIFICATION = 1
        const val ACTION_STOP = "stop"
        const val ACTION_SKIP = "skip"
        const val ACTION_PLAY = "play"
        const val ACTION_PAUSE = "pause"

        /** The Ask button: listen for a spoken request for the stories to come. */
        const val ACTION_ASK = "ask"

        /** A request already in words, e.g. from "Hey Google, play … on Jabberjaw". */
        const val ACTION_REQUEST = "request"

        /** The notification's Pause or Resume button: which it is depends on whether speech is paused. */
        const val TOGGLE_PAUSE = "togglePause"

        /** The longest a trip keeps the phone awake: six hours, after which the wake lock lapses. */
        private const val WAKE_LOCK_MS = 6 * 60 * 60 * 1000L

        /**
         * Called with the button that was pressed (one of the ACTION_ constants, or TOGGLE_PAUSE),
         * and, for ACTION_REQUEST, the request's words. Set by the bridge while the web app is open.
         */
        var onControl: ((action: String, text: String?) -> Unit)? = null

        /** The running service, if there is one. */
        private var running: TripService? = null

        val isRunning get() = running != null

        private var title = "Starting a trip"
        private var subtitle = ""
        private var isPaused = false

        /** Starts the service, or, if it is running, brings its notification up to date. */
        fun start(context: Context) = context.startForegroundService(Intent(context, TripService::class.java))

        fun stop(context: Context) = context.stopService(Intent(context, TripService::class.java))

        /** Shows the story being told in the notification. */
        fun show(title: String, subtitle: String) {
            this.title = title
            this.subtitle = subtitle
            running?.let { service ->
                TripSession.showStory(service, title, subtitle)
                service.updateNotification()
            }
        }

        fun showPaused(paused: Boolean) {
            isPaused = paused
            running?.let { service ->
                TripSession.showPlaying(service, isRunning = true, isPaused = paused)
                service.updateNotification()
            }
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action != null) {
            val control = onControl
            if (control != null) control(action, null) else if (action == ACTION_STOP) stopSelf()
            return START_NOT_STICKY
        }

        if (running == null) {
            title = "Starting a trip"
            subtitle = ""
            isPaused = false
        }

        running = this
        TripSession.showPlaying(this, isRunning = true, isPaused = isPaused)
        TripSession.showStory(this, title, subtitle)
        goForeground()
        if (wakeLock == null) {
            wakeLock = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jabberjaw:trip")
                .apply { acquire(WAKE_LOCK_MS) }
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        if (running === this) {
            running = null
            TripSession.showPlaying(this, isRunning = false, isPaused = false)
        }
        super.onDestroy()
    }

    /** Shows the notification, as a location service too once the location permission is given. */
    private fun goForeground() {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Trip", NotificationManager.IMPORTANCE_LOW))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val hasLocation = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            // The microphone, for the Ask button with the screen off: only once it is allowed, or starting fails.
            val hasMicrophone = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
                checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
                (if (hasLocation) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0) or
                (if (hasMicrophone) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
            startForeground(NOTIFICATION, notification(), type)
        } else {
            startForeground(NOTIFICATION, notification())
        }
    }

    private fun updateNotification() = getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification())

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(title)
            .setContentText(subtitle.ifEmpty { "Jabberjaw" })
            .setContentIntent(open)
            .setOngoing(true)
            // Shown as media controls, on the lock screen too, tied to the trip's media session.
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(TripSession.get(this).sessionToken)
                    .setShowActionsInCompactView(0, 1, 2),
            )
            .addAction(
                button(
                    if (isPaused) "Resume" else "Pause",
                    if (isPaused) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause,
                    TOGGLE_PAUSE,
                    1,
                ),
            )
            .addAction(button("Skip", android.R.drawable.ic_media_next, ACTION_SKIP, 2))
            .addAction(button("Ask", android.R.drawable.ic_btn_speak_now, ACTION_ASK, 4))
            .addAction(button("Stop", android.R.drawable.ic_menu_close_clear_cancel, ACTION_STOP, 3))
            .build()
    }

    private fun button(label: String, icon: Int, action: String, requestCode: Int): Notification.Action {
        val intent = PendingIntent.getService(
            this, requestCode, Intent(this, TripService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Action.Builder(Icon.createWithResource(this, icon), label, intent).build()
    }
}
