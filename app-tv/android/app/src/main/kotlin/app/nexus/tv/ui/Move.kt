package app.nexus.tv.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.TweenSpec
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.remember

/** Moves start at once and land softly */
private val Landing = CubicBezierEasing(.215f, .61f, .355f, 1f)
fun <T> quick(ms: Int): TweenSpec<T> = tween(ms, easing = Landing)

/** From 0 to 1 as `on` comes. Its value is read where it is drawn: nothing is composed again while it moves. */
@Composable
fun going(on: Boolean, ms: Int): State<Float> = animateFloatAsState(if (on) 1f else 0f, quick(ms), label = "going")

@Composable
fun gliding(to: Float, ms: Int): State<Float> = animateFloatAsState(to, quick(ms), label = "gliding")

/** Something of it is seen: false again only once it is all gone (and nothing is composed again in between) */
@Composable
fun seen(amount: State<Float>): Boolean = remember(amount) { derivedStateOf { amount.value > 0f } }.value

/** What waits breathes: from 1 down to `low` and back, in 1.8 s */
@Composable
fun breath(low: Float): State<Float> =
    rememberInfiniteTransition("breath").animateFloat(1f, low, infiniteRepeatable(tween(900), RepeatMode.Reverse), "breath")
