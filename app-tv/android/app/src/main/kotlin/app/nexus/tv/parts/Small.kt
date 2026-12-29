package app.nexus.tv.parts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.nexus.tv.Key
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.breath
import kotlinx.coroutines.delay

/** « Film · 2023 · Thriller · 1 h 52 ★ 7,6 » */
@Composable
fun Facts(text: String?, rating: String?, colour: Color, modifier: Modifier = Modifier) {
    Row(modifier.height(36.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        if (!text.isNullOrEmpty()) Words(text, 27, 36, FontWeight.Medium, colour)
        if (!rating.isNullOrEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Lucide.Star, 23, colour, width = 1.5f, filled = true)
            Words(rating, 27, 36, FontWeight.Medium, colour)
        }
    }
}

/** Something to say instead of the page, and what can be done */
class Notice(private val middle: Int = 1010, private val chosen: (String) -> Unit) {
    var title by mutableStateOf("")
        private set
    private var message by mutableStateOf("")
    private val buttons = Buttons(gap = 24) { chosen(it) }
    val shown get() = title.isNotEmpty()
    val spoken get() = "$title. $message ${buttons.spoken}"

    fun show(title: String, message: String, button: String = "", other: String = "") {
        this.title = title
        this.message = message
        buttons.show(listOf(Button("ok", button), Button("other", other)).filter { it.label.isNotEmpty() })
    }

    fun hide() { title = "" }
    fun press(key: Key) = buttons.press(key)

    @Composable
    fun Draw(focused: Boolean) {
        if (!shown) return
        val ink = LocalInk.current
        Column(Modifier.at(middle - 500, 400).width(1000.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Words(title, 46, 56, FontWeight.Bold, ink.label, w = 1000, lines = 2, spacing = -.02, align = TextAlign.Center)
            if (message.isNotEmpty()) Words(message, 29, 42, FontWeight.Normal, ink.label2, Modifier.padding(top = 14.dp), w = 1000, lines = 4, align = TextAlign.Center)
            Spacer(Modifier.height(40.dp))
            buttons.Draw(focused, over = false)
        }
    }
}

/** The shapes of what is coming, once it is slow: `rows` = where each row stands and the look of its cards */
@Composable
fun Waiting(rows: List<Pair<Int, Look>>, left: Int = 184, on: Boolean = true) {
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(on) {
        slow = false
        if (on) {
            delay(300)
            slow = true
        }
    }
    if (!slow || !on) return
    val fill = LocalInk.current.fill
    val amount = breath(.5f)
    Spacer(Modifier.at(0, 0, 1920, 1080).graphicsLayer { alpha = amount.value }.drawBehind {
        for ((y, look) in rows) {
            var x = left.toFloat()
            while (x < 1920) {
                drawRoundRect(fill, Offset(x.dp.toPx(), y.dp.toPx()), Size(look.w.dp.toPx(), look.h.dp.toPx()), CornerRadius(22.dp.toPx()))
                x += look.w + look.space
            }
        }
    })
}
