package app.jabberjaw

/** Plain logic, with no Android in it, so it can be tested on its own: reading server addresses. */

/** The production deployment, the app's default server. */
const val DEFAULT_SERVER = "https://jabberjaw.alanjay1.workers.dev"

/** A URL that starts with http:// or https://, in any case. */
private val WEB_SCHEME = Regex("^https?://", RegexOption.IGNORE_CASE)

/**
 * A server address as typed, made usable: https added when there is no scheme, and any path,
 * query or trailing slash dropped, so "claude-foo-jabberjaw.alanjay1.workers.dev/history" works.
 * Blank gives the default.
 */
fun normalizeServer(typed: String): String {
    val trimmed = typed.trim()
    if (trimmed.isEmpty()) return DEFAULT_SERVER

    val withScheme = if (WEB_SCHEME.containsMatchIn(trimmed)) trimmed else "https://$trimmed"
    val schemeEnd = withScheme.indexOf("://") + 3
    val hostEnd = withScheme.indexOfAny(charArrayOf('/', '?', '#'), schemeEnd).let { if (it < 0) withScheme.length else it }
    return withScheme.substring(0, hostEnd).lowercase()
}

/** The origin of a web page's URL, e.g. "https://example.dev" for "https://Example.dev/a?b", or null for any other URL. */
fun originOf(url: String?): String? {
    if (url == null || !WEB_SCHEME.containsMatchIn(url)) return null

    return normalizeServer(url)
}
