package app.nexus.tv.parts

import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.nexus.tv.Key
import app.nexus.tv.net.MenuItem
import app.nexus.tv.net.User
import app.nexus.tv.ui.Avatar
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Logo
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.glass
import app.nexus.tv.ui.going
import app.nexus.tv.ui.lift
import app.nexus.tv.ui.seen

private fun iconOf(id: String) = when (id) {
    "recherche" -> Lucide.Search
    "accueil" -> Lucide.House
    "films" -> Lucide.Film
    "series" -> Lucide.Clapperboard
    "animes" -> Lucide.Tv
    "youtube" -> Lucide.SquarePlay
    "liste" -> Lucide.ListPlus
    "iptv" -> Lucide.RadioTower
    else -> Lucide.Settings
}

/** The menu: icons at the left; it opens over the page */
class Rail(private val chosen: (String) -> Unit) {
    var items by mutableStateOf(emptyList<MenuItem>())
    var user by mutableStateOf(User())
    var current by mutableStateOf("")
    var open by mutableStateOf(false)
        private set
    private var index by mutableIntStateOf(0)
    val spoken get() = items.getOrNull(index)?.label.orEmpty()

    fun open() {
        index = items.indexOfFirst { it.id == current }.coerceAtLeast(0)
        open = true
    }

    fun close() { open = false }

    fun press(key: Key): Boolean {
        when (key) {
            Key.Up -> if (index > 0) index-- else return false
            Key.Down -> if (index < items.lastIndex) index++ else return false
            Key.Ok -> chosen((items.getOrNull(index) ?: return false).id)
            Key.Right, Key.Menu -> close()
            else -> return false
        }
        return true
    }

    @Composable
    fun Draw() {
        val there = going(open, if (open) 220 else 180)
        val ink = LocalInk.current
        val h = items.size * 70 + 18
        Free(Modifier.at(44, 540 - h / 2, 88, h).graphicsLayer { alpha = 1 - there.value }.glass(ink.rail, 44)) {
            items.forEachIndexed { i, item ->
                val on = item.id == current
                if (on) Spacer(Modifier.at(12, 12 + i * 70, 64, 64).drawBehind { drawCircle(ink.on) })
                Icon(iconOf(item.id), 31, if (on) ink.label else ink.icon, Modifier.at(28.5f, 28.5f + i * 70), width = 2.1f)
            }
        }
        // (nothing of it is drawn while it is closed)
        if (open || seen(there)) {
            Spacer(Modifier.at(0, 0, 1920, 1080).graphicsLayer { alpha = there.value }.fade(Color.Black, 0f to .72f, .4f to .5f, 1f to .4f))
            Free(Modifier.at(44, 54, 392, 972).graphicsLayer {
                alpha = there.value
                if (open) translationX = -30 * density * (1 - there.value)
            }.drawBehind { lift(Lift.Panel, 44, ink.lift) }.glass(ink.panel, 44)) { Inside() }
        }
    }

    @Composable
    private fun Inside() {
        val ink = LocalInk.current
        Logo(56, Modifier.at(36, 32))
        Words("Nexus", 36, 56, FontWeight.Bold, ink.label, Modifier.at(110, 32), spacing = -.02)
        items.forEachIndexed { i, item -> Line(item, i == index, item.id == current, Modifier.at(20, 118 + i * 80, 352, 72)) }
        Spacer(Modifier.at(20, 873, 352, 1).drawBehind { drawRect(ink.sep) })
        Face(user.initial, 52, 25, Modifier.at(38, 892))
        Words(user.name, 27, 52, FontWeight.Medium, ink.label, Modifier.at(108, 892), w = 250)
    }

    @Composable
    private fun Line(item: MenuItem, lit: Boolean, on: Boolean, modifier: Modifier) {
        val ink = LocalInk.current
        val amount = going(lit, 140)
        val colour = if (lit) ink.focusFg else ink.label
        Free(modifier.graphicsLayer {
            scaleX = 1 + .04f * amount.value
            scaleY = scaleX
        }.drawBehind {
            val round = CornerRadius(size.height / 2)
            lift(Lift.Button, 36, amount.value)
            if (on) drawRoundRect(ink.on, cornerRadius = round)
            if (amount.value > 0) drawRoundRect(ink.focusBg, cornerRadius = round, alpha = amount.value)
        }) {
            Icon(iconOf(item.id), 31, colour, Modifier.at(24, 20.5f), width = if (lit || on) 2.3f else 2.1f)
            Words(item.label, 29, 72, if (lit || on) FontWeight.SemiBold else FontWeight.Medium, colour, Modifier.at(77, 0), w = 250)
        }
    }
}

/** The first letter of the account, on its round */
@Composable
fun Face(initial: String, size: Int, text: Int, modifier: Modifier) {
    Free(modifier.then(Modifier.at(0, 0, size, size)).drawBehind { drawCircle(Avatar) }) {
        Words(initial, text, size, FontWeight.SemiBold, Color.White, w = size, align = TextAlign.Center)
    }
}
