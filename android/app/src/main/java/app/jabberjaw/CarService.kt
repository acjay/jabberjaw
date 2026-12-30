package app.jabberjaw

import android.media.MediaDescription
import android.media.browse.MediaBrowser
import android.os.Bundle
import android.service.media.MediaBrowserService

/**
 * What Android Auto connects to: Android Auto shows only media apps, and finds them by this service.
 * It hands the car the trip's media session (TripSession), whose player shows the story being told
 * and whose buttons control the trip, and lists one item, "Tell me about where I am", which starts
 * a trip.
 *
 * Any app may connect, as to any media app, and gets only what the car gets: the story's title,
 * and the trip's buttons.
 */
class CarService : MediaBrowserService() {
    companion object {
        private const val ROOT = "root"
    }

    override fun onCreate() {
        super.onCreate()
        sessionToken = TripSession.get(this).sessionToken
    }

    override fun onGetRoot(clientPackageName: String, clientUid: Int, rootHints: Bundle?) = BrowserRoot(ROOT, null)

    override fun onLoadChildren(parentId: String, result: Result<MutableList<MediaBrowser.MediaItem>>) {
        if (parentId != ROOT) {
            result.sendResult(mutableListOf())
            return
        }

        val start = MediaDescription.Builder()
            .setMediaId(TripSession.START_ID)
            .setTitle("Tell me about where I am")
            .setSubtitle("Start a trip, or carry on with the one going")
            .build()
        result.sendResult(mutableListOf(MediaBrowser.MediaItem(start, MediaBrowser.MediaItem.FLAG_PLAYABLE)))
    }
}
