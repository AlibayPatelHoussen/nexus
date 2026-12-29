package app.nexus.tv.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.hourAt
import app.nexus.tv.net.Card
import app.nexus.tv.net.Live
import app.nexus.tv.net.LiveAsk
import app.nexus.tv.net.Programme
import app.nexus.tv.net.Shelf
import app.nexus.tv.nowSeconds
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.parts.Shelves
import app.nexus.tv.player.Told
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.LiveRed
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Picture
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.going
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A channel, and those next to it. `from`: the shelf or the list it was opened from */
class LiveScreen(app: App, first: Card, private val from: String?) : Screen(app) {
    override val menu get() = false
    override val overVideo get() = true
    override fun clock(ink: Ink) = null

    private val video = app.host.video(::told)
    private var card by mutableStateOf(first)
    /** What Nexus said (../API.md) */
    private var play: Live? = null
    /** A picture was shown */
    private var started by mutableStateOf(false)
    private var again by mutableStateOf(false)
    private var paused by mutableStateOf(false)
    private var down by mutableStateOf(false)
    private var word by mutableStateOf("")
    private var favorite by mutableStateOf(first.favorite)
    private var sub by mutableStateOf(first.sub.orEmpty())
    private var logo by mutableStateOf(first.logo)
    private var now by mutableStateOf<Programme?>(null)
    private var label by mutableStateOf("")
    private var since = 0L
    private var stumbles = 0
    private var fell = 0L

    private var awake by mutableStateOf(false)
    private var onButtons by mutableStateOf(false)
    private val buttons = Buttons(18, ::press)
    private val row = Shelves(left = 96) { _, card -> chosen(card) }

    private var asked: Job? = null
    private var silence: Job? = null
    private var stalled: Job? = null
    private var programme: Job? = null
    private var hiding: Job? = null

    override val spoken get() = if (down) word else if (!awake) "" else if (onButtons) buttons.spoken else "${card.title}. ${row.spoken}"

    override fun enter(first: Boolean) { if (first) tune(card) }

    override fun leave(last: Boolean) {
        halt()
        video.release()
        app.watched() // (« Récemment regardées »)
    }

    override fun hidden() = halt()
    override fun shown() = tune(card)

    // ── A channel ───────────────────────────────────────

    /** Its name shows at once; `wait`: before Nexus is asked (several channels passed one after the other) */
    private fun tune(card: Card, wait: Long = 0) {
        halt()
        this.card = card
        stumbles = 0
        sub = card.sub.orEmpty()
        favorite = card.favorite
        logo = card.logo
        toRow()
        wake()
        asked = scope.launch {
            delay(wait)
            look(emptyList())
        }
    }

    private fun halt() {
        for (job in listOf(asked, silence, stalled, programme)) job?.cancel()
        play = null
        started = false
        again = false
        paused = false
        down = false
        now = null
        word = "Connexion à la chaîne…"
        video.stop()
        dress()
    }

    /** `tried`: the streams that did not play */
    private suspend fun look(tried: List<String>, why: String? = null) {
        val answer = api.post<Live, LiveAsk>("/api/tv/live", LiveAsk(card.id, tried, from, why), 100)
        val said = answer.data ?: return dead(answer.error)
        play = said
        card = card.copy(title = said.title)
        sub = said.sub.orEmpty()
        favorite = said.favorite
        logo = said.logo
        follow(said.now, said.next)
        val near = said.row
        if (row.rows == null && near != null && near.items.isNotEmpty()) {
            label = near.title
            row.show(listOf(Shelf("row", "", "zap", near.items)))
            toRow()
            if (awake && !down) onButtons = false
        }
        dress()
        video.play(api.whole(said.url), "hls", null)
        quiet()
    }

    /** Nothing at all for too long: another stream */
    private fun quiet() {
        silence?.cancel()
        silence = scope.launch {
            delay(25_000)
            broken("silence")
        }
    }

    private fun told(what: Told, why: String) {
        if (play == null) return
        when (what) {
            Told.Playing -> {
                silence?.cancel()
                stalled?.cancel()
                started = true
                again = false
                wake()
            }
            Told.Waiting -> if (started) {
                stalled?.cancel()
                stalled = scope.launch {
                    delay(2000)
                    again = true
                    wake()
                }
                quiet()
            }
            Told.Paused -> toggle(true)
            Told.Over -> broken("over")
            Told.Broken -> broken(why)
        }
    }

    /** The next stream when this one never showed anything; all of them again when it stopped */
    private fun broken(why: String) {
        val said = play ?: return
        play = null // (what the video still says is about the one before)
        stalled?.cancel()
        video.stop()
        if (started) {
            stumbles = if (nowSeconds() - fell < 60) stumbles + 1 else 1
            fell = nowSeconds()
            if (stumbles > 3) return dead("La chaîne s’arrête sans cesse.")
        }
        again = true
        val tried = if (started) emptyList() else said.tried
        asked = scope.launch { look(tried, why) }
        silence?.cancel()
    }

    private fun dead(message: String) {
        halt()
        down = true
        word = message
        dress()
        wake()
    }

    /** What is on, then what comes after it */
    private fun follow(now: Programme?, next: Programme?) {
        programme?.cancel()
        this.now = now
        if (now != null) programme = scope.launch {
            delay((now.end - nowSeconds()).coerceIn(5, 86_400) * 1000)
            follow(next, null)
        }
    }

    // ── The controls ────────────────────────────────────

    private fun dress() = buttons.show(buildList {
        if (down) add(Button("retry", "Réessayer", Lucide.Again, pad = 30))
        add(Button("heart", icon = Lucide.Heart, filled = favorite, name = if (favorite) "Retirer des favoris" else "Ajouter aux favoris"))
        add(Button("all", "Toutes les chaînes", Lucide.RadioTower, pad = 30))
    })

    private fun press(id: String) {
        when (id) {
            "all" -> app.openPage("iptv")
            "retry" -> tune(card)
            "heart" -> {
                favorite = !favorite
                dress()
                app.keep(card.id, favorite, channel = true)
                app.say(if (favorite) "Ajoutée aux favoris" else "Retirée des favoris")
                wake()
            }
        }
    }

    private fun chosen(to: Card) {
        if (to.id != card.id || down) tune(to) else if (started) hide()
    }

    private val near get() = row.rows?.firstOrNull()?.items.orEmpty()

    /** The channel that plays stands under the focus */
    private fun toRow() { if (near.any { it.id == card.id }) row.at(card.id) }

    private fun wake() {
        if (!awake) {
            awake = true
            onButtons = false
            toRow()
        }
        if (row.empty && down) onButtons = true
        hiding?.cancel()
        hiding = scope.launch {
            delay(5000)
            if (started && !paused) hide()
        }
    }

    private fun hide() {
        hiding?.cancel()
        awake = false
    }

    /** Up and down without the controls: the channel before, the one after */
    private fun zap(by: Int) {
        val place = near.indexOfFirst { it.id == card.id }
        if (place < 0) wake() else tune(near[(place + by + near.size) % near.size], 500)
    }

    /** A pause of a live: from the same picture if it was short, from now on otherwise */
    private fun toggle(to: Boolean = !paused) {
        if (!started || to == paused) return wake()
        if (!to && nowSeconds() - since >= 20) return tune(card)
        paused = to
        since = nowSeconds()
        video.paused = to
        wake()
    }

    override fun press(key: Key, held: Int): Boolean {
        when {
            key == Key.Toggle -> toggle()
            key == Key.Play -> toggle(false)
            key == Key.Pause -> toggle(true)
            key == Key.Stop -> app.close()
            key == Key.ChannelUp || key == Key.Previous -> zap(-1)
            key == Key.ChannelDown || key == Key.Next -> zap(1)
            !awake && key == Key.Up -> zap(-1)
            !awake && key == Key.Down -> zap(1)
            !awake -> wake()
            if (onButtons) buttons.press(key) else row.press(key) -> if (awake) wake()
            else -> {
                if (key == Key.Up) onButtons = true
                if (key == Key.Down && !row.empty) onButtons = false
                wake()
            }
        }
        return true
    }

    override fun back(): Boolean {
        if (!awake || !started) return false
        hide()
        return true
    }

    // ── What is seen ────────────────────────────────────

    @Composable
    override fun Draw(here: Boolean) {
        video.Draw()
        // Before the picture: the channel's logo and what is going on
        if (!video.seen) {
            Spacer(Modifier.at(0, 0, 1920, 1080).background(Color.Black))
            Picture(logo, Modifier.at(768, 262, 384, 186), ContentScale.Fit)
            Words(word, 29, 42, FontWeight.Normal, Color.White.copy(alpha = .76f), Modifier.at(460, 486), w = 1000, lines = 3, align = TextAlign.Center)
        }
        val there = going(awake, if (awake) 200 else 300)
        Free(Modifier.at(0, 0, 1920, 1080).graphicsLayer { alpha = there.value }) {
            Spacer(Modifier.at(0, 0, 1920, 1080).fade(Color.Black, 0f to .92f, .26f to .76f, .48f to .3f, .64f to 0f, up = true))
            Free(Modifier.at(0, if (now == null) 0 else -40)) {
                Row(Modifier.at(96, 638), Arrangement.spacedBy(18.dp)) {
                    Pill()
                    Words(sub, 26, 34, FontWeight.Medium, Color.White.copy(alpha = .88f), Modifier.at(0, 4))
                }
                Words(card.title, 64, 74, FontWeight.Bold, Color.White, Modifier.at(95, 694), w = 1230, spacing = -.03)
            }
            now?.let { Words("${hourAt(it.start)} – ${hourAt(it.end)} · ${it.title}", 26, 34, FontWeight.Medium, Color.White.copy(alpha = .88f), Modifier.at(96, 734), w = 1230) }
            Box(Modifier.at(1024, 688, 800, 72), Alignment.CenterEnd) { buttons.Draw(awake && onButtons) }
            Words(label, 26, 32, FontWeight.SemiBold, Color.White.copy(alpha = .88f), Modifier.at(96, 796), w = 1400)
            row.Draw(awake && !onButtons, Modifier.at(0, 844))
        }
    }

    @Composable
    private fun Pill() {
        val live = started && !again && !paused
        val text = if (paused) "EN PAUSE" else if (live) "EN DIRECT" else if (down) "HORS LIGNE" else "CONNEXION…"
        Row(
            Modifier.height(42.dp).background(if (live) LiveRed else Color.White.copy(alpha = .18f), RoundedCornerShape(21.dp)).padding(horizontal = 18.dp),
            Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
        ) {
            if (live) Spacer(Modifier.size(11.dp).drawBehind { drawCircle(Color.White) })
            Words(text, 23, 42, FontWeight.Bold, Color.White, spacing = if (live) .02 else 0.0)
        }
    }
}
