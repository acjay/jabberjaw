package app.jabberjaw

/**
 * Plain logic, with no Android in it, so it can be tested on its own: splitting a story into
 * chunks to speak, and reading the server's address.
 */

/** The end of a sentence: its punctuation, any closing quotes or brackets, and the space after. */
private val SENTENCE_END = Regex("""[.!?…]["'”’)\]]*\s+""")

/**
 * The smallest chunk, in characters, spoken in the device's own voice: 1, so every sentence is
 * its own chunk and speaking starts as soon as the first sentence is complete.
 */
const val DEVICE_CHUNK_MIN_CHARS = 1

/**
 * The smallest chunk, in characters, sent to the server for an OpenAI voice: a few sentences,
 * since each chunk is one request and longer pieces sound smoother. It must match `minChars` in
 * the web app's src/narrator.ts, so both split a story into the same chunks and share saved audio.
 */
const val SERVER_CHUNK_MIN_CHARS = 220

/**
 * Collects streamed story text and hands back chunks to speak as soon as they're complete: each
 * sentence for the device's voice, or a few sentences of at least `minChars` for an OpenAI voice,
 * which sounds smoother in longer pieces and costs fewer requests. Splits the same way as the web
 * app (src/narrator.ts), so saved audio from one is reused by the other.
 */
class Chunker(private val minChars: Int) {
    private var buffer = ""

    /** Adds text, and returns the chunks it completed. */
    fun push(text: String): List<String> {
        buffer += text
        val chunks = mutableListOf<String>()
        var cut = 0
        for (sentenceEnd in SENTENCE_END.findAll(buffer)) {
            val end = sentenceEnd.range.last + 1
            if (end - cut >= minChars) {
                chunks += buffer.substring(cut, end).trim()
                cut = end
            }
        }

        buffer = buffer.substring(cut)
        return chunks.filter { it.isNotEmpty() }
    }

    /** No more text is coming: whatever is left, if anything. */
    fun end(): List<String> {
        val rest = buffer.trim()
        buffer = ""
        return if (rest.isEmpty()) emptyList() else listOf(rest)
    }
}

/** The production deployment, the app's default server. */
const val DEFAULT_SERVER = "https://jabberjaw.alanjay1.workers.dev"

/**
 * A server address as typed, made usable: https added when there's no scheme, and any path,
 * query or trailing slash dropped, so "claude-foo-jabberjaw.alanjay1.workers.dev/history" works.
 * Blank gives the default.
 */
fun normalizeServer(typed: String): String {
    val trimmed = typed.trim()
    if (trimmed.isEmpty()) return DEFAULT_SERVER

    val withScheme = if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(trimmed)) trimmed else "https://$trimmed"
    val schemeEnd = withScheme.indexOf("://") + 3
    val hostEnd = withScheme.indexOfAny(charArrayOf('/', '?', '#'), schemeEnd).let { if (it < 0) withScheme.length else it }
    return withScheme.substring(0, hostEnd).lowercase()
}

/** How many words a text has, for the trip's notes. */
fun wordCount(text: String): Int = text.split(Regex("\\s+")).count { it.isNotEmpty() }
