package app.nexus.tv.parts

import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex
import app.nexus.tv.Key
import app.nexus.tv.net.Card
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.at
import app.nexus.tv.ui.gliding

/** A long list in columns: the line looked at comes to the top, the last ones fill the screen */
class Wall(private val chosen: (Card) -> Unit) {
    var cards by mutableStateOf<List<Card>?>(null)
        private set
    private var look by mutableStateOf(Poster)
    /** Columns, the space between two, between two lines, whole lines on the screen */
    private var columns by mutableIntStateOf(6)
    private var aside = 30
    private var below = 15
    private var see = 1
    private var index by mutableIntStateOf(0)
    private var first by mutableIntStateOf(0)

    val card get() = cards?.getOrNull(index)
    val spoken get() = listOfNotNull(card?.title, card?.sub).joinToString(", ")
    /** Lines left under the one looked at */
    val left get() = lastRow - index / columns

    private val lastRow get() = cards.orEmpty().lastIndex.coerceAtLeast(0) / columns
    private val step get() = look.room + below

    fun show(list: List<Card>, style: String, top: Int) {
        look = lookOf(style)
        when (style) {
            "video" -> { columns = 4; aside = 40; below = 10 }
            "channel" -> { columns = 5; aside = 24; below = 10 }
            else -> { columns = 6; aside = 30; below = 15 }
        }
        see = maxOf(1, (1080 - top) / step)
        cards = list
    }

    fun add(list: List<Card>) { cards = cards.orEmpty() + list }

    fun press(key: Key): Boolean {
        val last = cards?.lastIndex ?: return false
        val to = when (key) {
            Key.Left -> if (index % columns > 0) index - 1 else return false
            Key.Right -> if (index % columns < columns - 1 && index < last) index + 1 else return false
            Key.Up -> if (index >= columns) index - columns else return false
            Key.Down -> if (index / columns < lastRow) index + columns else return false
            Key.Rewind, Key.ChannelUp -> (index - columns * see).let { if (it < 0) index % columns else it }
            Key.Forward, Key.ChannelDown -> index + columns * see
            Key.Ok -> { chosen(card ?: return false); return true }
            else -> return false
        }
        index = to.coerceAtMost(last)
        first = (index / columns).coerceAtMost(lastRow - see + 1).coerceAtLeast(0)
        return true
    }

    @Composable
    fun Draw(focused: Boolean, modifier: Modifier = Modifier) {
        val list = cards ?: return
        val up = gliding(first * step.toFloat(), 200)
        val seen by remember(list) { derivedStateOf { (up.value / step).toInt()..((up.value + 1080) / step).toInt().coerceAtMost(lastRow) } }
        Free(modifier.drawWithContent {
            clipRect(-size.width - 4000f, 0f, size.width + 8000f, size.height + 8000f) { this@drawWithContent.drawContent() }
        }) {
            Free(Modifier.graphicsLayer { translationY = -up.value * density }) {
                for (line in seen) key(line) {
                    for (c in 0..<columns) {
                        val i = line * columns + c
                        val lit = focused && i == index
                        if (i <= list.lastIndex) CardView(list[i], look, lit, Modifier.at(c * (look.w + aside), line * step).zIndex(if (lit) 1f else 0f))
                    }
                }
            }
        }
    }
}
