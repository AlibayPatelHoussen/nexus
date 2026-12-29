package app.nexus.tv.parts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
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
import app.nexus.tv.net.Cue
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.gliding

/** What is said at a moment of the film: the last text begun, if it is not over */
fun List<Cue>.at(seconds: Double): Cue? {
    val i = binarySearch { if (it.from <= seconds) -1 else 1 }
    return getOrNull(-i - 2)?.takeIf { seconds < it.to }
}

class Subtitles {
    private var cues = emptyList<Cue>()
    private var now by mutableStateOf<Cue?>(null)
    val text get() = now?.text

    fun show(list: List<Cue>, seconds: Double) {
        cues = list
        now = cues.at(seconds)
    }

    fun at(seconds: Double) {
        now?.let { if (seconds >= it.from && seconds < it.to) return }
        now = cues.at(seconds)
    }

    /** `up`: over the controls; `beside`: next to the panel */
    @Composable
    fun Draw(up: Boolean, beside: Boolean) {
        val bottom = gliding(if (up) 716f else 976f, 200)
        val aside = gliding(if (beside) -326f else 0f, 200)
        val text = now?.text ?: return
        Column(Modifier.at(0, 0, 1920, 976).graphicsLayer {
            translationX = aside.value * density
            translationY = (bottom.value - 976) * density
        }, Arrangement.Bottom, Alignment.CenterHorizontally) {
            for (line in text.split('\n')) Box(Modifier.drawBehind { drawRoundRect(Color.Black.copy(alpha = .62f), cornerRadius = CornerRadius(10.dp.toPx())) }.padding(18.dp, 4.dp)) {
                Words(line, 44, 58, FontWeight.SemiBold, Color.White, Modifier.widthIn(max = if (beside) 1100.dp else 1500.dp), lines = 3, align = TextAlign.Center)
            }
        }
    }
}
