package app.nexus.tv.parts

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.toRect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.nexus.tv.net.Card
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Glass
import app.nexus.tv.ui.HeartRed
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Picture
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.glass
import app.nexus.tv.ui.going
import app.nexus.tv.ui.lift
import app.nexus.tv.ui.sheen
import app.nexus.tv.ui.sheenBrush

enum class Kind { Poster, Wide, Video, Channel, Episode, Zap }

/**
 * The sizes of a card: its picture (w × h), the room above it (it grows with the focus) and under it (its texts),
 * its corners, how much it grows, the space between two; in shelves, from the title to the room, and to the next title.
 */
@Immutable
data class Look(
    val kind: Kind, val w: Int, val h: Int, val pad: Int, val under: Int, val radius: Int = 22, val grow: Float = 1.08f,
    val space: Int, val title: Int, val row: Int,
) {
    val room get() = pad + h + under
}

val Poster = Look(Kind.Poster, 250, 375, 26, 26, 20, 1.1f, 36, 6, 516)
val Wide = Look(Kind.Wide, 410, 231, 18, 18, space = 32, title = 0, row = 358)
val Video = Look(Kind.Video, 380, 214, 17, 128, space = 40, title = 9, row = 440)
val Channel = Look(Kind.Channel, 320, 180, 14, 94, space = 34, title = 12, row = 354)
val Episode = Look(Kind.Episode, 380, 214, 17, 99, space = 40, title = 0, row = 356)
val Zap = Look(Kind.Zap, 256, 144, 14, 14, space = 30, title = 0, row = 200)

fun lookOf(style: String): Look = when (style) {
    "wide" -> Wide
    "video" -> Video
    "channel" -> Channel
    "episode" -> Episode
    "zap" -> Zap
    else -> Poster
}

private val Dim = Color(0xF038383C)
private val Seen = Glass(Color(40, 40, 44, 184), Color.White.copy(alpha = .18f), Color.White.copy(alpha = .4f))

/** A card in its room. `lit`: under the focus, it grows into a ring with a light on its corner. */
@Composable
fun CardView(card: Card, look: Look, lit: Boolean, modifier: Modifier = Modifier) {
    val ink = LocalInk.current
    val amount = going(lit, 160)
    val more = card.act == "list"
    val back = when {
        more -> ink.fill
        look.kind == Kind.Channel -> ink.plate
        look.kind == Kind.Zap -> Dim
        else -> ink.surface
    }
    Free(modifier) {
        val box = Modifier.at(0, look.pad, look.w, look.h).graphicsLayer {
            scaleX = 1 + (look.grow - 1) * amount.value
            scaleY = scaleX
        }.drawWithCache {
            val r = look.radius.dp.toPx()
            val px = 1.dp.toPx()
            val light = sheenBrush(size)
            val whole = Path().apply { addRoundRect(RoundRect(size.toRect(), CornerRadius(r))) }
            onDrawWithContent {
                val on = amount.value
                if (on > 0) {
                    // (nothing of the shadow under a card one sees through)
                    clipPath(whole, ClipOp.Difference) { lift(Lift.Card, look.radius, on * ink.lift) }
                    drawRoundRect(ink.ring, Offset(-2 * px, -2 * px), Size(size.width + 4 * px, size.height + 4 * px), CornerRadius(r + 2 * px), Stroke(6 * px), alpha = on)
                }
                drawRoundRect(back, cornerRadius = CornerRadius(r))
                drawContent()
                if (!more) sheen(light, r, on)
            }
        }
        Free(box) { if (more) Rest(look) else Inside(card, look) }
        if (!more && look.kind in WITH_TEXTS) {
            Free(Modifier.at(0, look.pad + look.h).graphicsLayer { translationY = 9 * density * amount.value }) { Under(card, look) }
        }
    }
}

private val WITH_TEXTS = setOf(Kind.Channel, Kind.Episode, Kind.Video)

/** « Tout voir » */
@Composable
private fun Rest(look: Look) {
    val ink = LocalInk.current
    Icon(Lucide.More, 40, ink.label, Modifier.at(look.w / 2 - 20, look.h / 2 - 44), width = 2.4f)
    Words("Tout voir", 27, 36, FontWeight.SemiBold, ink.label, Modifier.at(0, look.h / 2 + 8), w = look.w, align = TextAlign.Center)
}

@Composable
private fun Inside(card: Card, look: Look) {
    val ink = LocalInk.current
    val (w, h) = look.w to look.h
    val logo = look.kind == Kind.Channel || look.kind == Kind.Zap
    val path = when (look.kind) {
        Kind.Poster -> card.poster
        Kind.Episode -> card.still
        Kind.Channel, Kind.Zap -> card.logo
        else -> card.wide
    }
    var missing by remember(path) { mutableStateOf(path.isNullOrEmpty()) }
    if (missing) {
        val lines = if (logo) 2 else 4
        val top = h / 2 - if (logo) 34 else 50
        Words(card.title, 26, 32, FontWeight.SemiBold, if (logo) ink.label else ink.label2, Modifier.at(20, top), w = w - 40, lines = lines, align = TextAlign.Center)
    } else if (logo) {
        Picture(path, Modifier.at(w * .16f, h * .21f, w * .68f, h * .58f), ContentScale.Fit) { missing = true }
    } else {
        Picture(path, Modifier.at(0, 0, w, h), alpha = if (card.watched) .72f else 1f) { missing = true }
    }
    if (look.kind == Kind.Channel && card.favorite) Icon(Lucide.Heart, 25, HeartRed, Modifier.at(w - 39, 14), width = 1.5f, filled = true)
    if (look.kind == Kind.Wide) {
        val bottom = h - 22 - if (card.progress != null) 18 else 0
        Spacer(Modifier.at(0, 0, w, h).drawWithCache {
            val shade = Brush.verticalGradient(
                0f to Color.Black.copy(alpha = .9f), .48f to Color.Black.copy(alpha = .66f), 1f to Color.Transparent,
                startY = size.height, endY = size.height - 200.dp.toPx(),
            )
            onDrawBehind { drawRoundRect(shade, cornerRadius = CornerRadius(look.radius.dp.toPx())) }
        })
        Words(card.title, 26, 32, FontWeight.SemiBold, Color.White, Modifier.at(22, bottom - 64), w = w - 44)
        Words(card.sub.orEmpty(), 23, 30, FontWeight.Medium, Color.White.copy(alpha = .86f), Modifier.at(22, bottom - 30), w = w - 44)
    }
    if (card.watched) {
        Free(Modifier.at(w - 56, 14, 42, 42).glass(Seen, 21)) { Icon(Lucide.Check, 23, Color.White, Modifier.at(9.5f, 9.5f), width = 3f) }
    } else if ((card.progress ?: 0f) > 0f) {
        val inset = if (look.kind == Kind.Wide) 22 else 20
        val done = card.progress!!.coerceIn(0f, 1f)
        Spacer(Modifier.at(inset, h - inset - 6, w - 2 * inset, 6).drawBehind {
            val round = CornerRadius(size.height / 2)
            drawRoundRect(Color.White.copy(alpha = .36f), cornerRadius = round)
            drawRoundRect(Color.White, size = Size((size.width * done).coerceAtLeast(size.height), size.height), cornerRadius = round)
        })
    }
}

@Composable
private fun Under(card: Card, look: Look) {
    val ink = LocalInk.current
    if (look.kind == Kind.Channel) {
        val x = if (card.status == "online") 24 else 0
        if (x > 0) Spacer(Modifier.at(0, 24, 12, 12).drawBehind { drawCircle(ink.green) })
        Words(card.title, 26, 32, FontWeight.SemiBold, ink.label, Modifier.at(x, 14), w = look.w - x)
        Words(card.sub.orEmpty(), 23, 30, FontWeight.Normal, ink.label2, Modifier.at(0, 48), w = look.w)
    } else {
        val video = look.kind == Kind.Video
        Words((if (video) card.sub else card.line).orEmpty(), 23, 30, FontWeight.Medium, ink.label2, Modifier.at(0, 16), w = look.w)
        Words(card.title, 27, 35, FontWeight.SemiBold, ink.label, Modifier.at(0, 46), w = look.w, lines = if (video) 2 else 1)
    }
}

/** The title of a shelf, after the flag of its country */
@Composable
fun ShelfTitle(title: String, flag: String?, modifier: Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        if (!flag.isNullOrEmpty()) Picture(flag, Modifier.at(0, 0, 49, 22), ContentScale.Fit, align = Alignment.CenterStart)
        Words(title, 32, 40, FontWeight.Bold, LocalInk.current.label, spacing = -.015)
    }
}
