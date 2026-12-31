package app.nexus.tv

import android.content.Context
import android.os.SystemClock
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.animation.core.Animatable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.nexus.tv.net.Api
import app.nexus.tv.net.Card
import app.nexus.tv.net.FavoriteAsk
import app.nexus.tv.net.Kept
import app.nexus.tv.net.StartAsk
import app.nexus.tv.net.Started
import app.nexus.tv.net.User
import app.nexus.tv.parts.Rail
import app.nexus.tv.player.Told
import app.nexus.tv.player.Video
import app.nexus.tv.player.capsOf
import app.nexus.tv.screens.Address
import app.nexus.tv.screens.Browse
import app.nexus.tv.screens.Connect
import app.nexus.tv.screens.Grid
import app.nexus.tv.screens.Home
import app.nexus.tv.screens.Iptv
import app.nexus.tv.screens.LiveScreen
import app.nexus.tv.screens.Opening
import app.nexus.tv.screens.PlayerScreen
import app.nexus.tv.screens.Search
import app.nexus.tv.screens.Settings
import app.nexus.tv.screens.TitleScreen
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.LocalNexus
import app.nexus.tv.ui.Page
import app.nexus.tv.ui.Sombre
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.glass
import app.nexus.tv.ui.going
import app.nexus.tv.ui.inkFor
import app.nexus.tv.ui.lift
import app.nexus.tv.ui.quick
import app.nexus.tv.ui.seen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import java.util.Calendar

/** What only the activity can do */
interface Host {
    fun quit()
    /** The system's page where Nexus is let install its own versions, then `App.allowed`; false: there is none */
    fun allowUpdates(): Boolean
    /** Null: nothing on this television writes what is said */
    val listen: (((String) -> Unit) -> Unit)?
    fun video(told: (Told, String) -> Unit): Video
}

/** The whole app: its pages one over the other, the menu, the clock, a word to the viewer */
class App(val context: Context, val http: OkHttpClient, val host: Host) {
    val scope = MainScope()
    val kept = Kept(context)
    val api = Api(kept, scope, http)
    private val stack = mutableStateListOf<Screen>()
    val screen: Screen? get() = stack.lastOrNull()
    val rail = Rail(::onMenu)

    var user by mutableStateOf(User())
        private set
    /** What the search field says while nothing is typed */
    var searched = ""
        private set
    /** Nexus has another version of this app */
    var update by mutableStateOf(false)
        private set
    /** « clair », « sombre », else by the hour */
    var look by mutableStateOf(kept.look)
        private set
    /** Moves with everything watched or kept: a page shown again then reads its own again */
    var stale = 0
        private set

    private var time by mutableStateOf("")
    private var hour by mutableIntStateOf(0)
    var word by mutableStateOf("")
        private set
    private var worded by mutableStateOf(false)
    private var hush: Job? = null
    private var left = 0L
    private var updating = false

    // ── Opening ─────────────────────────────────────────

    fun open() {
        api.onSignedOut = ::signedOut
        scope.launch {
            while (true) {
                time = hourAt(nowSeconds())
                hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
                delay(10_000)
            }
        }
        if (api.address.isEmpty()) root(Address(this)) else start()
    }

    fun start() {
        if (!api.signedIn) return root(Connect(this))
        root(Opening(this))
        scope.launch {
            val caps = withContext(Dispatchers.Default) { capsOf(context) }
            val answer = api.post<Started, StartAsk>("/api/tv/start", StartAsk(BuildConfig.VERSION_NAME, kept.given.build, caps))
            val said = answer.data
            if (said != null) {
                api.learn(said.addresses)
                user = said.user
                rail.user = said.user
                rail.items = said.menu
                searched = said.search
                update = said.update
                openPage(said.home)
                if (!update) updating = false else if (updating) goOn() else say("Nouvelle version de l’app : Réglages › Mettre à jour")
            } else if (answer.status == 401 || answer.status == 403) {
                signedOut()
            } else {
                root(Opening(this@App, if (answer.status <= 0) "Vérifie que le serveur est allumé et que cette télévision est bien connectée." else answer.error))
            }
        }
    }

    /** Back from `Host.allowUpdates`. Android has often closed the app at that very change: it goes on once open again. */
    fun allowed() {
        updating = true
        if (screen is Settings) goOn()
    }

    private fun goOn() {
        updating = false
        if (screen !is Settings) openPage("reglages")
        (screen as? Settings)?.allowed()
    }

    fun signedOut() {
        user = User()
        rail.items = emptyList()
        if (screen !is Connect) root(Connect(this))
    }

    fun toAddress() = root(Address(this))

    // ── Pages ───────────────────────────────────────────

    fun openPage(id: String) {
        rail.current = id
        root(when (id) {
            "accueil" -> Home(this)
            "iptv" -> Iptv(this)
            "recherche" -> Search(this)
            "reglages" -> Settings(this)
            else -> Browse(this, id)
        })
    }

    /** `from`: the shelf or the list of a channel, whose neighbours are then under the video */
    fun open(card: Card, from: String?) = add(when (card.act) {
        "list" -> Grid(this, card.more.orEmpty())
        "channel" -> LiveScreen(this, card, from)
        "play" -> PlayerScreen(this, card.id, card.episodeId, card)
        else -> TitleScreen(this, card)
    })

    fun add(page: Screen) {
        screen?.leave(false)
        stack += page
        page.enter(true)
    }

    private fun root(page: Screen) {
        rail.close()
        while (stack.isNotEmpty()) drop()
        add(page)
    }

    private fun drop() {
        val page = stack.removeAt(stack.lastIndex)
        page.leave(true)
        page.scope.cancel()
    }

    /** To the page below */
    fun close() {
        drop()
        screen?.enter(false)
    }

    private fun onMenu(id: String) {
        rail.close()
        if (id != rail.current || stack.size > 1) openPage(id)
    }

    fun watched() { stale++ }

    /** « Ma liste », a channel's heart */
    fun keep(id: String, on: Boolean, channel: Boolean = false) {
        api.tell("/api/tv/favorite", FavoriteAsk(id, on, channel))
        stale++
    }

    fun wear(look: String) {
        kept.look = look
        this.look = look
    }

    // ── The remote control ──────────────────────────────

    /** True: something was done with it */
    fun press(key: Key, held: Int = 0): Boolean {
        if (rail.open) return rail.press(key)
        val screen = screen ?: return false
        if (screen.press(key, held)) return true
        if ((key == Key.Left && held == 0 || key == Key.Menu) && railed) {
            rail.open()
            return true
        }
        return false
    }

    fun type(letter: Char): Boolean = !rail.open && screen?.type(letter) == true

    fun back() {
        when {
            rail.open -> host.quit()
            screen?.back() == true -> {}
            stack.size > 1 -> close()
            railed -> rail.open()
            else -> host.quit()
        }
    }

    private val railed get() = screen?.menu == true && rail.items.isNotEmpty()

    // ── Behind another app, and back ────────────────────

    fun hidden() {
        left = SystemClock.elapsedRealtime()
        screen?.hidden()
    }

    fun shown() {
        if (left == 0L) return
        val away = SystemClock.elapsedRealtime() - left
        left = 0
        // (the television was off: what is new since)
        if (away > 3_600_000 && railed) start() else screen?.shown()
    }

    fun gone() {
        while (stack.isNotEmpty()) drop()
        scope.cancel()
    }

    /** A word to the viewer, long enough to be read */
    fun say(text: String) {
        word = text
        worded = true
        hush?.cancel()
        hush = scope.launch {
            delay(2000 + text.length * 1000L / 22)
            worded = false
        }
    }

    // ── What is seen ────────────────────────────────────

    @Composable
    fun Draw() {
        val page = screen
        val ink = if (page?.overVideo == true) Sombre else inkFor(look, hour)
        CompositionLocalProvider(LocalInk provides ink, LocalNexus provides api.address) {
            Page(ink.bg) {
                if (page != null) key(page) { Shown(page) }
                if (railed) rail.Draw()
                page?.clock(ink)?.let { Words(time, 30, 48, FontWeight.Medium, it, Modifier.at(1540, 47), w = 300, align = TextAlign.End) }
                Toast()
                Spacer(Modifier.at(0, 0, 1, 1).semantics {
                    liveRegion = LiveRegionMode.Assertive
                    contentDescription = if (worded) word else if (rail.open) rail.spoken else page?.spoken.orEmpty()
                })
            }
        }
    }

    @Composable
    private fun Shown(page: Screen) {
        if (page.overVideo) return page.Draw(true)
        val there = remember { Animatable(0f) }
        LaunchedEffect(Unit) { there.animateTo(1f, quick(180)) }
        Free(Modifier.graphicsLayer { alpha = there.value }) { page.Draw(!rail.open) }
    }

    @Composable
    private fun Toast() {
        val ink = LocalInk.current
        val there = going(worded, if (worded) 200 else 300)
        if (!seen(there)) return
        Box(Modifier.at(0, 24, 1920, 88).graphicsLayer {
            alpha = there.value
            translationY = 20 * density * there.value
        }, Alignment.Center) {
            Box(Modifier.height(88.dp).drawBehind { lift(Lift.Button, 44, ink.lift) }.glass(ink.panel, 44).padding(horizontal = 44.dp)) {
                Words(word, 28, 88, FontWeight.SemiBold, ink.label)
            }
        }
    }
}
