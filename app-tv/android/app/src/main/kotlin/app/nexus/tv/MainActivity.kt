package app.nexus.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.RecognizerIntent
import android.view.KeyEvent
import android.view.SoundEffectConstants
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.net.toUri
import app.nexus.tv.player.Exo
import app.nexus.tv.player.Told
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import okhttp3.Dispatcher
import okhttp3.OkHttpClient

class NexusTv : Application(), SingletonImageLoader.Factory {
    val http = OkHttpClient.Builder().dispatcher(Dispatcher().apply {
        maxRequests = 80
        maxRequestsPerHost = 16
    }).build()

    /** The pictures wait for one another, never a question for the pictures */
    override fun newImageLoader(context: PlatformContext): ImageLoader {
        val pictures = http.newBuilder().dispatcher(Dispatcher().apply { maxRequestsPerHost = 6 }).build()
        return ImageLoader.Builder(context).components { add(OkHttpNetworkFetcherFactory(callFactory = { pictures })) }.build()
    }
}

class MainActivity : ComponentActivity(), Host {
    private lateinit var app: App
    private var said: (String) -> Unit = {}
    private val speech = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { answer ->
        val words = answer.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
        if (answer.resultCode == Activity.RESULT_OK && !words.isNullOrBlank()) said(words)
    }
    private val sources = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { app.allowed() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        app = App(this, (application as NexusTv).http, this)
        // (always: the app knows what is under what)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = app.back()
        })
        setContent { app.Draw() }
        app.open()
    }

    override fun onStart() {
        super.onStart()
        app.shown()
    }

    override fun onStop() {
        app.hidden()
        super.onStop()
    }

    override fun onDestroy() {
        app.gone()
        super.onDestroy()
    }

    // ── The remote control ──────────────────────────────

    private var down = 0
    private var held = 0
    private var last = 0L

    // (the activity's own method, which its library marks as its own)
    @SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val key = keyOf(event.keyCode)
        if (key == null) {
            val letter = event.unicodeChar.toChar()
            if (event.action == KeyEvent.ACTION_DOWN && !letter.isISOControl() && !event.isCtrlPressed && app.type(letter)) return true
            return super.dispatchKeyEvent(event)
        }
        if (event.action != KeyEvent.ACTION_DOWN) return true
        if (event.repeatCount == 0) {
            held = 0
        } else {
            // A held key: at a pace one can follow, and only for moves
            if (event.keyCode != down || event.eventTime - last < PACE || key == Key.Ok || key == Key.Toggle || key == Key.Menu) return true
            held++
        }
        down = event.keyCode
        last = event.eventTime
        if (!app.press(key, held)) return if (key in MOVES) true else super.dispatchKeyEvent(event)
        if (app.screen?.overVideo != true) SOUNDS[key]?.let(window.decorView::playSoundEffect)
        return true
    }

    // ── What only an activity can do ────────────────────

    override fun quit() = finish()

    override fun allowUpdates(): Boolean {
        if (Build.VERSION.SDK_INT < 26) return false
        return try {
            sources.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:$packageName".toUri()))
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }

    override fun video(told: (Told, String) -> Unit) = Exo(this, app.http, told)

    override val listen: (((String) -> Unit) -> Unit)? by lazy {
        val ask = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR").putExtra(RecognizerIntent.EXTRA_PROMPT, "Film, série, chaîne…")
        if (ask.resolveActivity(packageManager) == null) null else { to ->
            said = to
            speech.launch(ask)
        }
    }

    private companion object {
        /** Milliseconds between two moves of a held key */
        const val PACE = 95L
        val MOVES = setOf(Key.Up, Key.Down, Key.Left, Key.Right, Key.Ok)
        val SOUNDS = mapOf(
            Key.Up to SoundEffectConstants.NAVIGATION_UP, Key.Down to SoundEffectConstants.NAVIGATION_DOWN,
            Key.Left to SoundEffectConstants.NAVIGATION_LEFT, Key.Right to SoundEffectConstants.NAVIGATION_RIGHT, Key.Ok to SoundEffectConstants.CLICK,
        )
    }
}
