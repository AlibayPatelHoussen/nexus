package app.nexus.tv.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.nexus.tv.App
import app.nexus.tv.BuildConfig
import app.nexus.tv.Installed
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.Update
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.parts.Face
import app.nexus.tv.ui.Clair
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Icon
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.Lift
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.NexusBlue
import app.nexus.tv.ui.Sombre
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.going
import app.nexus.tv.ui.lift
import app.nexus.tv.ui.ruler
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** « Auto », « Clair », « Sombre »: what is kept, what is written */
private val LOOKS = listOf("" to "Auto", "clair" to "Clair", "sombre" to "Sombre")

/** The appearance, the account */
class Settings(app: App) : Screen(app) {
    private enum class Zone { Looks, Out, Update }

    private var zone by mutableStateOf(Zone.Looks)
    private var at by mutableIntStateOf(LOOKS.indexOfFirst { it.first == app.look }.coerceAtLeast(0))
    private var leaving: Job? = null
    private var updating: Job? = null
    private val out = Buttons { signOut() }.apply { show(listOf(Button("out", "Se déconnecter", Lucide.Out, pad = 34, red = true))) }
    private val update = Buttons { install() }.apply { name("Mettre à jour") }
    private fun Buttons.name(label: String) = show(listOf(Button("update", label, pad = 34)))
    override val spoken get() = when (zone) {
        Zone.Looks -> "Apparence, ${LOOKS[at].second}${if (LOOKS[at].first == app.look) ", choisi" else ""}"
        Zone.Out -> out.spoken
        Zone.Update -> update.spoken
    }

    override fun enter(first: Boolean) {
        Installed.onTrouble = {
            updating?.cancel()
            update.name("Mettre à jour")
            app.say(it)
        }
    }

    override fun leave(last: Boolean) { Installed.onTrouble = null }

    private fun signOut() {
        if (leaving?.isActive == true) return
        leaving = scope.launch {
            api.signOut()
            app.signedOut()
        }
    }

    /** Nexus gives its version, the system puts it in place: this one then closes */
    private fun install() {
        if (updating?.isActive == true) return
        val next = Update(app.context, api)
        if (!next.allowed && app.host.allowUpdates()) return app.say("Autorise Nexus, puis appuie sur Retour.")
        updating = scope.launch {
            update.name("Téléchargement…")
            val trouble = next.install { scope.launch { update.name("Téléchargement… $it\u00a0%") } }
            if (trouble == null) {
                update.name("Installation…")
                app.say("L’app va se fermer : rouvre-la ensuite.")
                delay(20_000) // (the system does not always say that it was given up)
            }
            update.name("Mettre à jour")
            if (trouble != null) app.say(trouble)
        }
    }

    /** The person comes back from the system's page */
    fun allowed() {
        zone = Zone.Update
        if (Update(app.context, api).allowed) install() else app.say("Sans cette autorisation, la mise à jour ne peut pas s’installer.")
    }

    override fun press(key: Key, held: Int): Boolean {
        when (zone) {
            Zone.Looks -> when (key) {
                Key.Left -> if (at > 0) at-- else return false
                Key.Right -> at = (at + 1).coerceAtMost(LOOKS.lastIndex)
                Key.Down -> zone = Zone.Out
                Key.Ok -> app.wear(LOOKS[at].first)
                else -> return false
            }
            Zone.Out -> if (!out.press(key)) when (key) {
                Key.Up -> zone = Zone.Looks
                Key.Down -> if (app.update) zone = Zone.Update
                Key.Right -> {}
                else -> return false
            }
            Zone.Update -> if (!update.press(key)) when (key) {
                Key.Up -> zone = Zone.Out
                Key.Down, Key.Right -> {}
                else -> return false
            }
        }
        return true
    }

    @Composable
    override fun Draw(here: Boolean) {
        val ink = LocalInk.current
        Words("Réglages", 60, 72, FontWeight.Bold, ink.label, Modifier.at(182, 84), spacing = -.03)
        Words("Apparence", 32, 40, FontWeight.Bold, ink.label, Modifier.at(184, 214), spacing = -.015)
        LOOKS.forEachIndexed { i, (look, name) -> One(look, name, here && zone == Zone.Looks && i == at, Modifier.at(184 + i * 484, 276)) }
        Words("Auto : clair le jour, sombre le soir. Ce choix est propre à cette télévision.", 25, 36, FontWeight.Normal, ink.label2, Modifier.at(184, 620))
        Words("Compte", 32, 40, FontWeight.Bold, ink.label, Modifier.at(184, 716), spacing = -.015)
        Spacer(Modifier.at(184, 776, 1408, 132).background(ink.surface, RoundedCornerShape(32.dp)))
        Face(app.user.initial, 76, 36, Modifier.at(218, 804))
        Words(app.user.name, 30, 38, FontWeight.SemiBold, ink.label, Modifier.at(320, 806), w = 800)
        Words(hostOf(api.address), 25, 34, FontWeight.Normal, ink.label2, Modifier.at(320, 844), w = 800)
        Box(Modifier.at(962, 806, 600, 72), Alignment.CenterEnd) { out.Draw(here && zone == Zone.Out, over = false) }
        val version = "Nexus pour la télévision · version ${BuildConfig.VERSION_NAME}${if (app.update) " · une nouvelle est prête" else ""}"
        Words(version, 25, 36, FontWeight.Normal, ink.label2, Modifier.at(184, 938))
        if (app.update) update.Draw(here && zone == Zone.Update, Modifier.at(184 + ruler(25, 36, FontWeight.Normal).width(version) + 36, 920), over = false)
    }

    @Composable
    private fun One(look: String, name: String, lit: Boolean, modifier: Modifier) {
        val ink = LocalInk.current
        val amount = going(lit, 160)
        Free(modifier) {
            Spacer(Modifier.at(0, 0, 440, 248).graphicsLayer {
                scaleX = 1 + .07f * amount.value
                scaleY = scaleX
            }.drawBehind {
                lift(Lift.Card, 28, amount.value * ink.lift)
                val px = density
                if (amount.value > 0) drawRoundRect(ink.ring, Offset(-2.5f * px, -2.5f * px), Size(size.width + 5 * px, size.height + 5 * px), CornerRadius(30.5f * px), Stroke(5 * px), alpha = amount.value)
            }.clip(RoundedCornerShape(28.dp)).drawBehind {
                small(if (look == "sombre") Sombre else Clair)
                if (look.isEmpty()) {
                    val half = Path().apply {
                        moveTo(size.width * 200 / 344, 0f)
                        lineTo(size.width, 0f)
                        lineTo(size.width, size.height)
                        lineTo(size.width * 144 / 344, size.height)
                        close()
                    }
                    clipPath(half) { small(Sombre) }
                }
                drawRoundRect(Color(128, 128, 136).copy(alpha = .42f), cornerRadius = CornerRadius(28 * density), style = Stroke(2 * density))
            })
            Box(Modifier.graphicsLayer { translationY = 8 * density * amount.value }.at(0, 268, 440, 36), Alignment.Center) {
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (look == app.look) {
                        Box(Modifier.size(32.dp).background(NexusBlue, RoundedCornerShape(16.dp)), Alignment.Center) { Icon(Lucide.Check, 20, Color.White, width = 3.6f) }
                    } else {
                        Spacer(Modifier.size(32.dp).drawBehind { drawCircle(ink.label2, size.width / 2 - 1.5f * density, style = Stroke(3 * density)) })
                    }
                    Words(name, 28, 36, FontWeight.SemiBold, ink.label)
                }
            }
        }
    }
}

private val POSTERS = listOf(0xFFC8553D, 0xFF588B8B, 0xFFF2C14E, 0xFF5B7DB1, 0xFF8E6C8A, 0xFF6A994E).map { Color(it) }

/** A small television in the appearance it stands for (344 × 194) */
private fun DrawScope.small(ink: Ink) = scale(size.width / 344, Offset.Zero) {
    fun box(colour: Color, x: Number, y: Number, w: Number, h: Number, r: Number = 0) =
        drawRoundRect(colour, Offset(x.toFloat(), y.toFloat()), Size(w.toFloat(), h.toFloat()), CornerRadius(r.toFloat()))
    box(ink.bg, 0, 0, 344, 194)
    box(if (ink.dark) Color(0xFF4B5A64) else Color(0xFFA9BCC8), 96, 0, 248, 118)
    drawRect(Brush.verticalGradient(listOf(ink.bg.copy(alpha = 0f), ink.bg), 60f, 119f), Offset(95f, 60f), Size(250f, 59f))
    drawRect(Brush.horizontalGradient(listOf(ink.bg, ink.bg.copy(alpha = 0f)), 95f, 246f), Offset(95f, 0f), Size(151f, 119f))
    box(if (ink.dark) Color(0xFF4A4A4E) else Color.White, 14, 42, 18, 110, 9)
    box(ink.label, 48, 28, 104, 13, 6.5)
    box(ink.label2, 48, 50, 76, 7, 3.5)
    box(ink.label2, 48, 62, 88, 7, 3.5)
    POSTERS.forEachIndexed { i, colour -> box(colour, 48 + i * 50, 112, 40, 60, 6) }
}
