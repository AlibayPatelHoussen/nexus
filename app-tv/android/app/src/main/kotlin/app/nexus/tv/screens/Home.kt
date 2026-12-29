package app.nexus.tv.screens

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.Card
import app.nexus.tv.net.PageOf
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.parts.Facts
import app.nexus.tv.parts.Notice
import app.nexus.tv.parts.Shelves
import app.nexus.tv.parts.Waiting
import app.nexus.tv.parts.Wide
import app.nexus.tv.ui.Backdrop
import app.nexus.tv.ui.Blank
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Picture
import app.nexus.tv.ui.Sombre
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.going
import app.nexus.tv.ui.quick
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Accueil: a few titles « À la une » behind their words, one after the other, then the shelves */
class Home(app: App) : Screen(app) {
    private var heros by mutableStateOf(emptyList<Card>())
    private var at by mutableIntStateOf(0)
    /** On the shelves: the picture is gone, they are at the top */
    private var down by mutableStateOf(false)
    private val buttons = Buttons(24, ::press)
    private val shelves = Shelves { shelf, card -> app.open(card, shelf.id) }
    private val notice = Notice { load() }
    private var seen = -1
    private var asked: Job? = null
    private var turning: Job? = null
    /** How many titles the viewer went past: Left goes back as many times, then to the menu */
    private var past = 0
    override val spoken get() = if (notice.shown) notice.spoken else if (down) shelves.spoken else "${heros.getOrNull(at)?.title.orEmpty()}, ${buttons.spoken}"
    override fun clock(ink: Ink) = if (down || heros.isEmpty() || notice.shown) ink.label else Color.White

    override fun enter(first: Boolean) {
        if (seen != app.stale) load()
        turnLater()
    }

    override fun leave(last: Boolean) { turning?.cancel() }
    override fun hidden() { turning?.cancel() }
    override fun shown() = turnLater()

    private fun load() {
        seen = app.stale
        asked?.cancel()
        asked = scope.launch {
            val answer = api.get<PageOf>("/api/tv/page/accueil")
            val said = answer.data
            if (said == null) {
                if (shelves.rows == null) notice.show("Impossible d’ouvrir la page", answer.error, "Réessayer")
            } else if (said.empty != null) {
                notice.show(said.empty.title, said.empty.message)
            } else {
                notice.hide()
                // The billboard stays the one shown: only the shelves move when a title was watched
                if (heros.isEmpty()) {
                    heros = said.hero
                    down = heros.isEmpty()
                    dress()
                }
                shelves.show(said.shelves)
            }
        }
    }

    // ── À la une ────────────────────────────────────────

    private fun dress() {
        val card = heros.getOrNull(at) ?: return
        buttons.show(listOf(
            Button("play", "Lecture", Lucide.Play, pad = 44),
            Button("mine", icon = if (card.favorite) Lucide.Check else Lucide.Plus, name = if (card.favorite) "Retirer de Ma liste" else "Ajouter à Ma liste"),
            Button("more", icon = Lucide.Info, name = "En savoir plus"),
        ))
    }

    private fun turn(way: Int) {
        if (heros.size < 2) return
        at = (at + way + heros.size) % heros.size
        dress()
        turnLater()
    }

    /** Another title after a while, as long as nobody touches anything */
    private fun turnLater() {
        turning?.cancel()
        if (!down) turning = scope.launch {
            delay(12_000)
            past = 0
            turn(1)
        }
    }

    private fun press(id: String) {
        val card = heros[at]
        when (id) {
            "play" -> app.add(PlayerScreen(app, card.id, null, card))
            "more" -> app.add(TitleScreen(app, card))
            else -> {
                heros = heros.map { if (it.id == card.id) it.copy(favorite = !card.favorite) else it }
                app.keep(card.id, !card.favorite)
                dress()
                load()
            }
        }
    }

    // ── The remote control ──────────────────────────────

    override fun press(key: Key, held: Int): Boolean {
        if (notice.shown) return notice.press(key)
        turnLater()
        if (if (down) shelves.press(key) else buttons.press(key)) return true
        when {
            key == Key.Down && !down && !shelves.empty -> {
                down = true
                turning?.cancel()
            }
            key == Key.Up && down && heros.isNotEmpty() -> {
                down = false
                turnLater()
            }
            key == Key.Right && !down && heros.size > 1 -> {
                past++
                turn(1)
            }
            key == Key.Left && !down && past > 0 -> {
                past--
                turn(-1)
            }
            else -> return false
        }
        return true
    }

    // ── What is seen ────────────────────────────────────

    @Composable
    override fun Draw(here: Boolean) {
        val bg = LocalInk.current.bg
        if (!notice.shown) {
            val gone = going(down, 320)
            val there = going(heros.isNotEmpty(), 350)
            Free(Modifier.at(0, 0, 1920, 1080).graphicsLayer {
                translationY = -420 * density * gone.value
                alpha = there.value * (1 - gone.value)
            }) { heros.getOrNull(at)?.let { Hero(it, here && !down) } }
            shelves.Draw(here && down, Modifier.graphicsLayer { translationY = (762 - 644 * gone.value) * density })
            Spacer(Modifier.at(0, 0, 164, 1080).graphicsLayer { alpha = gone.value }.fade(bg, 0f to 1f, .7f to 1f, 1f to 0f))
        }
        Waiting(listOf(820 to Wide), on = shelves.rows == null && !notice.shown)
        notice.Draw(here)
    }

    @Composable
    private fun Hero(card: Card, focused: Boolean) {
        val ink = LocalInk.current
        // The words go, then those of the next title come with its picture
        var shown by remember { mutableStateOf(card) }
        val words = remember { Animatable(1f) }
        LaunchedEffect(card) {
            if (card.id != shown.id) words.animateTo(0f, quick(160))
            shown = card
            words.animateTo(1f, quick(300))
        }
        // (the words are white: dark behind them until the picture is there, or without one)
        if (!ink.dark) Spacer(Modifier.at(0, 0, 1920, 890).background(Sombre.bg))
        Backdrop(shown.back, 1920, 890)
        Spacer(Modifier.at(0, 0, 1920, 1080).fade(Color(0xFF0D100E), 0f to .9f, .27f to .66f, .54f to .18f, .68f to 0f))
        if (ink.dark) {
            Spacer(Modifier.at(0, 0, 1920, 1080).fade(ink.bg, 0f to 1f, .18f to 1f, .26f to .86f, .38f to .3f, .5f to 0f, up = true))
        } else {
            // The picture stays whole behind the words, which are white, and melts under them
            Spacer(Modifier.at(0, 556, 1920, 300).fade(ink.bg, 0f to 1f, .18f to 1f, .26f to .86f, .38f to .3f, .5f to 0f, up = true))
            Blank(Modifier.at(0, 850, 1920, 230))
        }
        Column(Modifier.at(184, 0, 900, 602).graphicsLayer { alpha = words.value }, Arrangement.Bottom) {
            Words("À la une", 25, 30, FontWeight.SemiBold, Color.White.copy(alpha = .84f))
            var logo by remember(shown.id) { mutableStateOf(!shown.logo.isNullOrEmpty()) }
            if (logo) {
                Spacer(Modifier.height(14.dp))
                Picture(shown.logo, Modifier.at(-8, 0, 840, 214), ContentScale.Fit, align = Alignment.CenterStart) { logo = false }
            } else {
                Spacer(Modifier.height(20.dp))
                Words(shown.title, 76, 84, FontWeight.Bold, Color.White, Modifier.at(-3, 0), w = 860, lines = 2, spacing = -.03)
            }
            Spacer(Modifier.height(20.dp))
            Facts(shown.facts, shown.rating, Color.White.copy(alpha = .9f))
            if (!shown.overview.isNullOrEmpty()) {
                Spacer(Modifier.height(20.dp))
                Words(shown.overview.orEmpty(), 28, 39, FontWeight.Normal, Color.White.copy(alpha = .92f), w = 820, lines = 3)
            }
        }
        buttons.Draw(focused, Modifier.at(187, 634))
        // Which of them, at the right
        if (heros.size > 1) Spacer(Modifier.at(1840 - (heros.size - 1) * 23 - 34, 667, (heros.size - 1) * 23 + 34, 11).drawBehind {
            var x = 0f
            for (i in heros.indices) {
                val w = if (i == at) 34 else 11
                drawRoundRect(Color.White.copy(alpha = if (i == at) 1f else .45f), Offset(x * density, 0f), Size(w * density, size.height), CornerRadius(size.height / 2))
                x += w + 12
            }
        })
    }
}
