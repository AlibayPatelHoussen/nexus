package app.nexus.tv.ui

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import java.util.Calendar

/** A translucent surface: its fill, the thin edge around it, the light on its top */
@Immutable
class Glass(val fill: Color, val rim: Color, val top: Color)

/** The colours of DESIGN.md */
@Immutable
class Ink(
    val dark: Boolean,
    val bg: Color, val surface: Color, val plate: Color,
    val label: Color, val label2: Color,
    val fill: Color, val sep: Color,
    /** A button that is not over a picture (one may still be behind it) */
    val button: Color,
    /** Behind the current page's icon; that icon at rest; behind the current season */
    val on: Color, val icon: Color, val pill: Color,
    val ring: Color, val focusBg: Color, val focusFg: Color,
    val red: Color, val green: Color,
    /** How strong the shadows are */
    val lift: Float,
    val rail: Glass, val panel: Glass,
)

private fun white(alpha: Float) = Color.White.copy(alpha = alpha)
private fun black(alpha: Float) = Color.Black.copy(alpha = alpha)

val Sombre = Ink(
    dark = true,
    bg = Color(0xFF1C1C1E), surface = Color(0xFF2C2C2E), plate = Color(0xFF3A3A3D),
    label = Color(0xFFF5F5F7), label2 = Color(0xFFB4B4BA),
    fill = Color(0x42787880), sep = white(.1f), button = Color(0x42787880),
    on = white(.2f), icon = white(.82f), pill = white(.24f),
    ring = Color.White, focusBg = Color.White, focusFg = Color(0xFF111113),
    red = Color(0xFFFF6961), green = Color(0xFF30D158), lift = 1f,
    rail = Glass(Color(62, 62, 67, 184), white(.12f), white(.3f)),
    panel = Glass(Color(0xFF2C2C30), white(.12f), white(.28f)),
)

val Clair = Ink(
    dark = false,
    bg = Color(0xFFF5F5F7), surface = Color.White, plate = Color(0xFFE3E3E8),
    label = Color(0xFF1D1D1F), label2 = Color(0xFF5F5F65),
    fill = Color(0x24787880), sep = Color(0x293C3C43), button = Color(0xE6E4E4E9),
    on = black(.08f), icon = Color(0xFF3A3A3E), pill = black(.1f),
    ring = Color(0xFF0071E3), focusBg = Color(0xFF0071E3), focusFg = Color.White,
    red = Color(0xFFD70015), green = Color(0xFF34C759), lift = .55f,
    rail = Glass(white(.86f), black(.06f), Color.White),
    panel = Glass(Color.White, black(.06f), Color.White),
)

/** Over a picture, in both appearances */
val OverPicture = Glass(white(.18f), white(.2f), white(.45f))
val Tile = Glass(white(.12f), white(.12f), white(.32f))
val HeartRed = Color(0xFFFF453A)
val NexusBlue = Color(0xFF0071E3)
val Avatar = Color(0xFF5856D6)
val LiveRed = Color(0xFFD70015)

/** « Auto »: dark in the evening and at night, by the television's own clock */
fun inkFor(look: String, hour: Int = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)): Ink = when (look) {
    "clair" -> Clair
    "sombre" -> Sombre
    else -> if (hour in 8..18) Clair else Sombre
}

val LocalInk = staticCompositionLocalOf { Sombre }
