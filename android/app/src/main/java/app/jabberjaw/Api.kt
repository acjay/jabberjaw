package app.jabberjaw

import android.webkit.CookieManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** A failed request: the server's status and what it said, or why it couldn't be reached. */
class ApiException(message: String, val status: Int = 0) : IOException(message) {
    /** Cloudflare Access wants a sign-in: it redirects to its sign-in page, or the server can't check the one it has. */
    val needsSignIn get() = status in 300..399 || status == 401

    /** The listener has used up today's limit on new stories. */
    val overLimit get() = status == 429
}

/**
 * The Jabberjaw API, the same one the web app uses: its spec is at `<server>/api/openapi.json`,
 * and the server's code is in server/api.ts. Everything that decides what's told (the subjects,
 * the prompts, the model) is on the server, so this app tells whatever the server it points at
 * tells, a branch's preview included.
 *
 * Requests carry what Cloudflare Access needs to let them through: the service token from
 * Settings, if there is one, and the sign-in cookie the app's web view got for this server.
 * Each call throws ApiException when it fails.
 */
class Api(private val settings: Settings) {
    private val server get() = settings.server

    /** `GET /api/capabilities`: which OpenAI voices the server offers, and whether it keeps trips. */
    suspend fun capabilities(): JSONObject = JSONObject(request("GET", "/api/capabilities").readText())

    /**
     * `POST /api/story`: picks a subject near the traveler and streams its story, as one JSON event
     * a line (context, subject, title, text…, usage, done or error). Each event is handed to
     * `onEvent` as it arrives.
     */
    suspend fun story(storyRequest: JSONObject, onEvent: suspend (JSONObject) -> Unit) {
        val connection = request("POST", "/api/story", storyRequest)
        withContext(Dispatchers.IO) {
            connection.inputStream.bufferedReader().use { reader ->
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val line = reader.readLine() ?: break
                    if (line.isNotBlank()) onEvent(JSONObject(line))
                }
            }
        }
    }

    /**
     * `POST /api/tts`: some text in an OpenAI voice, saved to `into` as MP3. With `storyId`, the
     * server keeps the cost with that story; audio it has spoken before costs nothing.
     */
    suspend fun speech(text: String, voice: String, storyId: String?, into: File) {
        val body = JSONObject().put("text", text).put("voice", voice)
        if (storyId != null) body.put("storyId", storyId)
        val connection = request("POST", "/api/tts", body)
        withContext(Dispatchers.IO) {
            connection.inputStream.use { input -> into.outputStream().use { input.copyTo(it) } }
        }
    }

    /** `POST /api/trips`: starts keeping a trip. False when the server doesn't keep trips. */
    suspend fun startTrip(trip: JSONObject): Boolean =
        try {
            request("POST", "/api/trips", trip).readText()
            true
        } catch (error: ApiException) {
            if (error.status == 404 || error.status == 503) false else throw error
        }

    /** `PATCH /api/trips/{id}`: where the trip has been, where each story was told, and when it ended. */
    suspend fun updateTrip(id: String, update: JSONObject) {
        request("PATCH", "/api/trips/$id", update).readText()
    }

    /** One request, with Access's credentials; throws on anything but a 2xx answer. */
    private suspend fun request(method: String, path: String, body: JSONObject? = null): HttpURLConnection =
        withContext(Dispatchers.IO) {
            val url = "$server$path"
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 15_000
                readTimeout = 60_000
                instanceFollowRedirects = false
                setRequestProperty("Accept", "application/json, application/x-ndjson, audio/mpeg")
                CookieManager.getInstance().getCookie(url)?.let { setRequestProperty("Cookie", it) }
                if (settings.accessClientId.isNotEmpty()) {
                    setRequestProperty("CF-Access-Client-Id", settings.accessClientId)
                    setRequestProperty("CF-Access-Client-Secret", settings.accessClientSecret)
                }
            }

            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }

            val status = try {
                connection.responseCode
            } catch (error: IOException) {
                throw ApiException("Couldn't reach $server: ${error.message}")
            }

            // Access answers a request without credentials by redirecting it to its sign-in page.
            if (status in 300..399) {
                throw ApiException("Sign in to $server first.", status)
            }

            if (status !in 200..299) {
                val said = connection.errorStream?.bufferedReader()?.readText().orEmpty()
                val message = runCatching { JSONObject(said).optString("error") }.getOrNull().orEmpty().ifEmpty { said.take(200) }
                throw ApiException(if (status == 401 || status == 429) message else "The server said $status: $message", status)
            }

            connection
        }

    private suspend fun HttpURLConnection.readText(): String =
        withContext(Dispatchers.IO) { inputStream.bufferedReader().use { it.readText() } }
}
