package app.nexus.tv

import org.robolectric.RuntimeEnvironment
import app.nexus.tv.net.Answer
import app.nexus.tv.net.Api
import app.nexus.tv.net.Kept
import app.nexus.tv.net.ListOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.IOException

@RunWith(RobolectricTestRunner::class)
class ApiTest {
    private val nexus = Fake()
    private val kept = Kept(RuntimeEnvironment.getApplication())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var refreshes = 0

    init {
        nexus.says["POST /api/auth/refresh"] = { """{"accessToken":"a${++refreshes}"}""" }
        nexus.says["GET /api/tv/list"] = { """{"title":"Films","unknown":{"x":1}}""" }
        kept.address = nexus.address
        kept.refresh = "r"
    }

    @After
    fun end() {
        scope.cancel()
        nexus.end()
    }

    private fun api() = Api(kept, scope, OkHttpClient())

    private fun Api.list(): Answer<ListOf> {
        var said: Answer<ListOf>? = null
        scope.launch { said = get("/api/tv/list") }
        until("an answer") { said != null }
        return said!!
    }

    @Test
    fun `an access token is asked once, again when it is too old`() {
        val api = api()
        assertEquals("Films", api.list().data?.title)
        api.list()
        assertEquals(1, refreshes)
        nexus.says["GET /api/tv/list"] = { if (it.session == "Bearer a1") throw Fake.Refusal(401) else """{"title":"Encore"}""" }
        assertEquals("Encore", api.list().data?.title)
        assertEquals(2, refreshes)
    }

    /** What Nexus said instead of the file, "" when it is there */
    private fun Api.file(take: (ByteArray, Int, Float) -> Unit): String {
        var said: String? = null
        scope.launch { said = try { fetch("/api/tv/app/android", take).orEmpty() } catch (e: IOException) { "take: ${e.message}" } }
        until("the file, or a word") { said != null }
        return said!!
    }

    @Test
    fun `a file too, with an access too old`() {
        val api = api()
        api.list()
        nexus.says["GET /api/tv/app/android"] = { if (it.session == "Bearer a1") throw Fake.Refusal(401) else "\"the app\"" }
        val got = StringBuilder()
        var part = 0f
        assertEquals("", api.file { piece, n, there -> got.append(String(piece, 0, n)); part = there })
        assertTrue("$got", "the app" in got)
        assertEquals(1f, part)
        assertEquals(2, refreshes)
        assertEquals("take: full", api.file { _, _, _ -> throw IOException("full") })
        nexus.says["GET /api/tv/app/android"] = { throw Fake.Refusal(422, "Pas encore prête") }
        assertEquals("Pas encore prête", api.file { _, _, _ -> })
    }

    @Test
    fun `only a refused session signs out`() {
        var out = false
        val api = api().also { it.onSignedOut = { out = true } }
        nexus.says["POST /api/auth/refresh"] = { throw Fake.Refusal(500, "Redémarrage") }
        assertEquals("Redémarrage", api.list().error)
        assertFalse(out)
        assertTrue(api.signedIn)
        nexus.says["POST /api/auth/refresh"] = { throw Fake.Refusal(401) }
        assertEquals(401, api.list().status)
        assertTrue(out)
        assertFalse(api.signedIn)
    }

    @Test
    fun `an address that no longer answers gives way to the other one`() {
        kept.address = "http://127.0.0.1:1"
        kept.addresses = listOf("http://127.0.0.1:1", nexus.address)
        val api = api()
        assertEquals("Films", api.list().data?.title)
        assertEquals(nexus.address, api.address)
        // At home again: the first of the list is the one kept
        api.learn(listOf(nexus.address, "https://ailleurs.exemple.fr"))
        assertEquals(nexus.address, api().address)
        assertEquals(listOf(nexus.address, "https://ailleurs.exemple.fr"), kept.addresses)
    }

    @Test
    fun `no network is said in words`() {
        nexus.end()
        val said = api().list()
        assertTrue(said.status <= 0)
        assertEquals("Nexus ne répond pas. Vérifie la connexion de la télévision.", said.error)
    }

    @Test
    fun `what is read waits for what was just changed`() {
        val api = api()
        nexus.says["POST /api/tv/favorite"] = {
            Thread.sleep(150)
            "{}"
        }
        api.tell("/api/tv/favorite", mapOf("id" to "1"))
        api.list()
        assertEquals(listOf("POST /api/tv/favorite", "GET /api/tv/list"), nexus.asked.map { it.what }.filter { "/tv/" in it })
    }
}
