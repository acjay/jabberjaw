package app.jabberjaw

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import java.io.File
import java.util.UUID

/**
 * The phone's speech, for the web app's narrator (src/narrator.ts), which decides what is said and
 * when, one chunk at a time. Each chunk is spoken in Android's own voice, or played as an OpenAI
 * voice's audio from the server's `/api/tts`, fetched ahead while earlier chunks play. When an
 * OpenAI chunk cannot be fetched, its text is spoken in Android's voice instead.
 *
 * Every chunk has an id from the web app. `onStarted` is called with it once the chunk is heard,
 * after any fetch, and `onDone` once it has been spoken, or given up on. They run on the main
 * thread, as do all of this class's methods.
 */
class Speaker(
    private val context: Context,
    private val scope: CoroutineScope,
    private val server: () -> String,
    private val onStarted: (String) -> Unit,
    private val onDone: (String) -> Unit,
) {
    /** Android's voice (https://developer.android.com/reference/android/speech/tts/TextToSpeech), once it is ready. */
    private val isTtsReady = CompletableDeferred<Boolean>()
    private val tts = TextToSpeech(context) { status -> isTtsReady.complete(status == TextToSpeech.SUCCESS) }

    /** OpenAI chunks being fetched or fetched, by id: the MP3, or null when the fetch failed. */
    private val prepared = mutableMapOf<String, Prepared>()

    /** An OpenAI chunk: its text, for when its audio cannot be had, and the fetch of its audio. */
    private class Prepared(val text: String, val audio: Deferred<File?>)

    /** What is being spoken now, so that it can be paused and stopped. */
    private var current: Current? = null

    private sealed class Current {
        abstract val id: String

        /**
         * Android's voice is saying `text`. It cannot pause, so a pause stops it and a resume says it
         * again, under a new `utterance` id, so that the stopped attempt's report is not taken for
         * the new one's.
         */
        class Words(override val id: String, val text: String, val rate: Float) : Current() {
            var utterance = ""
        }

        class Audio(override val id: String, val player: MediaPlayer, val file: File) : Current()

        /** The audio is still being fetched. */
        class Waiting(override val id: String, val job: Job) : Current()
    }

    private var isPaused = false

    init {
        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                scope.launch {
                    val words = current as? Current.Words ?: return@launch
                    if (words.utterance == utteranceId) onStarted(words.id)
                }
            }

            override fun onDone(utteranceId: String?) = finishedOnMain(utteranceId)

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) = finishedOnMain(utteranceId)
        })
    }

    /** Says `text` in Android's voice. `rate` is the web app's speaking rate, where 1 is normal. */
    fun speak(id: String, text: String, rate: Float) {
        stopCurrent()
        current = Current.Words(id, text, rate)
        if (!isPaused) sayCurrent()
    }

    /** Starts fetching `text` in the OpenAI voice `voice`, to be played by `playServerSpeech`. */
    fun prepareServerSpeech(id: String, text: String, voice: String, storyId: String) {
        val audio = scope.async {
            val file = File(context.cacheDir, "speech-${UUID.randomUUID()}.mp3")
            runCatching { Api(server()).speech(text, voice, storyId, file) }
                .map { file }
                .getOrElse {
                    file.delete()
                    null
                }
        }
        prepared[id] = Prepared(text, audio)
    }

    /** Plays the chunk `prepareServerSpeech` fetched under `id`, or says its text if the fetch failed. */
    fun playServerSpeech(id: String, rate: Float) {
        stopCurrent()
        val chunk = prepared.remove(id) ?: return onDone(id)

        val job = scope.launch {
            val file = chunk.audio.await()
            if ((current as? Current.Waiting)?.id != id) {
                file?.delete()
                return@launch
            }

            if (file == null) speak(id, chunk.text, rate) else play(id, file)
        }
        current = Current.Waiting(id, job)
    }

    fun pause() {
        isPaused = true
        when (val playing = current) {
            is Current.Words -> tts.stop()
            is Current.Audio -> playing.player.pause()
            else -> {}
        }
    }

    fun resume() {
        isPaused = false
        when (val playing = current) {
            is Current.Words -> sayCurrent()
            is Current.Audio -> playing.player.start()
            else -> {}
        }
    }

    /** Stops speaking and forgets everything prepared, without calling `onDone`: the web app has moved on. */
    fun stop() {
        stopCurrent()
        prepared.values.forEach { chunk ->
            chunk.audio.cancel()
            if (chunk.audio.isCompleted && !chunk.audio.isCancelled) chunk.audio.getCompleted()?.delete()
        }
        prepared.clear()
        isPaused = false
    }

    fun shutdown() {
        stop()
        tts.shutdown()
    }

    private fun sayCurrent() {
        val words = current as? Current.Words ?: return
        scope.launch {
            if (!isTtsReady.await()) return@launch finished(words.id)

            if (current !== words || isPaused) return@launch

            words.utterance = UUID.randomUUID().toString()
            tts.setSpeechRate(words.rate)
            tts.speak(words.text, TextToSpeech.QUEUE_FLUSH, null, words.utterance)
        }
    }

    private fun play(id: String, file: File) {
        val player = MediaPlayer()
        current = Current.Audio(id, player, file)
        runCatching {
            player.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            player.setDataSource(file.path)
            player.setOnCompletionListener { finished(id) }
            player.setOnErrorListener { _, _, _ ->
                finished(id)
                true
            }
            player.prepare()
            if (!isPaused) player.start()
            onStarted(id)
        }.onFailure { finished(id) }
    }

    /** Android's voice reports from its own thread, for each attempt at saying a chunk. */
    private fun finishedOnMain(utteranceId: String?) {
        scope.launch {
            val words = current as? Current.Words ?: return@launch

            // A pause stops Android's voice, which then reports the chunk as done: it is not.
            if (words.utterance == utteranceId && !isPaused) finished(words.id)
        }
    }

    /** The chunk `id` is done, unless it was stopped in the meantime. */
    private fun finished(id: String) {
        val playing = current ?: return
        if (playing.id != id) return

        stopCurrent()
        onDone(id)
    }

    private fun stopCurrent() {
        when (val playing = current) {
            is Current.Words -> tts.stop()
            is Current.Audio -> {
                playing.player.release()
                playing.file.delete()
            }
            is Current.Waiting -> playing.job.cancel()
            null -> {}
        }
        current = null
    }
}
