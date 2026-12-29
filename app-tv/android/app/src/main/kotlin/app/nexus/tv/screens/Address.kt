package app.nexus.tv.screens

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.Finder
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.parts.Keyboard
import app.nexus.tv.parts.LETTERS
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** What was typed → the addresses to try, the likeliest first */
internal fun addressesOf(typed: String): List<String> {
    val text = typed.trim().trimEnd('/')
    return when {
        text.isEmpty() -> emptyList()
        text.startsWith("http") -> listOf(text)
        Regex("[0-9.]+").matches(text) -> listOf("http://$text:3001", "http://$text")
        ':' in text -> listOf("http://$text", "https://$text")
        else -> listOf("https://$text", "http://$text", "http://$text:3001")
    }
}

/** Where Nexus is: found on this network, or typed */
class Address(app: App) : Screen(app) {
    override val menu get() = false
    override fun clock(ink: Ink) = null

    private val keyboard: Keyboard = Keyboard(LETTERS.map { it.toString() } + listOf(".", "-", ":", "/", ".fr", ".com"), listOf("erase" to "effacer", "go" to "continuer"), Lucide.Wifi, "nexus.exemple.fr") {
        if (it == "go") typed()
    }
    private val hosts = Buttons { attempt(listOf(it)) }
    private var onHosts by mutableStateOf(false)
    private var looked by mutableStateOf(false)
    private var word by mutableStateOf("")
    private var refused by mutableStateOf(false)
    private var trying: Job? = null
    override val spoken get() = "Où est Nexus ? ${word.ifEmpty { if (onHosts) hosts.spoken else keyboard.spoken }}"

    init { keyboard.text = api.address.removePrefix("https://").removePrefix("http://") }

    override fun enter(first: Boolean) {
        scope.launch {
            Finder(app.context, api).look { host ->
                hosts.show(hosts.items + Button(host, "Nexus · ${host.removePrefix("http://").removeSuffix(":3001")}", pad = 34))
                if (hosts.items.size == 1 && keyboard.text.isEmpty()) onHosts = true
            }
            looked = true
        }
    }

    private fun typed() = attempt(addressesOf(keyboard.text))

    /** One address after the other, until Nexus answers */
    private fun attempt(list: List<String>) {
        if (list.isEmpty()) return
        trying?.cancel()
        refused = false
        word = "Connexion à Nexus…"
        trying = scope.launch {
            val host = list.firstOrNull { api.isNexus(it, 8) }
            if (host != null) {
                api.choose(host)
                app.start()
            } else {
                refused = true
                word = "Nexus ne répond pas à cette adresse. Vérifie-la, et que le serveur est allumé."
            }
        }
    }

    override fun press(key: Key, held: Int): Boolean {
        if (if (onHosts) hosts.press(key) else keyboard.press(key)) return true
        if (key == Key.Right && !onHosts && hosts.items.isNotEmpty()) onHosts = true
        else if (key == Key.Left && onHosts) onHosts = false
        else return false
        return true
    }

    override fun type(letter: Char): Boolean {
        onHosts = false
        keyboard.type(letter)
        return true
    }

    override fun back(): Boolean {
        if (api.address.isEmpty()) return false
        app.start()
        return true
    }

    @Composable
    override fun Draw(here: Boolean) {
        val ink = LocalInk.current
        Words("Où est Nexus ?", 60, 72, FontWeight.Bold, ink.label, Modifier.at(158, 56), spacing = -.03)
        keyboard.Draw(here && !onHosts, Modifier.at(160, 156))
        Words("Sur ton réseau", 32, 40, FontWeight.Bold, ink.label, Modifier.at(850, 176), spacing = -.015)
        if (hosts.items.isEmpty()) {
            Words(if (looked) "Pas trouvé : le serveur n’est pas sur le même réseau que la télévision, ou il est éteint." else "Recherche de Nexus…", 27, 38, FontWeight.Normal, ink.label2, Modifier.at(850, 236), w = 900, lines = 2)
        } else {
            hosts.Draw(here && onHosts, Modifier.at(850, 236), over = false)
        }
        Words("Ou écris son adresse", 32, 40, FontWeight.Bold, ink.label, Modifier.at(850, 396), spacing = -.015)
        Words(
            "Celle que tu ouvres sur ton téléphone ou ton ordinateur, par exemple nexus.exemple.fr. Si ta télévision est chez toi, l’adresse du serveur marche aussi, par exemple 192.168.1.20.",
            27, 38, FontWeight.Normal, ink.label2, Modifier.at(850, 456), w = 860, lines = 5,
        )
        Words(word, 27, 38, FontWeight.Medium, if (refused) ink.red else ink.label2, Modifier.at(850, 680), w = 860, lines = 3)
    }
}
