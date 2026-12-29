package app.nexus.tv.screens

import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.PageOf
import app.nexus.tv.net.Section
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.parts.Channel
import app.nexus.tv.parts.Notice
import app.nexus.tv.parts.Panel
import app.nexus.tv.parts.Shelves
import app.nexus.tv.parts.Waiting
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.ruler
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

class Iptv(app: App) : Screen(app) {
    private var page by mutableStateOf(PageOf())
    private val filters = Buttons(16, ::pick)
    private val shelves = Shelves { shelf, card -> app.open(card, shelf.id) }
    private val panel = Panel { app.add(Grid(app, it.more.orEmpty())) }
    private val notice = Notice { load() }
    /** On the filters */
    private var up by mutableStateOf(false)
    private var seen = -1
    private var asked: Job? = null
    override val spoken get() = if (notice.shown) notice.spoken else if (panel.open) panel.spoken else if (up) filters.spoken else shelves.spoken

    override fun enter(first: Boolean) { if (seen != app.stale) load() }

    private fun load() {
        seen = app.stale
        asked?.cancel()
        asked = scope.launch {
            val answer = api.get<PageOf>("/api/tv/page/iptv")
            val said = answer.data
            if (said == null) {
                if (shelves.rows == null) notice.show("Impossible d’ouvrir l’IPTV", answer.error, "Réessayer")
            } else if (said.empty != null) {
                notice.show(said.empty.title, said.empty.message)
            } else {
                notice.hide()
                page = said
                filters.show(said.filters.map { Button(it.id, it.label, if (it.id == "country") Lucide.Globe else Lucide.Grid, pad = 30) })
                shelves.show(said.shelves)
            }
        }
    }

    private fun pick(id: String) {
        val filter = page.filters.firstOrNull { it.id == id } ?: return
        panel.show(listOf(Section(filter.label, filter.options)))
    }

    override fun press(key: Key, held: Int): Boolean {
        if (notice.shown) return notice.press(key)
        if (panel.open) {
            panel.press(key)
            return true
        }
        if (if (up) filters.press(key) else shelves.press(key)) return true
        if (key == Key.Up && !up && filters.items.isNotEmpty()) up = true
        else if (key == Key.Down && up && !shelves.empty) up = false
        else return false
        return true
    }

    override fun back(): Boolean {
        if (!panel.open) return false
        panel.leave()
        return true
    }

    @Composable
    override fun Draw(here: Boolean) {
        val ink = LocalInk.current
        val on = here && !panel.open
        if (!notice.shown) {
            shelves.Draw(on && !up, Modifier.at(0, 144))
            Spacer(Modifier.at(0, 150, 164, 930).fade(ink.bg, 0f to 1f, .7f to 1f, 1f to 0f))
            filters.Draw(on && up, Modifier.at(184 + ruler(60, 72, FontWeight.Bold, -.03).width("IPTV") + 60, 35), over = false)
        }
        Words("IPTV", 60, 72, FontWeight.Bold, ink.label, Modifier.at(182, 34), spacing = -.03)
        Waiting(listOf(212 to Channel, 566 to Channel, 914 to Channel), on = shelves.rows == null && !notice.shown)
        notice.Draw(here)
        panel.Draw()
    }
}
