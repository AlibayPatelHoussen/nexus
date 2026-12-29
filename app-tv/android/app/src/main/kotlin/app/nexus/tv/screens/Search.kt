package app.nexus.tv.screens

import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.Found
import app.nexus.tv.parts.Channel
import app.nexus.tv.parts.Keyboard
import app.nexus.tv.parts.LETTERS
import app.nexus.tv.parts.Poster
import app.nexus.tv.parts.Shelves
import app.nexus.tv.ui.LocalInk
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class Search(app: App) : Screen(app) {
    private val low = listOf("space" to "espace", "erase" to "effacer") + if (app.host.listen != null) listOf("speak" to "parler") else emptyList()
    private val keyboard: Keyboard = Keyboard(LETTERS.map { it.toString() }, low, Lucide.Search, "Film, série, chaîne…", ::typed) { listen() }
    private val shelves = Shelves(
        left = 60, wide = 1130,
        looks = mapOf("poster" to Poster.copy(w = 230, h = 345, space = 32, title = -4, row = 464), "channel" to Channel.copy(space = 32, title = 8)),
    ) { shelf, card -> app.open(card, shelf.id) }
    private var shown by mutableStateOf(false)
    private var word by mutableStateOf("")
    private var right by mutableStateOf(false)
    private var asked: Job? = null
    override val spoken get() = word.ifEmpty { if (right) shelves.spoken else keyboard.spoken }

    private fun typed() {
        val text = keyboard.text.trim()
        asked?.cancel()
        if (text.isEmpty()) {
            shown = false
            word = ""
        } else {
            asked = scope.launch {
                delay(400)
                val answer = api.get<Found>("/api/tv/search?q=${Uri.encode(text)}")
                word = answer.data?.empty ?: answer.error
                shown = word.isEmpty()
                if (answer.data != null && shown) {
                    shelves.show(answer.data.shelves)
                    if (!right) shelves.at(null)
                }
            }
        }
    }

    private fun listen() = app.host.listen?.invoke {
        keyboard.text = it.lowercase()
        typed()
    }

    override fun press(key: Key, held: Int): Boolean {
        if (if (right) shelves.press(key) else keyboard.press(key)) return true
        if (key == Key.Right && !right && shown && !shelves.empty) right = true
        else if (key == Key.Left && right) right = false
        else return key == Key.Right
        return true
    }

    override fun back(): Boolean = right.also { right = false }

    override fun type(letter: Char): Boolean {
        right = false
        keyboard.type(letter)
        return true
    }

    @Composable
    override fun Draw(here: Boolean) {
        val ink = LocalInk.current
        keyboard.Draw(here && !right, Modifier.at(184, 92))
        // (the list starts before the first card: room for its ring and its shadow)
        if (shown) shelves.Draw(here && right, Modifier.at(790, 114))
        Words(word, 30, 42, FontWeight.Medium, ink.label2, Modifier.at(850, 480), w = 930, lines = 3, align = TextAlign.Center)
    }
}
