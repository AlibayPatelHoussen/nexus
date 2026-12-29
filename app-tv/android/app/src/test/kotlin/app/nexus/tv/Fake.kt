package app.nexus.tv

import android.os.Looper
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.nexus.tv.net.Sound
import app.nexus.tv.net.json
import app.nexus.tv.player.Told
import app.nexus.tv.player.Video
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.Assert.fail
import org.robolectric.Shadows.shadowOf
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/** What the main thread has to do (answers, delays, moves), until `done`; its clock is not the real one */
fun until(what: String, done: () -> Boolean) {
    val main = shadowOf(Looper.getMainLooper())
    repeat(1500) {
        main.idle()
        if (done()) return
        Thread.sleep(2)
        main.idleFor(Duration.ofMillis(4))
    }
    fail("Never seen: $what")
}

fun pass(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

class Asked(val what: String, val body: JsonObject?, val session: String?) {
    operator fun get(name: String) = (body?.get(name) as? JsonPrimitive)?.content
}

/** A Nexus that answers what the test says: `says["GET /api/tv/page/films"] = { """{…}""" }` (the `data` of the answer) */
class Fake : Dispatcher() {
    class Refusal(val status: Int, val error: String = "Non", val code: String? = null) : Exception()

    private val server = MockWebServer().also {
        it.dispatcher = this
        it.start()
    }
    val address = server.url("/").toString().removeSuffix("/")
    val asked = CopyOnWriteArrayList<Asked>()
    val says = ConcurrentHashMap<String, (Asked) -> String>()
    fun end() = server.close()
    fun asked(what: String) = asked.filter { it.what == what }

    override fun dispatch(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath + request.url.encodedQuery?.let { "?$it" }.orEmpty()
        val body = request.body?.utf8()?.takeIf { it.startsWith("{") }?.let { json.parseToJsonElement(it).jsonObject }
        val ask = Asked("${request.method} $path", body, request.headers["Authorization"])
        asked += ask
        if (path == "/api/health") return answer(200, """{"status":"ok","startedAt":"2026-01-01"}""")
        val said = says[ask.what] ?: says["${request.method} ${request.url.encodedPath}"] ?: return answer(404, """{"success":false,"error":"Introuvable"}""")
        return try {
            answer(200, """{"success":true,"data":${said(ask)}}""")
        } catch (no: Refusal) {
            answer(no.status, """{"success":false,"error":"${no.error}"${no.code?.let { ""","code":"$it"""" }.orEmpty()}}""")
        }
    }

    private fun answer(status: Int, text: String) = MockResponse.Builder().code(status).addHeader("Content-Type", "application/json").body(text).build()
}

/** A player that does what the test says */
class FakeVideo(val told: (Told, String) -> Unit) : Video {
    var url = ""
    var from: Double? = null
    var sound: Sound? = null
    var released = false
    override var position = 0.0
    override var duration = 0.0
    override var seen by mutableStateOf(false)
    override var paused = false

    override fun play(url: String, format: String, from: Double?) {
        this.url = url
        this.from = from
        position = from ?: 0.0
        paused = false
    }

    /** The first picture */
    fun plays() {
        seen = true
        told(Told.Playing, "")
    }

    override fun seek(to: Double) { position = to }
    override fun sound(want: Sound?) { sound = want }
    override fun stop() {
        url = ""
        seen = false
    }

    override fun release() { released = true }

    @Composable
    override fun Draw() {}
}
