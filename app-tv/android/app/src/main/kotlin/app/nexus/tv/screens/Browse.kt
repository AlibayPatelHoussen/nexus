package app.nexus.tv.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.Card
import app.nexus.tv.net.PageOf
import app.nexus.tv.parts.Facts
import app.nexus.tv.parts.Notice
import app.nexus.tv.parts.Shelves
import app.nexus.tv.ui.Backdrop
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.ruler
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Films, Séries, Animes, YouTube, Ma liste: the title under the focus above its shelves */
class Browse(app: App, private val page: String) : Screen(app) {
    private val shelves = Shelves { shelf, card -> app.open(card, shelf.id) }
    private val notice = Notice { load() }
    private var shown by mutableStateOf<Card?>(null)
    private var seen = -1
    private var asked: Job? = null
    override val spoken get() = if (notice.shown) notice.spoken else shelves.spoken
    override fun clock(ink: Ink) = if (ink.dark) Color.White else ink.label

    override fun enter(first: Boolean) { if (seen != app.stale) load() }

    private fun load() {
        seen = app.stale
        asked?.cancel()
        asked = scope.launch {
            val answer = api.get<PageOf>("/api/tv/page/$page")
            val said = answer.data
            if (said == null) {
                // (what is shown stays)
                if (shelves.rows == null) notice.show("Impossible d’ouvrir la page", answer.error, "Réessayer")
            } else if (said.empty != null) {
                notice.show(said.empty.title, said.empty.message)
            } else {
                notice.hide()
                shelves.show(said.shelves)
            }
        }
    }

    override fun press(key: Key, held: Int) = if (notice.shown) notice.press(key) else shelves.press(key)

    @Composable
    override fun Draw(here: Boolean) {
        val bg = LocalInk.current.bg
        val card = shelves.card
        LaunchedEffect(card) {
            if (card == null || card.act == "list") return@LaunchedEffect
            if (shown != null) delay(220)
            shown = card
        }
        Backdrop(shown?.back, 1500, 844, Modifier.at(420, 0))
        Spacer(Modifier.at(420, 0, 1500, 846).fade(bg, 0f to 1f, .2f to .86f, .46f to .34f, .68f to 0f))
        Spacer(Modifier.at(0, 200, 1920, 646).fade(bg, 0f to 1f, .26f to .9f, .62f to .32f, 1f to 0f, up = true))
        if (!notice.shown) {
            shown?.let { Head(it) }
            shelves.Draw(here, Modifier.at(0, 506))
        }
        Spacer(Modifier.at(0, 520, 164, 560).fade(bg, 0f to 1f, .7f to 1f, 1f to 0f))
        notice.Draw(here)
    }

    @Composable
    private fun Head(card: Card) {
        val ink = LocalInk.current
        val long = ruler(76, 84, FontWeight.Bold, -.03).width(card.title) > 800
        Column(Modifier.at(184, 132), Arrangement.Top) {
            if (long) Words(card.title, 56, 64, FontWeight.Bold, ink.label, Modifier.at(-2, 0), w = 860, lines = 2, spacing = -.03)
            else Words(card.title, 76, 84, FontWeight.Bold, ink.label, Modifier.at(-3, 0), spacing = -.03)
            Spacer(Modifier.height(if (long) 26.dp else 20.dp))
            val facts = card.facts.orEmpty().ifEmpty { card.sub.orEmpty() }
            if (facts.isNotEmpty()) {
                Facts(facts, card.rating, ink.label)
                Spacer(Modifier.height(20.dp))
            }
            Words(card.overview.orEmpty(), 28, 39, FontWeight.Normal, ink.label, w = 800, lines = 3)
        }
    }
}
