package app.jabberjaw

import android.webkit.CookieManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Milliseconds to wait for the server to answer before giving up. */
private const val CONNECT_TIMEOUT_MS = 15_000
private const val READ_TIMEOUT_MS = 60_000

/**
 * The one call to the Jabberjaw API that the app makes itself: everything else goes through the
 * web app. The server's code is in server/api.ts, and its spec is at `<server>/api/openapi.json`.
 *
 * Requests carry the Cloudflare Access sign-in cookie that the web view got for the server, so
 * they are let through as the web app's own are.
 */
class Api(private val server: String) {
    /**
     * `POST /api/tts`: some text in an OpenAI voice, saved to `into` as MP3. With a `storyId`, the
     * server keeps the cost with that story; audio it has spoken before costs nothing. Throws
     * IOException when the server cannot be reached or does not answer with audio.
     */
    suspend fun speech(text: String, voice: String, storyId: String?, into: File): Unit =
        withContext(Dispatchers.IO) {
            val body = JSONObject().put("text", text).put("voice", voice)
            if (!storyId.isNullOrEmpty()) body.put("storyId", storyId)

            val url = "$server/api/tts"
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "audio/mpeg")
                CookieManager.getInstance().getCookie(url)?.let { setRequestProperty("Cookie", it) }
            }

            connection.outputStream.use { output -> output.write(body.toString().toByteArray()) }
            val status = connection.responseCode
            if (status !in 200..299) throw IOException("The server said $status to /api/tts")

            connection.inputStream.use { input -> into.outputStream().use { output -> input.copyTo(output) } }
            Unit
        }
}
