package app.nexus.tv.parts

import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex
import app.nexus.tv.Key
import app.nexus.tv.net.Card
import app.nexus.tv.net.Shelf
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.at
import app.nexus.tv.ui.gliding

/**
 * Rows of cards. The row looked at stands at the top, those above it are gone; the focus goes along its row, which
 * moves only when it has to. Every row keeps its place.
 */
class Shelves(
    private val left: Int = 184, private val wide: Int = 1920, private val looks: Map<String, Look> = emptyMap(), private val chosen: (Shelf, Card) -> Unit,
) {
    /** Null: nothing came yet */
    var rows by mutableStateOf<List<Shelf>?>(null)
        private set
    var row by mutableIntStateOf(0)
        private set
    private var places = HashMap<String, Place>()

    private class Place {
        var column by mutableIntStateOf(0)
        /** The first card in sight */
        var first by mutableIntStateOf(0)
    }

    val shelf: Shelf? get() = rows?.getOrNull(row)
    val card: Card? get() = shelf?.let { it.cards.getOrNull(place(it).column) }
    val empty get() = rows.isNullOrEmpty()
    val spoken get() = listOfNotNull(shelf?.title, card?.title, card?.line ?: card?.sub).filter { it.isNotEmpty() }.joinToString(", ")

    private fun place(shelf: Shelf) = places.getOrPut(shelf.id) { Place() }
    private fun look(shelf: Shelf) = looks[shelf.style] ?: lookOf(shelf.style)

    /** The page read again: the focus stays on its card, in every row */
    fun show(list: List<Shelf>) {
        val was = rows.orEmpty()
        val on = shelf?.id
        for (new in list) {
            val place = places[new.id] ?: continue
            val card = was.firstOrNull { it.id == new.id }?.cards?.getOrNull(place.column)?.id
            aim(new, new.cards.indexOfFirst { it.id == card }.takeIf { it >= 0 } ?: place.column)
        }
        row = list.indexOfFirst { it.id == on }.takeIf { it >= 0 } ?: row.coerceIn(0, maxOf(0, list.lastIndex))
        rows = list
    }

    /** Looks at one card of the first row */
    fun at(id: String?) {
        val shelf = rows?.firstOrNull() ?: return
        row = 0
        aim(shelf, shelf.cards.indexOfFirst { it.id == id }.coerceAtLeast(0))
    }

    private fun aim(shelf: Shelf, column: Int) {
        val look = look(shelf)
        val see = maxOf(1, (wide - left - EDGE + look.space) / (look.w + look.space))
        val place = place(shelf)
        place.column = column.coerceIn(0, maxOf(0, shelf.cards.lastIndex))
        place.first = place.first.coerceIn(place.column - see + 1, place.column).coerceIn(0, maxOf(0, shelf.cards.size - see))
    }

    fun press(key: Key): Boolean {
        val shelf = shelf ?: return false
        val column = place(shelf).column
        when (key) {
            Key.Left -> if (column > 0) aim(shelf, column - 1) else return false
            Key.Right -> if (column < shelf.cards.lastIndex) aim(shelf, column + 1) else return false
            Key.Up -> if (row > 0) row-- else return false
            Key.Down -> if (row < rows!!.lastIndex) row++ else return false
            Key.Ok -> chosen(shelf, card ?: return false)
            else -> return false
        }
        return true
    }

    @Composable
    fun Draw(focused: Boolean, modifier: Modifier = Modifier) {
        val list = rows ?: return
        val tops = remember(list) { list.runningFold(0f) { y, shelf -> y + look(shelf).row } }
        val up = gliding(tops.getOrElse(row) { 0f }, 280)
        val seen by remember(list) {
            derivedStateOf { list.indices.filter { tops[it + 1] > up.value && tops[it] < up.value + 1080 } }
        }
        Free(modifier.drawWithContent {
            // Nothing of the rows gone goes over what stands above
            clipRect(-size.width - 4000f, 0f, size.width + 8000f, size.height + 8000f) { this@drawWithContent.drawContent() }
        }) {
            for (i in seen) key(list[i].id) { OneRow(list[i], focused && i == row, tops[i], up) }
        }
    }

    @Composable
    private fun OneRow(shelf: Shelf, focused: Boolean, top: Float, up: State<Float>) {
        val look = look(shelf)
        val step = look.w + look.space
        val place = place(shelf)
        val aside = gliding(place.first * step.toFloat(), 220)
        val cards = shelf.cards
        val seen by remember(cards, look) {
            derivedStateOf {
                val from = ((aside.value - left - 60) / step).toInt().coerceAtLeast(0)
                from..((aside.value + wide - left) / step).toInt().coerceAtMost(cards.lastIndex)
            }
        }
        Free(Modifier.graphicsLayer {
            translationY = (top - up.value) * density
            alpha = (1 + (top - up.value) / 160).coerceIn(0f, 1f)
            compositingStrategy = CompositingStrategy.ModulateAlpha
        }) {
            if (shelf.title.isNotEmpty()) ShelfTitle(shelf.title, shelf.flag, Modifier.at(left, 0))
            val under = if (shelf.title.isEmpty()) 0 else 40 + look.title
            Free(Modifier.graphicsLayer { translationX = -aside.value * density }) {
                for (c in seen) key(c) {
                    val lit = focused && c == place.column
                    CardView(cards[c], look, lit, Modifier.at(left + c * step, under).zIndex(if (lit) 1f else 0f))
                }
            }
        }
    }

    private companion object {
        /** A card this near the edge of the screen is not in sight */
        const val EDGE = 24
    }
}
