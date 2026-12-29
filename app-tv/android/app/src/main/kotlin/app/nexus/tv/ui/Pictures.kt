package app.nexus.tv.ui

import android.content.Context
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Image
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import coil3.compose.asPainter
import coil3.compose.AsyncImage
import coil3.imageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.crossfade

/** The address of Nexus, before that of its pictures */
val LocalNexus = staticCompositionLocalOf { "" }

/** Kept under its own name, without Nexus' address: the same picture at home and by the internet */
fun pictureOf(context: Context, nexus: String, path: String): ImageRequest.Builder =
    ImageRequest.Builder(context).data(if (path.startsWith("/")) nexus + path else path).memoryCacheKey(path).diskCacheKey(path)

@Composable
fun Picture(path: String?, modifier: Modifier, scale: ContentScale = ContentScale.Crop, alpha: Float = 1f, align: Alignment = Alignment.Center, onError: () -> Unit = {}) {
    if (path.isNullOrEmpty()) return
    val context = LocalContext.current
    val nexus = LocalNexus.current
    val asked = remember(path, nexus) { pictureOf(context, nexus, path).crossfade(120).build() }
    AsyncImage(asked, null, modifier, contentScale = scale, alpha = alpha, alignment = align, onError = { onError() })
}

private class Layer(val painter: Painter?)

/** The picture behind a page: another one comes over it once it is there */
@Composable
fun Backdrop(path: String?, w: Int, h: Int, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val nexus = LocalNexus.current
    val density = LocalDensity.current.density
    val layers = remember { mutableStateListOf<Layer>() }
    var shown by remember { mutableStateOf("") }
    LaunchedEffect(path, nexus) {
        val wanted = path.orEmpty()
        if (wanted == shown) return@LaunchedEffect
        if (wanted.isEmpty()) {
            layers += Layer(null)
        } else {
            val answer = context.imageLoader.execute(pictureOf(context, nexus, wanted).size((w * density).toInt(), (h * density).toInt()).build())
            layers += Layer((answer as? SuccessResult ?: return@LaunchedEffect).image.asPainter(context))
        }
        shown = wanted
    }
    Free(modifier.then(Modifier.at(0, 0, w, h))) {
        for (layer in layers) key(layer) { Over(layer, w, h) { layers.indexOf(layer).let { if (it > 0) layers.removeRange(0, it) } } }
    }
}

@Composable
private fun Over(layer: Layer, w: Int, h: Int, there: () -> Unit) {
    val amount = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        amount.animateTo(1f, quick(450))
        there()
    }
    val whole = Modifier.at(0, 0, w, h).graphicsLayer { alpha = amount.value }
    if (layer.painter == null) Blank(whole) else Image(layer.painter, null, whole, contentScale = ContentScale.Crop)
}
