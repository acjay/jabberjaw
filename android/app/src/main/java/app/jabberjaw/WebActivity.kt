package app.jabberjaw

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast

/**
 * The web app, from the same server the trip uses: for signing in to Cloudflare Access, whose
 * cookie the trip's requests then carry (Api.kt), and for everything the native app doesn't do
 * itself, such as Past trips, Test mode and the playground.
 *
 * Opened to sign in (`SIGN_IN`), it starts afresh, without the old sign-in, and closes itself once
 * Access has signed the listener in and sent them back to the server.
 */
class WebActivity : Activity() {
    companion object {
        const val SIGN_IN = "signIn"

        /** Cloudflare Access's sign-in cookie, which the app's own requests carry (Api.kt). */
        private const val ACCESS_COOKIE = "CF_Authorization"
    }

    private lateinit var web: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val server = Settings(this).server
        val signingIn = intent.getBooleanExtra(SIGN_IN, false)
        val cookies = CookieManager.getInstance()
        if (signingIn && savedInstanceState == null) cookies.setCookie(server, "$ACCESS_COOKIE=; Max-Age=0")
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            webViewClient = object : WebViewClient() {
                // Stay in the app for the sign-in pages too, so the cookie lands in its cookie store.
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = false

                override fun onPageFinished(view: WebView, url: String) {
                    cookies.flush()
                    val signedIn = cookies.getCookie(server)?.contains("$ACCESS_COOKIE=") == true
                    if (signingIn && signedIn && url.startsWith(server)) {
                        Toast.makeText(this@WebActivity, "Signed in. Press Start.", Toast.LENGTH_LONG).show()
                        finish()
                    }
                }
            }
        }
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(web, true)
        setContentView(web)
        if (savedInstanceState == null) web.loadUrl(server) else web.restoreState(savedInstanceState)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }
}
