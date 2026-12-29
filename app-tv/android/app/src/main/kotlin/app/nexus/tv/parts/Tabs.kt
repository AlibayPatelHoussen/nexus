package app.nexus.tv.parts

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.layout.Box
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.nexus.tv.Key
import app.nexus.tv.net.Tab
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.going
import app.nexus.tv.ui.quick
import app.nexus.tv.ui.ruler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The seasons: the one looked at for a moment is opened */
class Tabs(private val scope: CoroutineScope, private val wide: Int = 1656, private val chosen: (String) -> Unit) {
    var items by mutableStateOf(emptyList<Tab>())
        private set
    private var current by mutableStateOf("")
    private var index by mutableIntStateOf(0)
    private var soon: Job? = null
    val shown get() = items.size > 1
    val spoken get() = items.getOrNull(index)?.label.orEmpty()

    fun show(list: List<Tab>, on: String?) {
        items = list
        current = on.orEmpty()
        index = list.indexOfFirst { it.id == current }.coerceAtLeast(0)
    }

    fun press(key: Key): Boolean {
        val way = when (key) {
            Key.Left -> -1
            Key.Right -> 1
            Key.Ok -> { settle(); return true }
            else -> return false
        }
        if (index + way !in items.indices) return way > 0
        index += way
        soon?.cancel()
        soon = scope.launch {
            delay(400)
            settle()
        }
        return true
    }

    /** The one looked at is the one wanted */
    fun settle() {
        soon?.cancel()
        val id = items.getOrNull(index)?.id ?: return
        if (id != current) {
            current = id
            chosen(id)
        }
    }

    @Composable
    fun Draw(focused: Boolean, modifier: Modifier = Modifier) {
        val ruler = ruler(26, 56, FontWeight.SemiBold)
        val places = remember(items, ruler) {
            var x = 0f
            items.map { tab -> (x to ruler.width(tab.label) + 60).also { x += it.second + 14 } }
        }
        val slide = remember { Animatable(0f) }
        LaunchedEffect(index, places) {
            // The one under the focus stays in sight
            val (x, w) = places.getOrNull(index) ?: return@LaunchedEffect
            val to = slide.targetValue.coerceAtLeast(x + w - wide).coerceAtMost(x)
            if (to != slide.targetValue) slide.animateTo(to, quick(200))
        }
        Free(modifier) {
            items.forEachIndexed { i, tab ->
                val (x, w) = places[i]
                One(tab.label, focused && i == index, tab.id == current, Modifier.graphicsLayer {
                    translationX = (x - slide.value) * density
                    // (gone under the menu)
                    alpha = ((x - slide.value + 60) / 60).coerceIn(0f, 1f)
                }.at(0, 0, w, 56))
            }
        }
    }

    @Composable
    private fun One(label: String, lit: Boolean, on: Boolean, modifier: Modifier) {
        val ink = LocalInk.current
        val amount = going(lit, 140)
        val back = if (lit) ink.focusBg else if (on) ink.pill else Color.Transparent
        val colour = if (lit) ink.focusFg else if (on) ink.label else ink.label2
        Box(modifier.graphicsLayer {
            scaleX = 1 + .06f * amount.value
            scaleY = scaleX
        }.drawBehind { drawRoundRect(back, cornerRadius = CornerRadius(28.dp.toPx())) }, Alignment.Center) {
            Words(label, 26, 56, FontWeight.SemiBold, colour, align = TextAlign.Center)
        }
    }
}
