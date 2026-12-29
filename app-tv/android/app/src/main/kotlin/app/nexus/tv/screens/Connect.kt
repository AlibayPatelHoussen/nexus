package app.nexus.tv.screens

import android.content.Context
import android.graphics.BitmapFactory
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import app.nexus.tv.App
import app.nexus.tv.BuildConfig
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.CodeAsk
import app.nexus.tv.net.NewCode
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.Logo
import app.nexus.tv.ui.NexusBlue
import app.nexus.tv.ui.Tile
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.glass
import app.nexus.tv.ui.ruler
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

fun hostOf(address: String) = address.substringAfter("://").substringBefore('/')

/** The name given to the television by its owner, else its model */
private fun televisionName(context: Context): String =
    runCatching { Settings.Global.getString(context.contentResolver, "device_name") }.getOrNull()?.takeIf { it.isNotBlank() } ?: Build.MODEL.orEmpty().ifBlank { "Télévision" }

private fun televisionModel(): String {
    val (maker, model) = Build.MANUFACTURER.orEmpty() to Build.MODEL.orEmpty()
    return if (model.startsWith(maker, true)) model else "${maker.replaceFirstChar { it.uppercase() }} $model".trim()
}

/** What became of a code */
private enum class End { Used, Refused, Old, Lost }

private val Light = Color(0xFFF5F5F7)
private val Grey = Color(0xFFB4B4BA)

/** The code to scan or to type on a phone already signed in */
class Connect(app: App) : Screen(app) {
    override val menu get() = false
    override fun clock(ink: Ink) = null
    private var code by mutableStateOf<NewCode?>(null)
    private var trouble by mutableStateOf("")
    private var asking: Job? = null
    private val buttons = Buttons { app.toAddress() }.apply { show(listOf(Button("address", "Changer d’adresse", pad = 34))) }
    override val spoken get() = trouble.ifEmpty { "Connecte cette télévision. Dans Nexus, sur ton téléphone : Réglages, Télévision, puis le code ${code?.code.orEmpty().toList().joinToString(" ")}" }

    override fun press(key: Key, held: Int) = buttons.press(key)

    override fun enter(first: Boolean) = ask()
    override fun hidden() { asking?.cancel() }
    override fun shown() = ask()

    private fun ask() {
        asking?.cancel()
        asking = scope.launch {
            var lost = 0 // codes that came to nothing
            while (true) {
                val ask = CodeAsk("android", televisionName(app.context), televisionModel(), BuildConfig.VERSION_NAME, api.address)
                val answer = api.post<NewCode, CodeAsk>("/api/auth/tv/code", ask)
                code = answer.data
                trouble = answer.error
                when (answer.data?.let { waited(it) }) {
                    End.Used -> return@launch
                    End.Refused, End.Old -> continue
                    End.Lost -> {
                        code = null
                        trouble = "Ce code ne sert plus : un nouveau arrive dans un instant."
                    }
                    null -> Unit
                }
                // Later and later: asked in a loop, Nexus would end up refusing them all
                lost++
                delay((10 * lost - 5).coerceAtMost(60) * 1000L)
            }
        }
    }

    /** Until the code is used, refused, at the end of its time, or unknown to Nexus before that */
    private suspend fun waited(code: NewCode): End {
        val since = SystemClock.elapsedRealtime()
        delay(code.interval * 1000L)
        while (true) {
            when (api.poll(code.deviceCode).data?.status) {
                "ok" -> {
                    app.start()
                    app.say("Connecté")
                    return End.Used
                }
                "refused" -> {
                    app.say("Connexion refusée sur le téléphone")
                    return End.Refused
                }
                "expired" -> return if (SystemClock.elapsedRealtime() - since >= (code.expiresIn - 10) * 1000L) End.Old else End.Lost
                null -> delay(5000)
                else -> delay(3000)
            }
        }
    }

    @Composable
    override fun Draw(here: Boolean) {
        // (its own colours: the same in both appearances)
        Spacer(Modifier.at(0, 0, 1920, 1080).drawWithCache {
            val night = Brush.verticalGradient(listOf(Color(0xFF232327), Color(0xFF161618)))
            val middle = Offset(size.width * .76f, size.height * .46f)
            val long = size.width * 770 / 1920
            val glow = Brush.radialGradient(listOf(NexusBlue.copy(alpha = .34f), NexusBlue.copy(alpha = 0f)), middle, long)
            onDrawBehind {
                drawRect(night)
                scale(1f, 760f / 1100, middle) { drawRect(glow, Offset(-size.width, -size.height), Size(size.width * 3, size.height * 3)) }
            }
        })
        Logo(80, Modifier.at(160, 112))
        Words("Nexus", 48, 80, FontWeight.Bold, Light, Modifier.at(264, 112), spacing = -.03)
        Words("Connecte cette télévision", 68, 78, FontWeight.Bold, Light, Modifier.at(157, 288), spacing = -.03)
        Words("Scanne le code avec ton téléphone, ou ouvre Nexus et va dans", 31, 44, FontWeight.Normal, Color(0xFFD6D6DB), Modifier.at(160, 392))
        Row(Modifier.at(160, 436)) {
            Words("Réglages › Télévision", 31, 44, FontWeight.SemiBold, Color.White)
            Words(", puis saisis :", 31, 44, FontWeight.Normal, Color(0xFFD6D6DB))
        }
        Words(trouble, 29, 42, FontWeight.Medium, Color(0xFFFF6961), Modifier.at(160, 560), w = 900, lines = 2)
        Words("Rien à taper sur la télécommande : ton mot de passe reste sur ton téléphone.\nLe code change toutes les 10 minutes.", 26, 38, FontWeight.Normal, Grey, Modifier.at(160, 706), w = 1000, lines = 2)
        code?.let { Code(it) }
        val host = hostOf(code?.page ?: api.address)
        Words(host, 26, 72, FontWeight.Normal, Grey, Modifier.at(160, 944))
        buttons.Draw(here, Modifier.at(160 + ruler(26, 72, FontWeight.Normal).width(host) + 44, 944))
    }

    @Composable
    private fun Code(said: NewCode) {
        said.code.forEachIndexed { i, letter ->
            Free(Modifier.at(160 + i * 124 + if (i > 2) 38 else 0, 524, 108, 138).glass(Tile, 28)) {
                Words(letter.toString(), 78, 138, FontWeight.Bold, Color.White, w = 108, align = TextAlign.Center)
            }
        }
        Spacer(Modifier.at(160 + 3 * 124, 590, 22, 6).drawBehind { drawRoundRect(Color.White.copy(alpha = .4f), cornerRadius = CornerRadius(size.height / 2)) })
        val picture = remember(said.qr) {
            runCatching { Base64.decode(said.qr.orEmpty(), Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) }?.asImageBitmap() }.getOrNull()
        }
        if (picture != null) Image(picture, "QR code de connexion", Modifier.at(1290, 300, 420, 420))
    }
}
