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
import androidx.compose.ui.zIndex
import app.nexus.tv.Key
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.going
import app.nexus.tv.ui.lift
import app.nexus.tv.ui.ruler

const val LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789"

/**
 * A field and its keys, six in a row, then the wide ones (`low`: what they do, their name). `erase` and `space` are done
 * here, the others say so (`chosen`).
 */
class Keyboard(private val keys: List<String>, private val low: List<Pair<String, String>>, private val icon: Lucide, private val hint: String, private val typed: () -> Unit = {}, private val chosen: (String) -> Unit = {}) {
    var text by mutableStateOf("")
    private var index by mutableIntStateOf(0)
    private val n = keys.size
    private val lines = (n + 5) / 6
    val spoken get() = "$text, ${name(index)}"

    private fun name(i: Int) = if (i < n) keys[i] else low[i - n].second

    fun press(key: Key): Boolean {
        val under = index >= n
        val column = index % 6
        when (key) {
            Key.Left -> if (if (under) index > n else column > 0) index-- else return false
            Key.Right -> if (if (under) index < n + low.lastIndex else column < 5 && index < n - 1) index++ else return false
            Key.Up -> index = when {
                under -> ((lines - 1) * 6 + at(index - n) / 100).coerceAtMost(n - 1)
                index >= 6 -> index - 6
                else -> return false
            }
            Key.Down -> index = when {
                under -> return false
                index + 6 < n -> index + 6
                else -> n + low.indices.last { at(it) <= column * 100 + 43 }
            }
            Key.Ok -> press(index)
            Key.Erase -> change(text.dropLast(1))
            else -> return false
        }
        return true
    }

    /** From a keyboard plugged into the television */
    fun type(letter: Char) = change(text + letter.lowercaseChar())

    private fun press(i: Int) {
        if (i < n) return change(text + keys[i])
        when (val id = low[i - n].first) {
            "erase" -> change(text.dropLast(1))
            "space" -> if (text.isNotEmpty() && !text.endsWith(' ')) change("$text ")
            else -> chosen(id)
        }
    }

    private fun change(to: String) {
        text = to
        typed()
    }

    /** The wide keys share the width of the grid */
    private val wide get() = (600 - 14 * low.size) / low.size
    private fun at(i: Int) = i * (wide + 14)

    @Composable
    fun Draw(focused: Boolean, modifier: Modifier) {
        val ink = LocalInk.current
        val wide500 = ruler(32, 84, FontWeight.SemiBold)
        Free(modifier) {
            Free(Modifier.at(0, 0, 586, 84).drawBehind { drawRoundRect(ink.fill, cornerRadius = CornerRadius(size.height / 2)) }) {
                Icon(icon, 31, ink.label2, Modifier.at(32, 26.5f), width = 2.3f)
                // (the end of a long text is what one is writing)
                var end = text
                while (wide500.width(end) > 460) end = end.drop(1)
                if (text.isEmpty()) Words(hint, 30, 84, FontWeight.Medium, ink.label2, Modifier.at(83, 0), w = 470)
                else Words(end.replace(' ', '\u00a0'), 32, 84, FontWeight.SemiBold, ink.label, Modifier.at(83, 0))
                Spacer(Modifier.at(84 + if (text.isEmpty()) 0f else wide500.width(end.replace(' ', '\u00a0')), 23, 3, 38).drawBehind { drawRect(Color(0xFF0091FF)) })
            }
            for (i in keys.indices) One(keys[i], focused && i == index, 86, 33, Modifier.at(i % 6 * 100, 120 + i / 6 * 94))
            for (i in low.indices) One(low[i].second, focused && i + n == index, wide, if (low.size > 2) 25 else 27, Modifier.at(at(i), 120 + lines * 94))
        }
    }

    @Composable
    private fun One(label: String, lit: Boolean, w: Int, size: Int, modifier: Modifier) {
        val ink = LocalInk.current
        val amount = going(lit, 100)
        Free(modifier.then(Modifier.at(0, 0, w, 80)).zIndex(if (lit) 1f else 0f).graphicsLayer {
            scaleX = 1 + (if (w > 100) .05f else .12f) * amount.value
            scaleY = scaleX
        }.drawBehind {
            val round = CornerRadius(24.dp.toPx())
            lift(Lift.Button, 24, amount.value)
            drawRoundRect(if (lit) ink.focusBg else ink.fill, cornerRadius = round)
        }) {
            Words(label, size, 80, FontWeight.SemiBold, if (lit) ink.focusFg else ink.label, w = w, align = TextAlign.Center)
        }
    }
}
