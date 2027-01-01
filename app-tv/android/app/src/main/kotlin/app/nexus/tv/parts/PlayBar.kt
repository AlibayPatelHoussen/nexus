package app.nexus.tv.parts

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.hourAt
import app.nexus.tv.net.Previews
import app.nexus.tv.stamp
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalNexus
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.breath
import app.nexus.tv.ui.going
import app.nexus.tv.ui.lift
import app.nexus.tv.ui.pictureOf
import app.nexus.tv.ui.ruler
import coil3.compose.asPainter
import coil3.imageLoader
import coil3.request.SuccessResult
import kotlinx.coroutines.flow.conflate
import kotlin.math.roundToInt

/** What to press, next to the moment being chosen: it goes nowhere by itself */
private const val GO = "OK pour y aller"

/** The line of the time, the moment, what is left; while jumping, the picture of the moment chosen */
class PlayBar {
    /** Seconds of the film */
    var at by mutableDoubleStateOf(0.0)
    var total by mutableDoubleStateOf(0.0)
    var paused by mutableStateOf(false)
    var jumping by mutableStateOf(false)
    /** Nothing plays yet, or no more for a moment */
    var waiting by mutableStateOf(true)
    var note by mutableStateOf("")
    var pictures by mutableStateOf<Previews?>(null)

    val spoken get() = if (jumping) "${stamp(at)}, $GO" else if (paused) "En pause" else ""

    @Composable
    fun Draw(lit: Boolean) {
        if (waiting && !jumping) {
            val amount = breath(.4f)
            Spacer(Modifier.at(96, 876, 1728, 12).graphicsLayer { alpha = amount.value }.drawBehind { track() })
            if (note.isNotEmpty()) rightText(note)
            return
        }
        val part = if (total > 0) (at / total).coerceIn(0.0, 1.0).toFloat() else 0f
        val x = 96 + 1728 * part
        val knob = going(lit, 160)
        Spacer(Modifier.at(96, 876, 1728, 12).drawBehind {
            track()
            val round = CornerRadius(size.height / 2)
            drawRoundRect(Color.White, size = Size((size.width * part).coerceAtLeast(size.height), size.height), cornerRadius = round)
        })
        Spacer(Modifier.at(x - 16, 866, 32, 32).graphicsLayer {
            scaleX = .55f + .45f * knob.value
            scaleY = scaleX
        }.drawBehind {
            lift(Lift.Button, 16, .5f)
            drawCircle(Color.White)
        })
        // The time follows the playhead, never under what is written at the right
        val right = note.ifEmpty { if (total > 0) "−${stamp(total - at)} · fin à ${hourAt(System.currentTimeMillis() / 1000 + (total - at).toLong())}" else "" }
        val edge = 1824 - if (right.isEmpty()) 0f else rightText(right) + 36
        val time = stamp(at)
        val w = ruler(28, 36, FontWeight.SemiBold).width(time)
        val hold = paused && !jumping
        val more = if (jumping) 18 + ruler(26, 34, FontWeight.Medium).width(GO) else 0f
        val spot = (x - w / 2).coerceIn(if (hold) 128f else 96f, edge - w - more)
        if (hold) Icon(Lucide.Pause, 24, Color.White, Modifier.at(spot - 32, 910), filled = true)
        Words(time, 28, 36, FontWeight.SemiBold, Color.White, Modifier.at(spot, 904))
        if (jumping) Words(GO, 26, 34, FontWeight.Medium, Color.White.copy(alpha = .9f), Modifier.at(spot + w + 18, 906))
        pictures?.let { if (jumping && it.ready && it.count > 0) Moment(it, x) }
    }

    private fun DrawScope.track() = drawRoundRect(Color.White.copy(alpha = .3f), cornerRadius = CornerRadius(size.height / 2))

    /** Its width */
    @Composable
    private fun rightText(text: String): Float {
        val w = ruler(26, 34, FontWeight.Medium).width(text)
        Words(text, 26, 34, FontWeight.Medium, Color.White.copy(alpha = .9f), Modifier.at(1824 - w, 904))
        return w
    }

    /** One picture asked at a time: a held key goes faster than they come, and the last one stays until the next is there */
    @Composable
    private fun Moment(how: Previews, x: Float) {
        val context = LocalContext.current
        val nexus = LocalNexus.current
        var shown by remember(how) { mutableStateOf<Painter?>(null) }
        LaunchedEffect(how, nexus) {
            snapshotFlow { (at / how.interval).roundToInt().coerceIn(0, how.count - 1) }.conflate().collect { number ->
                val answer = context.imageLoader.execute(pictureOf(context, nexus, how.url + number).build())
                if (answer is SuccessResult) shown = answer.image.asPainter(context)
            }
        }
        val picture = shown ?: return
        Free(Modifier.at((x - how.width / 2f).coerceIn(96f, 1824f - how.width), 848 - how.height, how.width, how.height).drawBehind {
            val edge = 4.dp.toPx()
            lift(Lift.Panel, 24, .8f)
            drawRoundRect(Color.White, Offset(-edge, -edge), Size(size.width + 2 * edge, size.height + 2 * edge), CornerRadius(24.dp.toPx()))
        }) {
            Image(picture, null, Modifier.at(0, 0, how.width, how.height).clip(RoundedCornerShape(20.dp)))
        }
    }
}
