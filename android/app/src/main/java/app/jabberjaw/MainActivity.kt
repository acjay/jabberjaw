package app.jabberjaw

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * The app's one screen: Start and Stop, the story being told, and the settings. The trip itself
 * runs in TripService, so it carries on when this screen is gone.
 */
class MainActivity : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var settings: Settings

    private val lengths = listOf("short" to "Short (~30 s)", "medium" to "Medium (~1 min)", "long" to "Long (~2 min)")
    private val modes = listOf("auto" to "Tell from speed", "driving" to "Driving", "walking" to "Walking")
    private var voices = listOf("device" to "This phone's voice")


    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        settings = Settings(this)

        bindText(R.id.server, settings.server) { settings.server = it }
        bindText(R.id.styleNotes, settings.styleNotes) { settings.styleNotes = it }
        bindText(R.id.accessClientId, settings.accessClientId) { settings.accessClientId = it }
        bindText(R.id.accessClientSecret, settings.accessClientSecret) { settings.accessClientSecret = it }
        bindChoice(R.id.length, lengths, settings.length) { settings.length = it }
        bindChoice(R.id.mode, modes, settings.mode) { settings.mode = it }
        bindChoice(R.id.voice, voices, settings.voice) { settings.voice = it }

        findViewById<Button>(R.id.startStop).setOnClickListener {
            saveTyped()
            if (TripService.state.value.running) TripService.stop(this) else checkSignInThenStart()
        }

        findViewById<Button>(R.id.openWeb).setOnClickListener {
            saveTyped()
            startActivity(Intent(this, WebActivity::class.java))
        }

        findViewById<TextView>(R.id.version).text =
            "Version ${packageManager.getPackageInfo(packageName, 0).versionName}"

        findViewById<Button>(R.id.forget).setOnClickListener {
            settings.forgetTold()
            Toast.makeText(this, "Stories heard are forgotten.", Toast.LENGTH_SHORT).show()
        }

        scope.launch { TripService.state.collect(::show) }
    }

    override fun onResume() {
        super.onResume()
        loadVoices()
    }

    override fun onPause() {
        saveTyped()
        super.onPause()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun show(state: TripState) {
        if (state.needsSignIn) {
            TripService.signInOpened()
            signIn()
        }

        findViewById<Button>(R.id.startStop).text = if (state.running) "Stop" else "Start"
        findViewById<TextView>(R.id.status).text =
            if (state.storiesTold > 0) "${state.status} · ${state.storiesTold} told" else state.status
        findViewById<TextView>(R.id.error).apply {
            text = state.error
            visibility = if (state.error.isEmpty()) View.GONE else View.VISIBLE
        }
        findViewById<TextView>(R.id.title).text = state.title
        findViewById<TextView>(R.id.subject).text = state.subject
        findViewById<TextView>(R.id.text).text = state.text
    }

    /**
     * Asks the server something small first, so a missing or expired sign-in opens the sign-in page
     * rather than starting a trip that can't tell anything.
     */
    private fun checkSignInThenStart() = scope.launch {
        val signedIn = try {
            Api(settings).capabilities()
            true
        } catch (error: ApiException) {
            // Other problems, like no connection, show up in the trip, which keeps trying.
            !error.needsSignIn
        }

        if (signedIn) startTrip() else signIn()
    }

    private fun signIn() {
        Toast.makeText(this, "Sign in, then press Start again.", Toast.LENGTH_LONG).show()
        startActivity(Intent(this, WebActivity::class.java).putExtra(WebActivity.SIGN_IN, true))
    }

    /** Starts a trip once location (and, on Android 13 and later, notifications) are allowed. */
    private fun startTrip() {
        val wanted = buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }

        if (wanted.isEmpty()) TripService.start(this) else requestPermissions(wanted.toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            TripService.start(this)
        } else {
            Toast.makeText(this, "Jabberjaw needs your location to tell you about where you are.", Toast.LENGTH_LONG).show()
        }
    }

    /** The server's OpenAI voices, when it has them (`/api/capabilities`). */
    private fun loadVoices() = scope.launch {
        val capabilities = runCatching { Api(settings).capabilities() }.getOrNull() ?: return@launch
        val voice = capabilities.optJSONObject("voice") ?: return@launch
        if (!voice.optBoolean("server")) return@launch

        val names = voice.optJSONArray("serverVoices") ?: return@launch
        voices = listOf("device" to "This phone's voice") +
            (0 until names.length()).map { names.getString(it) }.map { it to "OpenAI: $it" }
        bindChoice(R.id.voice, voices, settings.voice) { settings.voice = it }
    }

    private fun saveTyped() {
        settings.server = findViewById<EditText>(R.id.server).text.toString()
        settings.styleNotes = findViewById<EditText>(R.id.styleNotes).text.toString()
        settings.accessClientId = findViewById<EditText>(R.id.accessClientId).text.toString()
        settings.accessClientSecret = findViewById<EditText>(R.id.accessClientSecret).text.toString()
        findViewById<EditText>(R.id.server).setText(settings.server)
    }

    private fun bindText(id: Int, value: String, save: (String) -> Unit) {
        findViewById<EditText>(id).apply {
            setText(value)
            setOnFocusChangeListener { _, focused -> if (!focused) save(text.toString()) }
        }
    }

    private fun bindChoice(id: Int, choices: List<Pair<String, String>>, value: String, save: (String) -> Unit) {
        findViewById<Spinner>(id).apply {
            adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item, choices.map { it.second })
            setSelection(choices.indexOfFirst { it.first == value }.coerceAtLeast(0))
            onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) =
                    save(choices[position].first)

                override fun onNothingSelected(parent: AdapterView<*>?) {}
            }
        }
    }
}
