package app.nexus.tv.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.ListOf
import app.nexus.tv.parts.Facts
import app.nexus.tv.parts.Notice
import app.nexus.tv.parts.Poster
import app.nexus.tv.parts.Waiting
import app.nexus.tv.parts.Wall
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** « Tout voir », a country, a category: `more` is the question for Nexus */
class Grid(app: App, private val more: String) : Screen(app) {
    private var head by mutableStateOf<ListOf?>(null)
    private val wall = Wall { app.open(it, more.replace("of=iptv&", "")) }
    private val notice = Notice { load() }
    private var next: Int? = 1
    private var asked: Job? = null
    override val spoken get() = if (notice.shown) notice.spoken else wall.spoken

    override fun enter(first: Boolean) { if (first) load() }

    private fun load() {
        val page = next ?: return
        if (asked?.isActive == true) return
        asked = scope.launch {
            val answer = api.get<ListOf>("/api/tv/list?$more&page=$page")
            val said = answer.data
            if (said == null) {
                // (asked again with the next move)
                if (head == null) notice.show("Impossible d’ouvrir la liste", answer.error, "Réessayer")
                return@launch
            }
            next = said.next
            if (head != null) return@launch wall.add(said.items)
            head = said
            if (said.items.isEmpty()) return@launch notice.show("Rien ici pour l’instant", "")
            notice.hide()
            wall.show(said.items, said.style, topOf(said))
        }
    }

    /** The name of the poster looked at stands above them; the others have theirs under them */
    private fun topOf(list: ListOf) = if (list.style == "poster") 176 else 142

    override fun press(key: Key, held: Int): Boolean {
        if (notice.shown) return notice.press(key)
        if (!wall.press(key)) return false
        if (wall.left < 4) load()
        return true
    }

    @Composable
    override fun Draw(here: Boolean) {
        val ink = LocalInk.current
        val head = head
        if (head != null) {
            Row(Modifier.at(182, 48), Arrangement.spacedBy(24.dp)) {
                Words(head.title, 60, 72, FontWeight.Bold, ink.label, spacing = -.03)
                Words(head.sub.orEmpty(), 29, 58, FontWeight.Medium, ink.label2, Modifier.at(0, 14))
            }
            val card = wall.card
            if (head.style == "poster" && card != null) Row(Modifier.at(184, 132), Arrangement.spacedBy(20.dp)) {
                Words(card.title, 30, 38, FontWeight.SemiBold, ink.label)
                Facts(card.facts, card.rating, ink.label2, Modifier.at(0, 1))
            }
            wall.Draw(here && !notice.shown, Modifier.at(184, topOf(head)))
        }
        Waiting(listOf(202 to Poster, 644 to Poster), on = head == null && !notice.shown)
        notice.Draw(here)
    }
}
