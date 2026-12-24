package app.jabberjaw

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the listener chose, kept on the phone: which server, how stories are told, and the Access
 * service token, if the server needs one. Also the stories already heard, so they aren't repeated.
 */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("jabberjaw", Context.MODE_PRIVATE)

    /** The Jabberjaw deployment to use: production, or a branch's preview. */
    var server: String
        get() = prefs.getString("server", DEFAULT_SERVER)!!
        set(value) = prefs.edit().putString("server", normalizeServer(value)).apply()

    /** "device" for Android's own voice, or the name of an OpenAI voice, e.g. "ash". */
    var voice: String
        get() = prefs.getString("voice", "device")!!
        set(value) = prefs.edit().putString("voice", value).apply()

    /** "short", "medium" or "long". */
    var length: String
        get() = prefs.getString("length", "medium")!!
        set(value) = prefs.edit().putString("length", value).apply()

    /** "auto" (from speed), "driving" or "walking". */
    var mode: String
        get() = prefs.getString("mode", "auto")!!
        set(value) = prefs.edit().putString("mode", value).apply()

    var styleNotes: String
        get() = prefs.getString("styleNotes", "")!!
        set(value) = prefs.edit().putString("styleNotes", value).apply()

    /**
     * A Cloudflare Access service token's id and secret, sent with each request when set
     * (https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/). Without one,
     * the app uses the sign-in cookie from its web view.
     */
    var accessClientId: String
        get() = prefs.getString("accessClientId", "")!!
        set(value) = prefs.edit().putString("accessClientId", value.trim()).apply()

    var accessClientSecret: String
        get() = prefs.getString("accessClientSecret", "")!!
        set(value) = prefs.edit().putString("accessClientSecret", value.trim()).apply()

    /** Stories already heard, newest first, as the server's `told` wants them. */
    fun told(): List<JSONObject> {
        val saved = JSONArray(prefs.getString("told", "[]"))
        return (0 until saved.length()).map { saved.getJSONObject(it) }
    }

    fun addTold(subjectId: String, subjectName: String, title: String) {
        val story = JSONObject()
            .put("subjectId", subjectId)
            .put("subjectName", subjectName)
            .put("title", title)
            .put("at", System.currentTimeMillis())
        val kept = JSONArray().put(story)
        told().take(299).forEach { kept.put(it) }
        prefs.edit().putString("told", kept.toString()).apply()
    }

    fun forgetTold() = prefs.edit().remove("told").apply()
}
