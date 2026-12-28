package app.jabberjaw

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.File
import java.util.UUID
import kotlin.coroutines.resume

/**
 * Speaks a story as its text streams in, from the first sentence: in Android's own voice, or in
 * an OpenAI voice from the server (`/api/tts`), each chunk fetched while the one before plays.
 * If an OpenAI chunk fails, it's spoken in Android's voice instead.
 *
 * Use: `start(voice, storyId)`, then `push` text as it arrives, then `finish()`, which returns
 * once everything has been spoken. Playing starts as soon as the first chunk is ready, while the
 * rest of the text is still arriving. `stop()`, or cancelling the scope it was given, stops it.
 */
class Narrator(private val context: Context, private val api: Api, private val scope: CoroutineScope) {
    private val ready = CompletableDeferred<Boolean>()
    private val tts = TextToSpeech(context) { status -> ready.complete(status == TextToSpeech.SUCCESS) }
    private var chunker = Chunker(DEVICE_CHUNK_MIN_CHARS)
    private var queue = Channel<Deferred<Spoken>>(Channel.UNLIMITED)
    private var voice = "device"
    private var storyId: String? = null
    private var player: MediaPlayer? = null

    /**
     * The coroutine that plays the current story's chunks in order, as each is ready. It ends once
     * `finish()` has closed the queue and the last chunk has played. It is a `Deferred` rather than
     * a plain `Job` so that an error while playing reaches `finish()`'s caller instead of crashing
     * the app.
     */
    private var playback: Deferred<Unit>? = null

    /** A chunk, ready to play: an MP3 from the server, or text for Android's voice. */
    private sealed class Spoken {
        data class Audio(val file: File, val text: String) : Spoken()
        data class Words(val text: String) : Spoken()
    }

    fun start(voice: String, storyId: String?) {
        this.voice = voice
        this.storyId = storyId
        chunker = Chunker(if (voice == "device") DEVICE_CHUNK_MIN_CHARS else SERVER_CHUNK_MIN_CHARS)

        // A story that failed partway never reached finish(), so its playback is still waiting.
        playback?.cancel()
        val chunks = Channel<Deferred<Spoken>>(Channel.UNLIMITED)
        queue = chunks
        playback = scope.async { for (chunk in chunks) play(chunk.await()) }
    }

    fun push(text: String) = chunker.push(text).forEach(::enqueue)

    /** Speaks what's left, and returns once it's all been spoken. */
    suspend fun finish() {
        chunker.end().forEach(::enqueue)
        queue.close()
        playback?.await()
    }

    fun stop() {
        queue.cancel()
        playback?.cancel()
        tts.stop()
        player?.release()
        player = null
    }

    fun shutdown() {
        stop()
        tts.shutdown()
    }

    private fun enqueue(text: String) {
        val chosen = voice
        val story = storyId
        queue.trySend(
            scope.async {
                if (chosen == "device") return@async Spoken.Words(text)

                val file = File(context.cacheDir, "speech-${UUID.randomUUID()}.mp3")
                runCatching { api.speech(text, chosen, story, file) }
                    .map { Spoken.Audio(file, text) as Spoken }
                    .getOrElse { Spoken.Words(text) }
            },
        )
    }

    private suspend fun play(chunk: Spoken) {
        when (chunk) {
            is Spoken.Words -> say(chunk.text)
            is Spoken.Audio -> {
                playFile(chunk.file)
                chunk.file.delete()
            }
        }
    }

    /** Android's voice (https://developer.android.com/reference/android/speech/tts/TextToSpeech). */
    private suspend fun say(text: String) {
        if (!ready.await()) return

        suspendCancellableCoroutine { continuation ->
            val id = UUID.randomUUID().toString()
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}

                override fun onDone(utteranceId: String?) {
                    if (utteranceId == id && continuation.isActive) continuation.resume(Unit)
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    if (utteranceId == id && continuation.isActive) continuation.resume(Unit)
                }
            })
            continuation.invokeOnCancellation { tts.stop() }
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id)
        }
    }

    private suspend fun playFile(file: File) = suspendCancellableCoroutine { continuation ->
        val media = MediaPlayer()
        player = media
        val done = {
            media.release()
            if (player === media) player = null
            if (continuation.isActive) continuation.resume(Unit)
        }
        runCatching {
            media.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            media.setDataSource(file.path)
            media.setOnCompletionListener { done() }
            media.setOnErrorListener { _, _, _ -> done(); true }
            media.prepare()
            media.start()
        }.onFailure { done() }
        continuation.invokeOnCancellation { scope.launch { media.release() } }
    }
}
