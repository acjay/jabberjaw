package app.jabberjaw

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

/**
 * The app's one screen: the Jabberjaw web app, loaded fresh from the server on each launch, so
 * that the app is always as up to date as the web app. Signing in to Cloudflare Access, the trip
 * itself, Past trips and Test mode are all the web app's; the app lends it the phone's GPS and
 * speech through Bridge.kt, and keeps it running with the screen off through TripService.
 *
 * ## Design decisions
 *
 * - **The trip lives in this activity's web view,** so the activity must outlast the trip. It
 *   handles rotation itself rather than being recreated (see AndroidManifest.xml), Back moves the
 *   app to the background rather than closing it, and the web view is never paused when the screen
 *   goes off.
 * - **Which server to open** is the one native setting, so that the app can point at a branch's
 *   preview build. The web app asks for it through the bridge; the app also asks when the server
 *   cannot be reached.
 */
class MainActivity : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var settings: Settings
    private lateinit var web: WebView
    private lateinit var bridge: Bridge

    @SuppressLint("SetJavaScriptEnabled") // The web app is the whole interface; the bridge only answers the server's pages.
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = Settings(this)
        web = WebView(this)
        bridge = Bridge(this, web, scope, server = { settings.server }, onChooseServer = { chooseServer() })

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
        }

        // Keep the web app's process as important as the app's own, so Android does not stop it when the screen is off.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        web.addJavascriptInterface(bridge, "JabberjawAndroid")
        web.webViewClient = object : WebViewClient() {
            // Stay in the app for the sign-in pages too, so the sign-in cookie lands in its cookie store.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = false

            override fun onPageFinished(view: WebView, url: String) = CookieManager.getInstance().flush()

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) chooseServer("Couldn't open ${settings.server}: ${error.description}")
            }
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        setContentView(web)
        web.loadUrl(settings.server)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PERMISSIONS_REQUEST) bridge.onPermissionsAnswered()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Closing the activity would end a trip in progress, so leave the app running instead.
        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
    }

    override fun onDestroy() {
        bridge.shutdown()
        TripService.stop(this)
        web.destroy()
        scope.cancel()
        super.onDestroy()
    }

    /** Asks which Jabberjaw server to open, e.g. a branch's preview, and opens it. */
    private fun chooseServer(problem: String? = null) {
        val field = EditText(this).apply {
            setText(settings.server)
            setSingleLine()
        }
        AlertDialog.Builder(this)
            .setTitle("Jabberjaw server")
            .setMessage(problem ?: "Production, or a branch's preview build.")
            .setView(field)
            .setPositiveButton("Open") { _, _ -> open(field.text.toString()) }
            .setNeutralButton("Production") { _, _ -> open(DEFAULT_SERVER) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun open(server: String) {
        settings.server = server
        web.loadUrl(settings.server)
    }
}
