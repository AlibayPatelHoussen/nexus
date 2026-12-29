package app.nexus.tv.parts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import app.nexus.tv.Key
import app.nexus.tv.net.Answer
import app.nexus.tv.net.Season
import app.nexus.tv.net.episodesShelf
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.going
import app.nexus.tv.ui.seen
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** The episodes, over the film. `ask` gives a season: `tab=…`, or the one that holds an episode, `around=…` */
class Episodes(
    private val scope: CoroutineScope, private val ask: suspend (String) -> Answer<Season>,
    private val trouble: (String) -> Unit, private val closed: () -> Unit, private val chosen: (String) -> Unit,
) {
    var open by mutableStateOf(false)
        private set
    private var up by mutableStateOf(false)
    private var playing = ""
    private var asked: Job? = null
    private val tabs = Tabs(scope, 1728) { season("tab=${android.net.Uri.encode(it)}") }
    private val shelves = Shelves(left = 96) { _, card -> chosen(card.id) }
    val spoken get() = if (up) tabs.spoken else shelves.spoken

    fun show(episode: String) {
        playing = episode
        up = false
        open = true
        season("around=$episode")
    }

    fun close() { open = false }

    private fun season(which: String) {
        asked?.cancel()
        asked = scope.launch {
            val answer = ask(which)
            val season = answer.data ?: return@launch trouble(answer.error)
            tabs.show(season.tabs, season.tab)
            shelves.show(listOf(episodesShelf(season.episodes)))
            shelves.at(playing)
        }
    }

    fun press(key: Key): Boolean {
        if (if (up) tabs.press(key) else shelves.press(key)) return true
        when (key) {
            Key.Up -> if (!up && tabs.shown) up = true else return false
            Key.Down -> if (up) { tabs.settle(); up = false } else return false
            Key.Menu, Key.Panel -> leave()
            else -> return false
        }
        return true
    }

    fun leave() {
        close()
        closed()
    }

    @Composable
    fun Draw() {
        val there = going(open, if (open) 220 else 180)
        if (!open && !seen(there)) return
        Free(Modifier.at(0, 0, 1920, 1080).graphicsLayer { alpha = there.value }.background(Color.Black.copy(alpha = .5f))) {
            Spacer(Modifier.at(0, 0, 1920, 1080).fade(Color.Black, 0f to .88f, .22f to .66f, .46f to .2f, .6f to 0f, up = true))
            Free(Modifier.graphicsLayer { if (open) translationY = 40 * density * (1 - there.value) }) {
                if (tabs.shown) tabs.Draw(up, Modifier.at(96, 562)) else Words("Épisodes", 32, 40, FontWeight.Bold, Color.White, Modifier.at(96, 570), spacing = -.015)
                shelves.Draw(!up, Modifier.at(0, 645))
                Waiting(listOf(662 to Episode), 96, on = shelves.rows == null)
            }
        }
    }
}
