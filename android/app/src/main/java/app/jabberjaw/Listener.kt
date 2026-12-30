package app.jabberjaw

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Hears one spoken request, e.g. "more about old factories", with Android's speech recognizer
 * (https://developer.android.com/reference/android/speech/SpeechRecognizer), for the web app's
 * Speak button and the Ask button on the notification and in Android Auto: the app's web view has
 * no speech recognition of its own.
 *
 * `listen` calls back once: with what was heard, or with a sentence saying why nothing was. It
 * needs the microphone permission, which the caller asks for. Call it on the main thread.
 */
class Listener(private val context: Context) {
    private var recognizer: SpeechRecognizer? = null

    fun hasPermission() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun listen(onHeard: (String) -> Unit, onFailed: (String) -> Unit) {
        if (!hasPermission()) return onFailed("Allow Jabberjaw to use the microphone, then try again.")

        if (!SpeechRecognizer.isRecognitionAvailable(context)) return onFailed("This phone can't recognize speech.")

        cancel()
        val made = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = made
        var isAnswered = false
        val answer = { action: () -> Unit ->
            if (!isAnswered) {
                isAnswered = true
                made.destroy()
                if (recognizer === made) recognizer = null
                action()
            }
        }

        made.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle?) {
                val heard = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()
                answer { if (heard.isNullOrEmpty()) onFailed("I didn't hear anything. Try again.") else onHeard(heard) }
            }

            override fun onError(error: Int) = answer { onFailed(describe(error)) }

            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        made.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName),
        )
    }

    /** Stops listening, without calling back. */
    fun cancel() {
        recognizer?.destroy()
        recognizer = null
    }

    private fun describe(error: Int): String = when (error) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "I didn't hear anything. Try again."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Allow Jabberjaw to use the microphone, then try again."
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Couldn't hear that: no connection."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "The microphone is busy. Try again in a moment."
        else -> "Couldn't hear that (error $error)."
    }
}
