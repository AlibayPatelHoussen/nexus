package app.nexus.tv.screens

import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.Card
import app.nexus.tv.net.ChooseAsk
import app.nexus.tv.net.Season
import app.nexus.tv.net.Section
import app.nexus.tv.net.TitleOf
import app.nexus.tv.net.episodesShelf
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.parts.Episode
import app.nexus.tv.parts.Facts
import app.nexus.tv.parts.Notice
import app.nexus.tv.parts.Panel
import app.nexus.tv.parts.Shelves
import app.nexus.tv.parts.Tabs
import app.nexus.tv.parts.Waiting
import app.nexus.tv.ui.Backdrop
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Picture
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.gliding
import app.nexus.tv.ui.going
import app.nexus.tv.ui.ruler
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

/** A film or a series: what it is, how to play it, its episodes, what looks like it. `card`: what is known of it already */
class TitleScreen(app: App, private val card: Card) : Screen(app) {
    private enum class Zone { Buttons, Tabs, Shelves }

    private var data by mutableStateOf<TitleOf?>(null)
    private var favorite = false
    private var zone by mutableStateOf(Zone.Buttons)
    private val buttons = Buttons(chosen = ::press)
    private val tabs = Tabs(scope, chosen = ::season)
    private val shelves = Shelves { shelf, card -> if (shelf.style == "episode") play(card.id) else app.open(card, shelf.id) }
    private val panel = Panel { choose(it.id, it.on == true) }
    private val notice = Notice { load() }
    private var seen = -1
    private var asked: Job? = null
    private var turning: Job? = null
    override fun clock(ink: Ink) = if (ink.dark) Color.White else ink.label
    override val spoken get() = when {
        notice.shown -> notice.spoken
        panel.open -> panel.spoken
        zone == Zone.Tabs -> tabs.spoken
        zone == Zone.Shelves -> shelves.spoken
        else -> "${card.title}, ${buttons.spoken}"
    }

    init { dress() }

    override fun enter(first: Boolean) { if (seen != app.stale) load() }

    private fun load() {
        seen = app.stale
        asked?.cancel()
        asked = scope.launch {
            val answer = api.get<TitleOf>("/api/tv/title/${card.id}")
            val said = answer.data
            if (said == null) {
                if (data == null) notice.show("Impossible d’ouvrir ce titre", answer.error, "Réessayer")
                return@launch
            }
            val first = data == null
            notice.hide()
            data = said
            favorite = said.favorite
            dress()
            tabs.show(said.tabs, said.tab)
            shelves.show((if (said.episodes.isEmpty()) emptyList() else listOf(episodesShelf(said.episodes))) + said.shelves)
            if (first && said.focus != null) shelves.at(said.focus)
            if (shelves.empty && zone != Zone.Buttons) zone = Zone.Buttons
        }
    }

    private fun dress() {
        val said = data ?: return buttons.show(listOf(Button("play", "Lecture", Lucide.Play)))
        buttons.show(buildList {
            said.play?.let { add(Button("play", it.label, Lucide.Play)) }
            if (said.restart) add(Button("restart", "Depuis le début", Lucide.Again, pad = 32))
            add(Button("mine", icon = if (favorite) Lucide.Check else Lucide.Plus, name = if (favorite) "Retirer de Ma liste" else "Ajouter à Ma liste"))
            said.versions?.let { add(Button("versions", it.label, Lucide.Languages, pad = 32)) }
            if (said.card.full.orEmpty().length > said.card.overview.orEmpty().length) add(Button("about", icon = Lucide.Info, name = "Tout le résumé"))
        })
    }

    private fun press(id: String) {
        val said = data
        when (id) {
            "play", "restart" -> play(said?.play?.episodeId, id == "restart")
            "mine" -> {
                favorite = !favorite
                app.keep(card.id, favorite)
                seen = app.stale
                dress()
            }
            "versions" -> said?.versions?.let { panel.show(listOf(Section(it.title, it.options)), it.hint) }
            "about" -> said?.card?.let { panel.show(listOf(Section(it.title, text = it.full))) }
        }
    }

    private fun play(episode: String?, restart: Boolean = false) = app.add(PlayerScreen(app, card.id, episode, data?.card ?: card, restart))

    private fun choose(id: String, on: Boolean) {
        panel.close()
        if (on) return
        scope.launch {
            val answer = api.post<JsonElement, ChooseAsk>("/api/tv/title/${card.id}/choose", ChooseAsk(id))
            if (answer.ok) load() else app.say(answer.error)
        }
    }

    /** Another season takes the place of the one shown; the other shelves stay */
    private fun season(id: String) {
        turning?.cancel()
        turning = scope.launch {
            val answer = api.get<Season>("/api/tv/title/${card.id}/episodes?tab=${Uri.encode(id)}")
            val said = answer.data ?: return@launch app.say(answer.error)
            shelves.show(listOf(episodesShelf(said.episodes)) + shelves.rows.orEmpty().drop(1))
            shelves.at(null)
        }
    }

    // ── The remote control ──────────────────────────────

    override fun press(key: Key, held: Int): Boolean {
        if (notice.shown) return notice.press(key)
        if (panel.open) {
            panel.press(key)
            return true
        }
        if (when (zone) { Zone.Buttons -> buttons.press(key); Zone.Tabs -> tabs.press(key); Zone.Shelves -> shelves.press(key) }) return true
        when (key) {
            Key.Down -> if (zone == Zone.Buttons && tabs.shown) {
                zone = Zone.Tabs
            } else if (!shelves.empty) {
                if (zone == Zone.Tabs) tabs.settle()
                zone = Zone.Shelves
            }
            Key.Up -> zone = if (zone == Zone.Shelves && tabs.shown) Zone.Tabs else Zone.Buttons
            Key.Play, Key.Toggle -> press("play")
            else -> return false
        }
        return true
    }

    override fun back(): Boolean {
        if (!panel.open) return false
        panel.leave()
        return true
    }

    // ── What is seen ────────────────────────────────────

    @Composable
    override fun Draw(here: Boolean) {
        val ink = LocalInk.current
        val on = here && !panel.open
        if (!notice.shown) {
            // Episodes stand under the pills; without episodes the first shelf shows its top
            val said = data
            val rest = if (said != null && said.tabs.isEmpty()) 640 else 699
            val risen = zone == Zone.Shelves && (shelves.row > 0 || rest == 640)
            val up = gliding(if (risen) rest - 118f else 0f, 320)
            val edge = going(risen, 320)
            Free(Modifier.graphicsLayer { translationY = -up.value * density }) {
                Backdrop((said?.card ?: card).back, 1640, 923, Modifier.at(420, -116))
                Spacer(Modifier.at(0, 0, 1920, 1080).fade(ink.bg, 0f to 1f, .22f to 1f, .34f to .9f, .52f to .46f, .72f to 0f))
                Spacer(Modifier.at(0, 0, 1920, 1080).fade(ink.bg, 0f to 1f, .25f to 1f, .34f to .9f, .48f to .34f, .62f to 0f, up = true))
                Free(Modifier.graphicsLayer {
                    alpha = 1 - edge.value
                    compositingStrategy = CompositingStrategy.ModulateAlpha
                }) {
                    Head(said?.card ?: card)
                    buttons.Draw(on && zone == Zone.Buttons, Modifier.at(187, 502), over = ink.dark)
                    if (tabs.shown) tabs.Draw(on && zone == Zone.Tabs, Modifier.at(184, 616))
                }
                shelves.Draw(on && zone == Zone.Shelves, Modifier.at(0, rest))
            }
            Spacer(Modifier.at(0, 0, 164, 1080).graphicsLayer { alpha = edge.value }.fade(ink.bg, 0f to 1f, .7f to 1f, 1f to 0f))
        }
        Waiting(listOf(716 to Episode), on = data == null && !notice.shown)
        notice.Draw(here)
        panel.Draw()
    }

    /** From the bottom: the words stand on the buttons */
    @Composable
    private fun Head(card: Card) {
        val ink = LocalInk.current
        // (a logo is often white: not on the light appearance)
        var logo by remember(card.logo, ink.dark) { mutableStateOf(ink.dark && !card.logo.isNullOrEmpty()) }
        val long = !logo && ruler(76, 84, FontWeight.Bold, -.03).width(card.title) > 800
        Column(Modifier.at(184, 0, 900, 476), Arrangement.Bottom) {
            if (logo) {
                Picture(card.logo, Modifier.at(-7, 0, 808, 206), ContentScale.Fit, align = Alignment.CenterStart) { logo = false }
                Spacer(Modifier.height(18.dp))
            } else {
                if (long) Words(card.title, 56, 64, FontWeight.Bold, ink.label, Modifier.at(-2, 0), w = 860, lines = 3, spacing = -.03)
                else Words(card.title, 76, 84, FontWeight.Bold, ink.label, Modifier.at(-3, 0), spacing = -.03)
                Spacer(Modifier.height(20.dp))
            }
            Facts(card.facts, card.rating, ink.label)
            if (!card.overview.isNullOrEmpty()) {
                Spacer(Modifier.height(18.dp))
                Words(card.overview, 28, 39, FontWeight.Normal, ink.label, w = 820, lines = 3)
            }
        }
    }
}
