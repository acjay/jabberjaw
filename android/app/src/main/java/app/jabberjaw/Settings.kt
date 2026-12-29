package app.jabberjaw

import android.content.Context

/**
 * What the listener chose, kept on the phone: which server's web app to open. Everything else,
 * from the voice to the stories already heard, is the web app's, kept in its own storage.
 */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("jabberjaw", Context.MODE_PRIVATE)

    /** The Jabberjaw deployment to use: production, or a branch's preview. */
    var server: String
        get() = prefs.getString("server", DEFAULT_SERVER)!!
        set(value) = prefs.edit().putString("server", normalizeServer(value)).apply()
}
