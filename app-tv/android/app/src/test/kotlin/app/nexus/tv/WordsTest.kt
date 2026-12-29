package app.nexus.tv

import android.media.MediaCodecInfo.CodecProfileLevel
import app.nexus.tv.net.cuesOf
import app.nexus.tv.net.json
import app.nexus.tv.parts.at
import app.nexus.tv.player.pictures
import app.nexus.tv.screens.addressesOf
import app.nexus.tv.screens.faster
import app.nexus.tv.screens.hostOf
import app.nexus.tv.screens.panelName
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Test

class WordsTest {
    @Test
    fun `lengths are written like on the server`() {
        assertEquals(listOf("0:00", "1:05", "59:59", "1:02:03"), listOf(0.0, 65.4, 3599.0, 3723.0).map(::stamp))
    }

    @Test
    fun `an address is typed without its beginning`() {
        assertEquals(listOf("https://nexus.exemple.fr", "http://nexus.exemple.fr", "http://nexus.exemple.fr:3001"), addressesOf(" nexus.exemple.fr/ "))
        assertEquals(listOf("http://192.168.1.20:3001", "http://192.168.1.20"), addressesOf("192.168.1.20"))
        assertEquals(listOf("http://192.168.1.20:3001", "https://192.168.1.20:3001"), addressesOf("192.168.1.20:3001"))
        assertEquals(emptyList<String>(), addressesOf(" "))
        assertEquals("nexus.exemple.fr", hostOf("https://nexus.exemple.fr/tv?code=1"))
    }

    @Test
    fun `the panel is named by what it holds`() {
        assertEquals("Langue et sous-titres", panelName(listOf("Langue", "Sous-titres")))
        assertEquals("Audio et sous-titres", panelName(listOf("Version", "Audio", "Sous-titres")))
        assertEquals("Version et Audio", panelName(listOf("Version", "Audio")))
        assertEquals("Sous-titres", panelName(listOf("Sous-titres")))
    }

    @Test
    fun `a held key goes faster and faster`() = assertEquals(listOf(1, 1, 2, 4, 8), listOf(0, 10, 11, 25, 60).map(::faster))

    @Test
    fun `subtitles are found by their moment`() {
        val cues = cuesOf(json.parseToJsonElement("""[[1.5, 3, "Bonjour"], [3, 4.25, "Au revoir"], [9, 10, "Fin"]]""").jsonArray)
        assertEquals(listOf(null, "Bonjour", "Au revoir", null, "Fin", null), listOf(1.0, 1.5, 3.0, 4.25, 9.5, 11.0).map { cues.at(it)?.text })
        assertEquals(null, cuesOf(json.parseToJsonElement("[]").jsonArray).at(1.0))
    }

    @Test
    fun `a decoder says whether it takes ten bits`() {
        assertEquals(listOf("hevc"), pictures("video/hevc", setOf(CodecProfileLevel.HEVCProfileMain)))
        assertEquals(listOf("hevc", "hevc10"), pictures("video/hevc", setOf(CodecProfileLevel.HEVCProfileMain, CodecProfileLevel.HEVCProfileMain10)))
        // (never said: Nexus converts it)
        assertEquals(emptyList<String>(), pictures("video/mp4v-es", emptySet()))
    }
}
