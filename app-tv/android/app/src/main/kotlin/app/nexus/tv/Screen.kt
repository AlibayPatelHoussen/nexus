package app.nexus.tv

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import app.nexus.tv.ui.Ink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * A page of the app. It is made of pieces (`parts/`) that are plain objects: they get the keys (`press`), keep what is
 * looked at, and draw themselves. What a page or a piece does not do with a key goes to the one above it, up to App.
 */
abstract class Screen(protected val app: App) {
    protected val api get() = app.api

    /** Ends with the page */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** The menu stands at its left */
    open val menu get() = true

    /** Over a video everything is dark, whatever the appearance */
    open val overVideo get() = false

    /** What stands under the focus, for those who listen to their television */
    open val spoken get() = ""

    /** Of the clock (null: no clock) */
    open fun clock(ink: Ink): Color? = ink.label

    /** Shown: for the first time, or again */
    open fun enter(first: Boolean) {}

    /** Another page is over it, or it is over (`last`) */
    open fun leave(last: Boolean) {}

    /** `held`: how many times this key came again since it is down */
    open fun press(key: Key, held: Int): Boolean = false
    open fun back(): Boolean = false

    /** From a keyboard plugged into the television */
    open fun type(letter: Char): Boolean = false

    /** The person went to another app, came back */
    open fun hidden() {}
    open fun shown() {}

    /** `here`: the keys are for this page (not for the menu over it) */
    @Composable
    abstract fun Draw(here: Boolean)
}
