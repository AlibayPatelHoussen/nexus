package app.nexus.tv.screens

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.parts.Notice
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Logo
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.going
import kotlinx.coroutines.delay

/** While Nexus is asked what to show; or why it could not be (`trouble`) */
class Opening(app: App, trouble: String = "") : Screen(app) {
    override val menu get() = false
    override fun clock(ink: Ink) = null
    private val notice = Notice(960) { if (it == "other") app.toAddress() else app.start() }
    override val spoken get() = if (notice.shown) notice.spoken else "Nexus"

    init { if (trouble.isNotEmpty()) notice.show("Nexus ne répond pas", trouble, "Réessayer", "Changer d’adresse") }

    override fun press(key: Key, held: Int) = notice.press(key)

    @Composable
    override fun Draw(here: Boolean) {
        notice.Draw(here)
        if (notice.shown) return
        var slow by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) {
            delay(2500)
            slow = true
        }
        val word = going(slow, 400)
        Logo(180, Modifier.at(870, 450))
        Words("Connexion à Nexus…", 29, 42, FontWeight.Normal, LocalInk.current.label2, Modifier.at(460, 666).graphicsLayer { alpha = word.value }, w = 1000, align = TextAlign.Center)
    }
}
