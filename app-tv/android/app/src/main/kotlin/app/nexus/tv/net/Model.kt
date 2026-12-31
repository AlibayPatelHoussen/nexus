package app.nexus.tv.net

import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.float
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

/* What Nexus says (app-tv/API.md): texts ready to be written, pictures ready to be shown. */

@Serializable
data class Card(
    val id: String = "",
    /** What a press opens: `title`, `play`, `channel`, `list` */
    val act: String = "title",
    val type: String = "",
    val title: String = "",
    val sub: String? = null,
    val facts: String? = null,
    val rating: String? = null,
    val overview: String? = null,
    val full: String? = null,
    val poster: String? = null, val wide: String? = null, val back: String? = null, val logo: String? = null, val still: String? = null,
    val progress: Float? = null,
    val episodeId: String? = null,
    val favorite: Boolean = false,
    /** Of a channel: `online`, `offline`, `unknown` */
    val status: String? = null,
    /** Of an episode */
    val line: String? = null, val watched: Boolean = false,
    /** « Tout voir » */
    val more: String? = null,
)

@Serializable
data class Shelf(val id: String = "", val title: String = "", val style: String = "poster", val items: List<Card> = emptyList(), val flag: String? = null, val more: String? = null) {
    /** With « Tout voir » at its end, when there is more */
    @Transient
    val cards: List<Card> = if (more == null) items else items + Card(id = "more", act = "list", title = "Tout voir", more = more)
}

@Serializable
data class Empty(val title: String = "", val message: String = "")

@Serializable
data class Filter(val id: String = "", val label: String = "", val options: List<Option> = emptyList())

/** A line of a panel. `on`: null when nothing is chosen there (« Pays ») */
@Serializable
data class Option(val id: String = "", val label: String = "", val note: String? = null, val on: Boolean? = null, val flag: String? = null, val more: String? = null)

@Serializable
data class Section(val title: String = "", val items: List<Option> = emptyList(), /** Something to read, instead of lines */ val text: String? = null)

@Serializable
data class PageOf(val title: String = "", val hero: List<Card> = emptyList(), val shelves: List<Shelf> = emptyList(), val filters: List<Filter> = emptyList(), val empty: Empty? = null)

@Serializable
data class ListOf(val title: String = "", val sub: String? = null, val style: String = "poster", val items: List<Card> = emptyList(), val total: Int = 0, val next: Int? = null)

@Serializable
data class Found(val shelves: List<Shelf> = emptyList(), val empty: String? = null)

@Serializable
data class Tab(val id: String = "", val label: String = "")

@Serializable
data class PlayWord(val label: String = "Lecture", val sub: String? = null, val episodeId: String? = null)

@Serializable
data class Versions(val label: String = "", val title: String = "", val options: List<Option> = emptyList(), val hint: String? = null)

@Serializable
data class TitleOf(
    val card: Card = Card(), val favorite: Boolean = false, val play: PlayWord? = null, val restart: Boolean = false, val versions: Versions? = null,
    val tabs: List<Tab> = emptyList(), val tab: String? = null, val episodes: List<Card> = emptyList(), val focus: String? = null, val shelves: List<Shelf> = emptyList(),
)

@Serializable
data class Season(val tabs: List<Tab> = emptyList(), val tab: String? = null, val episodes: List<Card> = emptyList())

fun episodesShelf(episodes: List<Card>) = Shelf(id = "episodes", style = "episode", items = episodes)

// ── Signing in, the app itself ──────────────────────────

@Serializable
data class NewCode(val code: String = "", val deviceCode: String = "", val expiresIn: Int = 600, val interval: Int = 3, val page: String? = null, /** PNG, in base64 */ val qr: String? = null)

@Serializable
data class Poll(val status: String = "", val accessToken: String? = null, val refreshToken: String? = null)

@Serializable
data class User(val name: String = "", val initial: String = "")

@Serializable
data class MenuItem(val id: String = "", val label: String = "")

@Serializable
data class Started(val user: User = User(), val menu: List<MenuItem> = emptyList(), val home: String = "accueil", val search: String = "", val addresses: List<String> = emptyList(), val update: Boolean = false)

/** What a television plays (the words of API.md) */
@Serializable
data class Caps(val containers: List<String>, val video: List<String>, val audio: List<String>, val height: Int, val tsHevc: Boolean)

@Serializable
data class StartAsk(val app: String, val build: String?, val caps: Caps)

@Serializable
data class CodeAsk(val platform: String, val name: String, val model: String, val app: String, val address: String)

@Serializable
data class PollAsk(val deviceCode: String)

@Serializable
data class SessionAsk(val refreshToken: String)

@Serializable
data class FavoriteAsk(val id: String, val on: Boolean, val channel: Boolean)

@Serializable
data class ChooseAsk(val choose: String)

// ── The player ──────────────────────────────────────────

@Serializable
data class PlayAsk(
    val id: String, val episodeId: String? = null, val restart: Boolean? = null, val position: Double? = null, val choose: String? = null, val version: String? = null,
    val key: String? = null, val failed: List<String> = emptyList(), val why: String? = null,
)

/** The sound to turn on in a file: the one of number `index` among its `count`, else the first in one of `langs` */
@Serializable
data class Sound(val index: Int = 0, val langs: List<String> = emptyList(), val count: Int = 0)

@Serializable
data class Previews(val ready: Boolean = false, val interval: Double = 10.0, val count: Int = 0, val width: Int = 0, val height: Int = 0, val url: String = "")

@Serializable
data class NextOne(val episodeId: String = "", val label: String = "")

@Serializable
data class Save(val id: String = "", val episodeId: String? = null)

@Serializable
data class Art(val back: String? = null, val logo: String? = null)

@Serializable
data class Playing(
    val key: String = "", val same: Boolean = false, val mode: String = "direct", val url: String? = null, val format: String = "", val position: Double = 0.0, val offset: Double = 0.0,
    val duration: Double? = null, val conversion: String? = null, val status: String? = null, val over: String = "", val title: String = "", val audio: Sound? = null, val version: String? = null,
    val panel: List<Section> = emptyList(), val hint: String? = null, val cues: String? = null, val previews: Previews? = null, val previewsUrl: String = "", val next: NextOne? = null,
    val save: Save = Save(), val art: Art = Art(),
)

@Serializable
data class Conversion(val ready: Boolean = false, val done: Boolean = false, val failed: String? = null, val percent: Int? = null)

@Serializable
data class ProgressAsk(val id: String, val episodeId: String?, val position: Int, val duration: Int)

/** From, to (seconds of the film), what is said */
class Cue(val from: Double, val to: Double, val text: String)

fun cuesOf(list: JsonArray): List<Cue> = list.mapNotNull {
    val (from, to, text) = it.jsonArray.takeIf { one -> one.size >= 3 } ?: return@mapNotNull null
    Cue(from.jsonPrimitive.float.toDouble(), to.jsonPrimitive.floatOrNull?.toDouble() ?: return@mapNotNull null, (text as? JsonPrimitive)?.content ?: "")
}

@Serializable
data class LiveAsk(val id: String, val tried: List<String> = emptyList(), val from: String? = null, val why: String? = null)

/** Seconds since 1970 */
@Serializable
data class Programme(val title: String = "", val start: Long = 0, val end: Long = 0)

@Serializable
data class Neighbours(val title: String = "", val items: List<Card> = emptyList())

@Serializable
data class Live(
    val id: String = "", val title: String = "", val logo: String? = null, val favorite: Boolean = false, val sub: String? = null, val tried: List<String> = emptyList(),
    val converted: Boolean = false, val url: String = "", val now: Programme? = null, val next: Programme? = null, val row: Neighbours? = null,
)
