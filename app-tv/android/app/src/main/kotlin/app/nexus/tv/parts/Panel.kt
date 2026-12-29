package app.nexus.tv.parts

import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.Key
import app.nexus.tv.net.Option
import app.nexus.tv.net.Section
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Picture
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.glass
import app.nexus.tv.ui.gliding
import app.nexus.tv.ui.going
import app.nexus.tv.ui.lift
import app.nexus.tv.ui.ruler
import app.nexus.tv.ui.seen

/** Choices, or something to read, at the right of the screen */
class Panel(private val closed: () -> Unit = {}, private val chosen: (Option) -> Unit) {
    var open by mutableStateOf(false)
        private set
    private var sections by mutableStateOf(emptyList<Section>())
    private var hint by mutableStateOf("")
    private var index by mutableIntStateOf(0)
    /** How far it is scrolled, how far it can be (known once it is measured) */
    private var offset by mutableFloatStateOf(0f)
    private var most = 0f
    private val options get() = sections.flatMap { it.items }
    val spoken get() = options.getOrNull(index)?.let { "${it.label} ${it.note.orEmpty()}" } ?: sections.joinToString(" ") { "${it.title}. ${it.text.orEmpty()}" }

    fun show(list: List<Section>, words: String? = null) {
        sections = list
        hint = words.orEmpty()
        index = options.indexOfFirst { it.on == true }.coerceAtLeast(0)
        offset = 0f
        open = true
    }

    fun close() { open = false }

    fun press(key: Key): Boolean {
        val all = options
        when (key) {
            Key.Up, Key.Down -> {
                val way = if (key == Key.Up) -1 else 1
                if (all.isEmpty()) offset = (offset + way * 240).coerceIn(0f, most)
                else if (index + way in all.indices) index += way
                else return false
            }
            Key.Ok -> if (all.isEmpty()) leave() else chosen(all[index])
            Key.Left, Key.Menu, Key.Panel -> leave()
            else -> return false
        }
        return true
    }

    /** Back, or a key that closes it */
    fun leave() {
        close()
        closed()
    }

    // ── What it holds: lines at their place, drawn when they are in sight ──

    private class Line(val y: Float, val h: Float, val title: String? = null, val text: String? = null, val hint: String? = null, val option: Option? = null, val number: Int = -1)

    @Composable
    fun Draw() {
        val there = going(open, if (open) 200 else 160)
        if (!open && !seen(there)) return
        val ink = LocalInk.current
        val long = ruler(27, 39, FontWeight.Normal)
        val small = ruler(24, 34, FontWeight.Normal)
        val (lines, all) = remember(sections, hint, long, small) {
            val lines = ArrayList<Line>()
            var y = 0f
            var number = 0
            sections.forEachIndexed { i, section ->
                if (i > 0) {
                    lines += Line(y + 26, 1f)
                    y += 53
                }
                lines += Line(y, 40f, title = section.title)
                y += 54
                if (section.text != null) {
                    val h = long.height(section.text, 524, 80)
                    lines += Line(y, h, text = section.text)
                    y += h + 12
                }
                for (option in section.items) {
                    lines += Line(y, 72f, option = option, number = number++)
                    y += 72
                }
            }
            if (hint.isNotEmpty()) {
                val h = small.height(hint, 524, 3)
                lines += Line(y + 30, h, hint = hint)
                y += 30 + h
            }
            lines to y
        }
        val sight = all.coerceAtMost(880f)
        most = all - sight
        LaunchedEffect(index, lines) {
            // (the title above the first line comes back with it)
            val line = lines.firstOrNull { it.number == index } ?: return@LaunchedEffect
            offset = offset.coerceAtLeast(line.y + 72 + 90 - sight).coerceAtMost(line.y - 120).coerceIn(0f, most)
        }
        val up = gliding(offset, 160)
        val h = sight + 84
        Spacer(Modifier.at(0, 0, 1920, 1080).graphicsLayer { alpha = there.value }.fade(Color.Black, 0f to 0f, .38f to 0f, .6f to .3f, 1f to .62f))
        Free(Modifier.at(1246, 540 - h / 2, 620, h).graphicsLayer {
            alpha = there.value
            if (open) translationX = 30 * density * (1 - there.value)
        }.drawBehind { lift(Lift.Panel, 44, ink.lift) }.glass(ink.panel, 44)) {
            Free(Modifier.at(0, 40, 620, sight).drawWithContent {
                val room = 20.dp.toPx()
                clipRect(0f, -room, size.width, size.height + room) { this@drawWithContent.drawContent() }
            }) {
                Free(Modifier.graphicsLayer { translationY = -up.value * density }) {
                    for ((i, line) in lines.withIndex()) if (line.y + line.h > offset - 400 && line.y < offset + sight + 400) key(i) { One(line) }
                }
            }
        }
    }

    @Composable
    private fun One(line: Line) {
        val ink = LocalInk.current
        when {
            line.option != null -> Choice(line.option, line.number == index, Modifier.at(24, line.y, 572, 72))
            line.title != null -> Words(line.title, 32, 40, FontWeight.Bold, ink.label, Modifier.at(48, line.y), w = 524, spacing = -.015)
            line.text != null -> Words(line.text, 27, 39, FontWeight.Normal, ink.label, Modifier.at(48, line.y), w = 524, lines = 80)
            line.hint != null -> Words(line.hint, 24, 34, FontWeight.Normal, ink.label2, Modifier.at(48, line.y), w = 524, lines = 3)
            else -> Spacer(Modifier.at(48, line.y, 524, 1).drawBehind { drawRect(ink.sep) })
        }
    }

    @Composable
    private fun Choice(option: Option, lit: Boolean, modifier: Modifier) {
        val ink = LocalInk.current
        val amount = going(lit, 140)
        val colour = if (lit) ink.focusFg else ink.label
        val note = if (lit) (if (ink.dark) Color(0xFF4A4A4E) else Color.White.copy(alpha = .85f)) else ink.label2
        val aside = option.note.orEmpty().let { if (it.isEmpty()) 0 else ruler(24, 72, FontWeight.Medium).width(it).toInt() + 1 }
        val x = if (!option.flag.isNullOrEmpty()) 76 else if (option.on != null) 70 else 24
        Free(modifier.graphicsLayer {
            scaleX = 1 + .03f * amount.value
            scaleY = scaleX
        }.drawBehind {
            lift(Lift.Button, 26, amount.value)
            if (amount.value > 0) drawRoundRect(ink.focusBg, cornerRadius = CornerRadius(26.dp.toPx()), alpha = amount.value)
        }) {
            if (option.on == true) Icon(Lucide.Check, 28, colour, Modifier.at(24, 22), width = 3f)
            Picture(option.flag, Modifier.at(24, 25, 33, 22), ContentScale.Fit)
            Words(option.label, 29, 72, if (option.on == true) FontWeight.SemiBold else FontWeight.Medium, colour, Modifier.at(x, 0), w = 548 - x - if (aside > 0) aside + 18 else 0)
            if (aside > 0) Words(option.note!!, 24, 72, FontWeight.Medium, note, Modifier.at(548 - aside, 0))
        }
    }
}
