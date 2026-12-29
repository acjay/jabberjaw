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
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * The trip's foreground service. The trip itself runs in the web app, in MainActivity's web view;
 * this keeps the app running while it does, with the screen off or another app open. It shows the
 * story being told in a notification, with buttons that the web app answers (Bridge.kt), and holds
 * a wake lock so that GPS, speech and the web app's timers keep going.
 *
 * Start it with `start(context)` and stop it with `stop(context)`. `onControl` receives the
 * notification's buttons.
 */
class TripService : Service() {
    companion object {
        private const val CHANNEL = "trip"
        private const val NOTIFICATION = 1
        private const val ACTION_STOP = "stop"
        private const val ACTION_SKIP = "skip"

        /** The notification's Pause or Resume button: which it is depends on whether speech is paused. */
        const val TOGGLE_PAUSE = "togglePause"

        /** The longest a trip keeps the phone awake: six hours, after which the wake lock lapses. */
        private const val WAKE_LOCK_MS = 6 * 60 * 60 * 1000L

        /** Called with the notification's button that was pressed: "stop", "skip" or TOGGLE_PAUSE. */
        var onControl: ((String) -> Unit)? = null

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
            running?.updateNotification()
        }

        fun showPaused(paused: Boolean) {
            isPaused = paused
            running?.updateNotification()
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action != null) {
            val control = onControl
            if (control != null) control(action) else if (action == ACTION_STOP) stopSelf()
            return START_NOT_STICKY
        }

        if (running == null) {
            title = "Starting a trip"
            subtitle = ""
            isPaused = false
        }

        running = this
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
        if (running === this) running = null
        super.onDestroy()
    }

    /** Shows the notification, as a location service too once the location permission is given. */
    private fun goForeground() {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Trip", NotificationManager.IMPORTANCE_LOW))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val hasLocation = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
                (if (hasLocation) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0)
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
            .addAction(button(if (isPaused) "Resume" else "Pause", TOGGLE_PAUSE, 1))
            .addAction(button("Skip", ACTION_SKIP, 2))
            .addAction(button("Stop", ACTION_STOP, 3))
            .build()
    }

    private fun button(label: String, action: String, requestCode: Int): Notification.Action {
        val intent = PendingIntent.getService(
            this, requestCode, Intent(this, TripService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Action.Builder(null, label, intent).build()
    }
}
