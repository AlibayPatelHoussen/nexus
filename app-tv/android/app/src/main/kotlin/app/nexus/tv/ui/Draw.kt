package app.nexus.tv.ui

import android.graphics.BlurMaskFilter
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.core.graphics.createBitmap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/*
 * What every screen draws with. The page is 1920 × 1080 whatever the television, and 1.dp = 1.sp = one pixel of it:
 * the sizes in the code are those of DESIGN.md.
 */

@Composable
fun Page(colour: Color, content: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize().background(colour), Alignment.Center) {
        val scale = min(constraints.maxWidth / 1920f, constraints.maxHeight / 1080f)
        CompositionLocalProvider(LocalDensity provides Density(scale, 1f)) {
            Free(Modifier.requiredSize(1920.dp, 1080.dp), content)
        }
    }
}

/**
 * What is inside stands where it says (`at`) and has the size it asks for, even out of this. Without a size of its own it is
 * the page's: Android writes no text in a layer of no size.
 */
@Composable
fun Free(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier) { children, constraints ->
        val placed = children.map { it.measure(Constraints()) }
        val w = if (constraints.hasFixedWidth) constraints.maxWidth else 1920.dp.roundToPx()
        val h = if (constraints.hasFixedHeight) constraints.maxHeight else 1080.dp.roundToPx()
        layout(w, h) { placed.forEach { it.place(0, 0) } }
    }
}

fun Modifier.at(x: Number, y: Number): Modifier = offset(x.toFloat().dp, y.toFloat().dp)
fun Modifier.at(x: Number, y: Number, w: Number, h: Number): Modifier = at(x, y).size(w.toFloat().dp, h.toFloat().dp)

// ── Texts ───────────────────────────────────────────────

private var family: FontFamily? = null

@Composable
fun inter(): FontFamily {
    val assets = LocalContext.current.assets
    return family ?: FontFamily(
        Font("InterDisplay-Regular.otf", assets, FontWeight.Normal),
        Font("InterDisplay-Medium.otf", assets, FontWeight.Medium),
        Font("InterDisplay-SemiBold.otf", assets, FontWeight.SemiBold),
        Font("InterDisplay-Bold.otf", assets, FontWeight.Bold),
    ).also { family = it }
}

/** `size/line weight`, as DESIGN.md writes a text; `spacing` in parts of its size */
@Composable
fun type(size: Number, line: Number, weight: FontWeight, spacing: Double = 0.0, align: TextAlign = TextAlign.Start) = TextStyle(
    fontFamily = inter(), fontWeight = weight, fontSize = size.toFloat().sp, lineHeight = line.toFloat().sp, letterSpacing = spacing.em, textAlign = align,
    lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
    platformStyle = PlatformTextStyle(includeFontPadding = false),
)

@Composable
fun Words(
    text: String, size: Number, line: Number, weight: FontWeight, colour: Color, modifier: Modifier = Modifier,
    /** Cut there with « … », or on several lines */
    w: Number? = null, lines: Int = 1, spacing: Double = 0.0, align: TextAlign = TextAlign.Start,
) {
    BasicText(
        text, if (w == null) modifier else modifier.width(w.toFloat().dp), type(size, line, weight, spacing, align).copy(color = colour),
        overflow = TextOverflow.Ellipsis, softWrap = lines > 1, maxLines = lines,
    )
}

/** Measures a text before it is drawn, in pixels of the page */
class Ruler(private val measure: TextMeasurer, private val style: TextStyle, private val density: Float) {
    fun width(text: String): Float = measure.measure(text, style, softWrap = false, maxLines = 1).size.width / density
    fun height(text: String, w: Int, lines: Int): Float =
        measure.measure(text, style, TextOverflow.Ellipsis, maxLines = lines, constraints = Constraints(maxWidth = (w * density).roundToInt())).size.height / density
}

@Composable
fun ruler(size: Number, line: Number, weight: FontWeight, spacing: Double = 0.0): Ruler {
    val measure = rememberTextMeasurer()
    val style = type(size, line, weight, spacing)
    val density = LocalDensity.current.density
    return remember(measure, style, density) { Ruler(measure, style, density) }
}

// ── Icons ───────────────────────────────────────────────

/** `width`: of its lines, on the 24 × 24 of the drawing */
@Composable
fun Icon(icon: Lucide, size: Number, colour: Color, modifier: Modifier = Modifier, width: Float = 2f, filled: Boolean = false) {
    Spacer(modifier.size(size.toFloat().dp).drawBehind { lucide(icon, colour, width, filled) })
}

fun DrawScope.lucide(icon: Lucide, colour: Color, width: Float, filled: Boolean) = scale(size.width / 24f, Offset.Zero) {
    for (path in icon.paths) {
        if (filled) drawPath(path, colour)
        drawPath(path, colour, style = Stroke(width, cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}

private val mark by lazy {
    listOf("M32 13 12 23l20 10 20-10z", "m12 32 20 10 20-10", "m12 41 20 10 20-10").map { androidx.compose.ui.graphics.vector.PathParser().parsePathString(it).toPath() }
}

@Composable
fun Logo(size: Number, modifier: Modifier = Modifier) {
    Spacer(modifier.size(size.toFloat().dp).drawBehind {
        scale(this.size.width / 64f, Offset.Zero) {
            drawRoundRect(NexusBlue, size = Size(64f, 64f), cornerRadius = CornerRadius(14f))
            for (path in mark) drawPath(path, Color.White, style = Stroke(3.6f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    })
}

// ── Surfaces ────────────────────────────────────────────

/** A capsule of glass: no live blur (a television is too slow for it), a bright edge and more light at the top */
fun Modifier.glass(glass: Glass, radius: Number): Modifier = drawWithCache {
    val r = radius.toFloat().dp.toPx()
    val px = 1.dp.toPx()
    val whole = Path().apply { addRoundRect(RoundRect(size.toRect(), CornerRadius(r))) }
    val lower = Path().apply { addPath(whole, Offset(0f, 1.5f * px)) }
    val light = Path.combine(PathOperation.Difference, whole, lower)
    onDrawBehind {
        drawRoundRect(glass.fill, cornerRadius = CornerRadius(r))
        drawRoundRect(glass.rim, Offset(px / 2, px / 2), Size(size.width - px, size.height - px), CornerRadius(r - px / 2), Stroke(px))
        drawPath(light, glass.top)
    }
}

/** A picture melting into the page: parts of the way and how much of the colour stands there, from the bottom or from the left */
fun Modifier.fade(colour: Color, vararg stops: Pair<Float, Float>, up: Boolean = false): Modifier = drawWithCache {
    val colours = stops.map { (at, alpha) -> at to colour.copy(alpha = colour.alpha * alpha) }.toTypedArray()
    val brush = if (up) Brush.verticalGradient(*colours, startY = size.height, endY = 0f) else Brush.horizontalGradient(*colours)
    onDrawBehind { drawRect(brush) }
}

/** The light on the top left corner of the card under the focus (155° of CSS) */
fun DrawScope.sheen(brush: Brush, radius: Float, amount: Float) {
    if (amount > 0f) drawRoundRect(brush, cornerRadius = CornerRadius(radius), alpha = amount)
}

fun sheenBrush(size: Size): Brush {
    val turn = 155 * PI / 180
    val length = abs(size.width * sin(turn)) + abs(size.height * cos(turn))
    val way = Offset((sin(turn) * length / 2).toFloat(), (-cos(turn) * length / 2).toFloat())
    val middle = Offset(size.width / 2, size.height / 2)
    return Brush.linearGradient(
        0f to Color.White.copy(alpha = .34f), .26f to Color.White.copy(alpha = .08f), .44f to Color.White.copy(alpha = 0f),
        start = middle - way, end = middle + way,
    )
}

// ── Shadows ─────────────────────────────────────────────

/** A soft shadow: `pad` pixels around the shape, `down` below it. Made small, once per size, then stretched. */
enum class Lift(val pad: Int, val down: Int, val blur: Float, val alpha: Float, val small: Int) {
    Card(90, 34, 35f, .55f, 3), Button(44, 18, 17f, .45f, 2), Panel(110, 30, 45f, .55f, 4);

    private val made = HashMap<Size, ImageBitmap>()

    fun of(w: Float, h: Float, radius: Float): ImageBitmap = made.getOrPut(Size(w, h)) {
        val s = small.toFloat()
        val picture = createBitmap(((w + 2 * pad) / s).roundToInt(), ((h + 2 * pad) / s).roundToInt())
        val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
        paint.alpha = (alpha * 255).roundToInt()
        // (Android counts a blur by its radius, CSS and SVG by its deviation)
        paint.maskFilter = BlurMaskFilter((blur / s - .5f) / .57735f, BlurMaskFilter.Blur.NORMAL)
        android.graphics.Canvas(picture).drawRoundRect(pad / s, pad / s, (pad + w) / s, (pad + h) / s, radius / s, radius / s, paint)
        picture.asImageBitmap()
    }
}

fun DrawScope.lift(kind: Lift, radius: Number, amount: Float) {
    if (amount <= 0f) return
    val one = density
    val picture = kind.of((size.width / one).roundToInt().toFloat(), (size.height / one).roundToInt().toFloat(), radius.toFloat())
    drawImage(
        picture, IntOffset.Zero, IntSize(picture.width, picture.height),
        IntOffset((-kind.pad * one).roundToInt(), ((kind.down - kind.pad) * one).roundToInt()),
        IntSize((size.width + 2 * kind.pad * one).roundToInt(), (size.height + 2 * kind.pad * one).roundToInt()), alpha = amount,
    )
}

/** Nothing but the page's own colour */
@Composable
fun Blank(modifier: Modifier) = Spacer(modifier.background(LocalInk.current.bg))
