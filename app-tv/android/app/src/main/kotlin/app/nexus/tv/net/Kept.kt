package app.nexus.tv.net

import android.content.Context
import androidx.core.content.edit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false; encodeDefaults = true }

/** What Nexus wrote in the app it gave: where it is, and which version this is */
@Serializable
data class Given(val addresses: List<String> = emptyList(), val build: String? = null)

/** What stays on the television */
class Kept(context: Context) {
    private val store = context.getSharedPreferences("nexus", Context.MODE_PRIVATE)
    val given: Given = runCatching { context.assets.open("nexus.json").use { json.decodeFromString<Given>(it.reader().readText()) } }.getOrDefault(Given())

    var address: String
        get() = store.getString("address", "").orEmpty()
        set(value) = store.edit { putString("address", value) }

    /** All those Nexus says it has, the home one first */
    var addresses: List<String>
        get() = store.getString("addresses", "").orEmpty().split('\n').filter { it.isNotEmpty() }
        set(value) = store.edit { putString("addresses", value.joinToString("\n")) }

    /** Who this television is: read by Api only */
    var refresh: String
        get() = store.getString("refresh", "").orEmpty()
        set(value) = store.edit { putString("refresh", value) }

    /** « clair », « sombre », else by the hour */
    var look: String
        get() = store.getString("look", "").orEmpty()
        set(value) = store.edit { putString("look", value) }
}
