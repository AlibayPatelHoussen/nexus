package app.nexus.tv.parts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.Key
import app.nexus.tv.ui.HeartRed
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.OverPicture
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.glass
import app.nexus.tv.ui.going
import app.nexus.tv.ui.lift

/** Without a label: a round button, whose `name` is for who listens to the television */
class Button(val id: String, val label: String = "", val icon: Lucide? = null, val pad: Int = 38, val red: Boolean = false, val filled: Boolean = icon == Lucide.Play, val name: String = label)

/** Capsules side by side */
class Buttons(private val gap: Int = 22, private val chosen: (String) -> Unit) {
    var items by mutableStateOf(emptyList<Button>())
        private set
    private var index by mutableIntStateOf(0)
    val spoken get() = items.getOrNull(index)?.name.orEmpty()

    /** The focus stays on its button when the others change */
    fun show(list: List<Button>) {
        val id = items.getOrNull(index)?.id
        val same = list.indexOfFirst { it.id == id }
        items = list
        index = if (same >= 0) same else if (index < list.size) index else 0
    }

    fun press(key: Key): Boolean {
        when (key) {
            Key.Left -> if (index > 0) index-- else return false
            Key.Right -> if (index < items.lastIndex) index++ else return false
            Key.Ok -> chosen((items.getOrNull(index) ?: return false).id)
            else -> return false
        }
        return true
    }

    /** `over` a picture they are of glass, and the one under the focus is white whatever the appearance */
    @Composable
    fun Draw(focused: Boolean, modifier: Modifier = Modifier, over: Boolean = true) {
        Row(modifier, Arrangement.spacedBy(gap.dp)) {
            items.forEachIndexed { i, item -> key(item.id) { One(item, focused && i == index, over) } }
        }
    }
}

@Composable
private fun One(button: Button, lit: Boolean, over: Boolean) {
    val ink = LocalInk.current
    val amount = going(lit, 160)
    val front = if (over) Color.White else ink.focusBg
    val colour = when {
        lit -> if (over) Color(0xFF111113) else ink.focusFg
        button.red -> ink.red
        else -> if (over) Color.White else ink.label
    }
    val capsule = Modifier
        .graphicsLayer {
            scaleX = 1 + .07f * amount.value
            scaleY = scaleX
        }
        .drawBehind { lift(Lift.Button, 36, amount.value) }
        .then(if (over) Modifier.glass(OverPicture, 36) else Modifier.background(if (button.red) HeartRed.copy(alpha = .18f) else ink.button, RoundedCornerShape(36.dp)))
        .drawBehind { if (amount.value > 0) drawRoundRect(front, cornerRadius = CornerRadius(36.dp.toPx()), alpha = amount.value) }
    if (button.label.isEmpty()) {
        Box(capsule.size(72.dp), Alignment.Center) {
            if (button.icon != null) Icon(button.icon, 31, colour, width = if (button.icon == Lucide.Check) 2.6f else 2.2f, filled = button.filled)
        }
    } else {
        Row(capsule.height(72.dp).padding(horizontal = button.pad.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            if (button.icon != null) Icon(button.icon, if (button.icon == Lucide.Out) 28 else 27, colour, width = if (button.filled) 1f else 2.3f, filled = button.filled)
            Words(button.label, 28, 36, FontWeight.SemiBold, colour, spacing = -.005)
        }
    }
}
