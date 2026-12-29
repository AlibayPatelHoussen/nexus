package app.nexus.tv.net

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.serializer
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/** What Nexus answered; `status` is 0 or less when it did not */
class Answer<T>(val data: T?, val status: Int, val error: String = "", val code: String = "") {
    val ok get() = data != null
}

/**
 * The questions to Nexus (app-tv/API.md). Called on the main thread; the network and the reading of the answers are not.
 * Nexus has several addresses, at home first: the first that answers is used, another one when this one no longer does.
 */
class Api(private val kept: Kept, private val scope: CoroutineScope, private val http: OkHttpClient) {
    var address by mutableStateOf(kept.address.ifEmpty { kept.given.addresses.firstOrNull().orEmpty() })
        private set
    private var addresses = (kept.addresses + kept.given.addresses + address).filter { it.isNotEmpty() }.distinct()
    /** One of them has answered since the app opened */
    private var sure = false
    private var access = ""
    /** Changes on their way: what is read next waits for them */
    private val changes = MutableStateFlow(0)
    private var renewing: Deferred<Said?>? = null
    private var seeking: Deferred<Boolean>? = null

    val signedIn get() = kept.refresh.isNotEmpty()
    /** Nexus no longer knows this television */
    var onSignedOut: () -> Unit = {}

    suspend inline fun <reified T> get(path: String, seconds: Int = 30): Answer<T> = ask("GET", path, null, seconds, serializer<T>())
    suspend inline fun <reified T, reified B> post(path: String, body: B, seconds: Int = 30): Answer<T> =
        ask("POST", path, json.encodeToString(body), seconds, serializer<T>())

    suspend fun <T> ask(method: String, path: String, body: String?, seconds: Int, reader: DeserializationStrategy<T>): Answer<T> {
        if (method == "GET") changes.first { it == 0 }
        return read(exchange(method, path, body, seconds), reader)
    }

    /** Something Nexus has to know, whose answer changes nothing here */
    inline fun <reified B> tell(path: String, body: B) = tell("POST", path, json.encodeToString(body))
    fun tell(method: String, path: String, body: String?) {
        changes.value++
        scope.launch {
            try { exchange(method, path, body, 8) } finally { changes.value-- }
        }
    }

    fun whole(path: String?): String = if (path != null && path.startsWith("/")) address + path else path.orEmpty()

    // ── One question ────────────────────────────────────

    private class Said(val status: Int, val body: JsonObject? = null) {
        fun text(name: String) = (body?.get(name) as? JsonPrimitive)?.contentOrNull
    }

    private suspend fun exchange(method: String, path: String, body: String?, seconds: Int): Said {
        var moved = false
        var again = false
        while (true) {
            if (!sure && addresses.size > 1 && !seek()) return Said(0)
            if (access.isEmpty() && signedIn && !path.startsWith("/api/auth/tv/")) renew()?.let { return it }
            val said = send(address, method, path, body, seconds)
            if (said.status <= 0 && !moved && addresses.size > 1 && (said.status < 0 || seconds <= 30)) {
                // This television has moved, or the server's address has changed
                moved = true
                sure = false
            } else if (said.status == 401 && said.text("code") == null && signedIn && !again) {
                access = ""
                again = true
            } else {
                return said
            }
        }
    }

    private suspend fun send(host: String, method: String, path: String, body: String?, seconds: Int): Said {
        val content = if (method == "GET" || (body == null && method == "DELETE")) null else body.orEmpty().toRequestBody(JSON)
        val request = try {
            Request.Builder().url(host + path).method(method, content).apply { if (access.isNotEmpty()) header("Authorization", "Bearer $access") }.build()
        } catch (_: IllegalArgumentException) {
            return Said(-1) // (an address that is not one)
        }
        val call = http.newCall(request)
        call.timeout().timeout(seconds.toLong(), TimeUnit.SECONDS)
        return suspendCancellableCoroutine { rest ->
            rest.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) =
                    rest.resume(Said(if (e is InterruptedIOException && e !is SocketTimeoutException) 0 else -1))

                override fun onResponse(call: Call, response: Response) {
                    val said = try {
                        val text = response.use { it.body.string() }
                        // (else a page of what stands before Nexus)
                        Said(response.code, if (text.startsWith("{")) runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() else null)
                    } catch (_: IOException) {
                        Said(0)
                    }
                    rest.resume(said)
                }
            })
        }
    }

    private suspend fun <T> read(said: Said, reader: DeserializationStrategy<T>): Answer<T> {
        val success = (said.body?.get("success") as? JsonPrimitive)?.booleanOrNull
        if (said.status in 200..299 && success != false && said.body != null) {
            // (/api/health answers without « data »)
            val data: JsonElement = said.body["data"] ?: said.body
            withContext(Dispatchers.Default) { runCatching { json.decodeFromJsonElement(reader, data) }.getOrNull() }?.let { return Answer(it, said.status) }
        }
        val error = said.text("error") ?: when {
            said.status <= 0 -> GONE
            else -> "Nexus a eu un problème (${said.status}). Réessaie dans un moment."
        }
        return Answer(null, said.status, error, said.text("code").orEmpty())
    }

    // ── Its addresses ───────────────────────────────────

    /** Is it a Nexus? (nothing of this television is said to it) */
    suspend fun isNexus(host: String, seconds: Int): Boolean {
        val asked = try { Request.Builder().url("$host/api/health").build() } catch (_: IllegalArgumentException) { return false }
        val call = http.newCall(asked)
        call.timeout().timeout(seconds.toLong(), TimeUnit.SECONDS)
        return suspendCancellableCoroutine { rest ->
            rest.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = rest.resume(false)
                override fun onResponse(call: Call, response: Response) {
                    val said = runCatching { response.use { json.parseToJsonElement(it.peekBody(20_000).string()) as? JsonObject } }.getOrNull()
                    rest.resume(response.code == 200 && (said?.get("status") as? JsonPrimitive)?.contentOrNull == "ok" && said["startedAt"] != null)
                }
            })
        }
    }

    /** All asked at once; the first of the list that answers is the one used, a further one only meanwhile */
    private suspend fun seek(): Boolean {
        seeking?.takeIf { it.isActive }?.let { return it.await() }
        val found = CompletableDeferred<Boolean>().also { seeking = it }
        val asked = addresses
        var best = asked.size
        scope.launch {
            asked.mapIndexed { rank, host ->
                launch {
                    if (isNexus(host, 4) && rank < best) {
                        best = rank
                        sure = true
                        if (address != host) use(host)
                        found.complete(true)
                    }
                }
            }.joinAll()
            found.complete(false)
        }
        return found.await()
    }

    private fun use(host: String) {
        kept.address = host
        address = host
    }

    /** Said by Nexus at each opening; the one used now stays the last resort */
    fun learn(said: List<String>) {
        val all = (said + address).filter { it.isNotEmpty() }.distinct()
        addresses = all
        if (all != kept.addresses) kept.addresses = all
    }

    /** Another Nexus, chosen by the person */
    fun choose(host: String) {
        use(host)
        kept.addresses = emptyList()
        addresses = listOf(host)
        sure = true
        access = ""
    }

    // ── The session ─────────────────────────────────────

    /** Null: done. Else what Nexus said instead. */
    private suspend fun renew(): Said? {
        val running = renewing ?: scope.async {
            try {
                val ask = json.encodeToString(SessionAsk(kept.refresh))
                var said = send(address, "POST", "/api/auth/refresh", ask, 20)
                if (said.status <= 0 && addresses.size > 1) {
                    sure = false
                    if (seek()) said = send(address, "POST", "/api/auth/refresh", ask, 20)
                }
                val token = ((said.body?.get("data") as? JsonObject)?.get("accessToken") as? JsonPrimitive)?.contentOrNull
                if (said.status == 200 && token != null) {
                    access = token
                    null
                } else {
                    // (no network, a server starting again: the session is still good)
                    if (said.status == 401) {
                        forget()
                        onSignedOut()
                    }
                    said
                }
            } finally {
                renewing = null
            }
        }.also { if (it.isActive) renewing = it }
        return running.await()
    }

    private fun forget() {
        kept.refresh = ""
        access = ""
    }

    /** Has somebody said yes on a phone? Their session is then this television's. */
    suspend fun poll(deviceCode: String): Answer<Poll> {
        val answer = post<Poll, PollAsk>("/api/auth/tv/poll", PollAsk(deviceCode))
        val said = answer.data
        if (said?.status == "ok" && said.refreshToken != null) {
            kept.refresh = said.refreshToken
            access = said.accessToken.orEmpty()
        }
        return answer
    }

    /** Whatever Nexus says, this television forgets the session */
    suspend fun signOut() {
        post<JsonElement, SessionAsk>("/api/auth/logout", SessionAsk(kept.refresh), 8)
        forget()
    }

    /** A file, for which `take` gets each piece and how much is there (0 to 1); its error in words, else null */
    suspend fun fetch(path: String, take: (ByteArray, Int, Float) -> Unit): String? {
        var again = false
        while (true) {
            if (access.isEmpty() && signedIn) renew()?.let { return read(it, serializer<JsonElement>()).error }
            val (status, trouble) = withContext(Dispatchers.IO) { file(path, take) }
            if (status != 401 || !signedIn || again) return trouble
            access = ""
            again = true
        }
    }

    private fun file(path: String, take: (ByteArray, Int, Float) -> Unit): Pair<Int, String?> {
        val request = Request.Builder().url(address + path).header("Authorization", "Bearer $access").build()
        val response = try { http.newCall(request).execute() } catch (_: IOException) { return 0 to GONE }
        response.use {
            if (!response.isSuccessful) {
                val said = runCatching { json.parseToJsonElement(response.body.string()) as? JsonObject }.getOrNull()
                return response.code to ((said?.get("error") as? JsonPrimitive)?.contentOrNull ?: "Nexus a eu un problème (${response.code}). Réessaie dans un moment.")
            }
            val whole = response.body.contentLength()
            val from = response.body.byteStream()
            val piece = ByteArray(64 * 1024)
            var there = 0L
            while (true) {
                // (what goes wrong in `take` is for the one who asked)
                val n = try { from.read(piece) } catch (_: IOException) { return 0 to STOPPED }
                if (n < 0) break
                there += n
                take(piece, n, if (whole > 0) there / whole.toFloat() else 0f)
            }
            return response.code to if (whole > 0 && there != whole) STOPPED else null
        }
    }

    private companion object {
        val JSON = "application/json".toMediaType()
        const val GONE = "Nexus ne répond pas. Vérifie la connexion de la télévision."
        const val STOPPED = "Le téléchargement s’est arrêté. Réessaie."
    }
}
