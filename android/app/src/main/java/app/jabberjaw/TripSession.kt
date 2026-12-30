package app.jabberjaw

import android.content.Context
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Bundle

/**
 * The trip's media session: how Android Auto, the lock screen and headset buttons see the trip and
 * control it. It shows the story being told, whether the trip is playing or paused, and offers
 * Play, Pause, Skip, Stop and an Ask button, plus "Hey Google, play … on Jabberjaw", which arrives
 * as a search.
 *
 * The trip runs in the web app, so every control goes to `TripService.onControl`, which the bridge
 * (Bridge.kt) sets while the web app is open and passes on to it. When the web app is not open
 * (the app was closed, then the car asked to play), there is no trip to control: the session says
 * so, as an error the car shows, since an app in the background may not open its own screen.
 *
 * It is one session for the whole app, made on first use with `get(context)`.
 */
object TripSession {
    /** The media id of the one item Android Auto lists: starting a trip. */
    const val START_ID = "start"

    /** The custom action of the Ask button. */
    const val ACTION_ASK = "ask"

    private var session: MediaSession? = null

    /** The session, made on first use. Call on the main thread. */
    fun get(context: Context): MediaSession =
        session ?: MediaSession(context.applicationContext, "Jabberjaw").also { made ->
            made.setCallback(Callbacks)
            made.setPlaybackState(state(PlaybackState.STATE_STOPPED))
            session = made
        }

    /** The trip started, stopped, or was paused or resumed. */
    fun showPlaying(context: Context, isRunning: Boolean, isPaused: Boolean) {
        val current = get(context)
        current.isActive = isRunning
        val playing = if (isPaused) PlaybackState.STATE_PAUSED else PlaybackState.STATE_PLAYING
        current.setPlaybackState(state(if (isRunning) playing else PlaybackState.STATE_STOPPED))
    }

    /** Shows the story being told: its title, and its subject. */
    fun showStory(context: Context, title: String, subtitle: String) {
        get(context).setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitle.ifEmpty { "Jabberjaw" })
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, subtitle.ifEmpty { "Jabberjaw" })
                .build(),
        )
    }

    /** Shows a problem where the car shows the player, e.g. that the app has to be opened on the phone. */
    fun showProblem(message: String) {
        session?.setPlaybackState(
            PlaybackState.Builder(state(PlaybackState.STATE_ERROR))
                .setErrorMessage(PlaybackState.ERROR_CODE_APP_ERROR, message)
                .build(),
        )
    }

    /** A playback state with every action the trip offers, and the Ask button. */
    private fun state(state: Int): PlaybackState =
        PlaybackState.Builder()
            .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
            .setActions(
                PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                    PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_STOP or
                    PlaybackState.ACTION_PLAY_FROM_MEDIA_ID or PlaybackState.ACTION_PLAY_FROM_SEARCH,
            )
            .addCustomAction(
                PlaybackState.CustomAction.Builder(ACTION_ASK, "Ask for something", android.R.drawable.ic_btn_speak_now)
                    .build(),
            )
            .build()

    /** Passes a control to the web app, or says the app has to be opened when it is not. */
    private fun control(action: String, text: String? = null) {
        val passOn = TripService.onControl
        if (passOn != null) passOn(action, text) else showProblem("Open Jabberjaw on your phone to start a trip.")
    }

    /** What the car, the lock screen and headset buttons ask for. */
    private object Callbacks : MediaSession.Callback() {
        override fun onPlay() = control(TripService.ACTION_PLAY)

        override fun onPause() = control(TripService.ACTION_PAUSE)

        override fun onSkipToNext() = control(TripService.ACTION_SKIP)

        override fun onStop() = control(TripService.ACTION_STOP)

        override fun onPlayFromMediaId(mediaId: String?, extras: Bundle?) = control(TripService.ACTION_PLAY)

        /**
         * "Hey Google, play … on Jabberjaw": with words, a request for the stories to come; with
         * none ("play Jabberjaw"), just play.
         */
        override fun onPlayFromSearch(query: String?, extras: Bundle?) {
            val request = query?.trim().orEmpty()
            if (request.isEmpty()) control(TripService.ACTION_PLAY) else control(TripService.ACTION_REQUEST, request)
        }

        override fun onCustomAction(action: String, extras: Bundle?) {
            if (action == ACTION_ASK) control(TripService.ACTION_ASK)
        }
    }
}
