package app.nexus.tv.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import app.nexus.tv.App
import app.nexus.tv.Key
import app.nexus.tv.Screen
import app.nexus.tv.net.Card
import app.nexus.tv.net.Conversion
import app.nexus.tv.net.PlayAsk
import app.nexus.tv.net.Playing
import app.nexus.tv.net.Previews
import app.nexus.tv.net.ProgressAsk
import app.nexus.tv.net.cuesOf
import app.nexus.tv.nowSeconds
import app.nexus.tv.parts.Button
import app.nexus.tv.parts.Buttons
import app.nexus.tv.parts.Episodes
import app.nexus.tv.parts.Notice
import app.nexus.tv.parts.Panel
import app.nexus.tv.parts.PlayBar
import app.nexus.tv.parts.Subtitles
import app.nexus.tv.player.Told
import app.nexus.tv.ui.Backdrop
import app.nexus.tv.ui.Free
import app.nexus.tv.ui.Ink
import app.nexus.tv.ui.Lucide
import app.nexus.tv.ui.Words
import app.nexus.tv.ui.at
import app.nexus.tv.ui.fade
import app.nexus.tv.ui.going
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlin.math.abs

/** « Langue et sous-titres »: what the panel holds */
internal fun panelName(titles: List<String>): String = when {
    titles.size > 1 && titles.last() == "Sous-titres" -> "${titles[titles.size - 2]} et sous-titres"
    else -> titles.joinToString(" et ")
}

/** A held key goes faster and faster: `n` = the steps already made */
internal fun faster(n: Int) = when { n > 45 -> 8; n > 24 -> 4; n > 10 -> 2; else -> 1 }

/** A film, an episode, a video. Nexus says how this television plays it (../API.md); this follows it to the end. */
class PlayerScreen(app: App, private val id: String, private var episode: String?, card: Card?, private val restart: Boolean = false) : Screen(app) {
    override val menu get() = false
    override val overVideo get() = true
    override fun clock(ink: Ink) = null

    private val video = app.host.video(::told)
    private var play by mutableStateOf<Playing?>(null)
    /** It played, at least a moment */
    private var started by mutableStateOf(false)
    /** A video was given to the television, and did not fail */
    private var playing = false
    private var paused = false
    /** The moment of the film; the one being chosen; the one asked of the video, not there yet */
    private var at = 0.0
    private var jump: Double? = null
    private var landing: Double? = null
    private var total = 0.0
    private var saved = 0.0
    /** The ways this file did not play here */
    private var failed = emptyList<String>()
    private var stumbles = 0
    private var fell = 0L
    /** Of the conversion running on the server */
    private var converting: String? = null

    /** The controls are shown; on the buttons, or on the line of the time */
    private var awake by mutableStateOf(false)
    private var onButtons by mutableStateOf(false)
    private var title by mutableStateOf(card?.title.orEmpty())
    private var back by mutableStateOf(card?.back)
    private val bar = PlayBar()
    private val subtitles = Subtitles()
    private val buttons = Buttons(18, ::press)
    private val panel = Panel(::wake) { choose(it.id, it.on == true) }
    private val episodes = Episodes(
        scope, { api.get("/api/tv/title/$id/episodes?$it") },
        trouble = {
            closeEpisodes()
            app.say(it)
        }, closed = ::wake,
        chosen = {
            closeEpisodes()
            if (it != episode) toEpisode(it)
        },
    )
    private val notice = Notice(960) { again() }

    private var asked: Job? = null
    private var preparing: Job? = null
    private var words: Job? = null
    private var pictures: Job? = null
    private var watch: Job? = null
    private var landed: Job? = null
    private var stalled: Job? = null
    private var hiding: Job? = null

    override val spoken get() = when {
        notice.shown -> notice.spoken
        panel.open -> panel.spoken
        episodes.open -> episodes.spoken
        awake && onButtons -> buttons.spoken
        else -> bar.spoken
    }

    override fun enter(first: Boolean) {
        if (!first) return
        wake()
        begin(PlayAsk(id, episode, restart = restart))
    }

    override fun leave(last: Boolean) {
        save()
        stopVideo()
        video.release()
        app.watched()
    }

    override fun hidden() {
        asked?.cancel()
        if (play == null) return
        save()
        stopVideo()
        play = null
    }

    override fun shown() {
        if (notice.shown || play != null) return
        paused = false
        bar.paused = false
        bar.waiting = true
        wake()
        begin(if (at > 0) PlayAsk(id, episode, position = at) else PlayAsk(id, episode, restart = restart))
    }

    // ── Asking Nexus ────────────────────────────────────

    private fun begin(ask: PlayAsk) {
        asked?.cancel()
        asked = scope.launch {
            val answer = api.post<Playing, PlayAsk>("/api/tv/play", ask.copy(failed = failed), 60)
            val said = answer.data ?: return@launch trouble(answer.error)
            val was = play
            if (said.same && was != null) {
                // Only the words or the sound changed: the video goes on
                play = said.copy(url = was.url, mode = was.mode, format = was.format, offset = was.offset, conversion = was.conversion, status = was.status)
                video.sound(said.audio)
            } else {
                save()
                stopVideo()
                play = said
                converting = said.status
                at = said.position
                total = said.duration ?: 0.0
                bar.at = at
                bar.total = total
                bar.waiting = true
                bar.note = ""
                if (said.status != null) prepare(said) else start(said)
            }
            episode = said.save.episodeId
            dress(said)
            if (was?.cues != said.cues) subtitles(said)
        }
    }

    /** What is written, what can be chosen */
    private fun dress(said: Playing) {
        said.art.back?.let { back = it }
        title = said.title
        buttons.show(buildList {
            if (said.panel.isNotEmpty()) add(Button("panel", panelName(said.panel.map { it.title }), Lucide.Captions, pad = 30))
            if (said.save.episodeId != null) add(Button("episodes", "Épisodes", Lucide.Episodes, pad = 30))
            if (said.next != null) add(Button("next", "Épisode suivant", Lucide.Next, pad = 30))
        })
        if (buttons.items.isEmpty()) onButtons = false
        bar.pictures = said.previews?.takeIf { it.ready }
        pictures?.cancel()
        if (bar.pictures == null) pictures = scope.launch {
            delay(20_000)
            while (true) {
                val answer = api.get<Previews>(said.previewsUrl)
                if (answer.data?.ready == true) return@launch run { bar.pictures = answer.data }
                if (answer.data == null) return@launch
                delay(30_000)
            }
        }
    }

    private fun subtitles(said: Playing) {
        words?.cancel()
        subtitles.show(emptyList(), 0.0)
        val cues = said.cues ?: return
        words = scope.launch {
            val list = api.get<JsonArray>(cues, 120).data ?: return@launch app.say("Ces sous-titres ne peuvent pas être lus.")
            subtitles.show(cuesOf(list), at)
        }
    }

    // ── The video ───────────────────────────────────────

    /** A file being converted: its first part has to be there */
    private fun prepare(said: Playing) {
        preparing = scope.launch {
            while (true) {
                val answer = api.get<Conversion>(said.status.orEmpty())
                val state = answer.data
                when {
                    state != null && state.ready -> {
                        bar.note = ""
                        return@launch start(said)
                    }
                    state != null && state.failed == null -> bar.note = "Préparation de la vidéo…${state.percent?.let { " $it %" }.orEmpty()}"
                    state != null || answer.status == 404 -> return@launch broken("")
                    else -> return@launch trouble(answer.error)
                }
                delay(1000)
            }
        }
    }

    private fun start(said: Playing) {
        started = false
        playing = true
        paused = false
        bar.paused = false
        landing = said.position
        video.sound(said.audio)
        // (a conversion still running looks like a live channel, begun by its end if nothing says otherwise)
        video.play(api.whole(said.url), said.format, (said.position - said.offset).coerceAtLeast(0.0))
        watch?.cancel()
        watch = scope.launch {
            while (true) {
                delay(100)
                move()
            }
        }
    }

    private fun stopVideo() {
        for (job in listOf(landed, preparing, pictures, watch, stalled)) job?.cancel()
        playing = false
        started = false
        jump = null
        landing = null
        bar.jumping = false
        video.stop()
        converting?.let { api.tell("DELETE", it.replace("/status?", "?"), null) }
        converting = null
    }

    private fun told(what: Told, why: String) {
        if (!playing) return
        stalled?.cancel()
        when (what) {
            Told.Playing -> {
                landing = null
                if (!started) saved = at
                if (!started || bar.waiting) {
                    started = true
                    bar.waiting = false
                    wake()
                }
            }
            Told.Waiting -> if (started) stalled = scope.launch {
                delay(1000)
                bar.waiting = true
                wake()
            }
            Told.Paused -> toggle(true)
            // Cut before its end (a conversion that broke, the network): from there again
            Told.Over -> if (total > 0 && total - at > 90) broken("over at $at of $total") else over()
            Told.Broken -> broken(why)
        }
    }

    /** It does not play: another way if no picture came, the same again from the moment it stopped */
    private fun broken(why: String) {
        val said = play ?: return
        playing = false
        watch?.cancel()
        video.stop()
        if (!started) {
            failed = failed + said.mode
            if (failed.size > 4) return trouble("Cette vidéo ne démarre pas sur cette télévision.")
        } else {
            stumbles = if (nowSeconds() - fell < 60) stumbles + 1 else 1
            fell = nowSeconds()
            if (stumbles > 3) return trouble("La vidéo s’arrête sans cesse. Vérifie la connexion de la télévision.")
        }
        bar.waiting = true
        begin(PlayAsk(id, episode, position = at, version = said.version, why = why.ifEmpty { null }))
    }

    /** Ten times a second: what is said, the line of the time */
    private fun move() {
        val said = play ?: return
        if (!started) return
        if (said.duration == null && video.duration > 0) {
            total = said.offset + video.duration
            bar.total = total
        }
        val now = said.offset + video.position
        // (still where it was before the jump)
        landing?.let { if (abs(now - it) > 12) return }
        landing = null
        at = now
        subtitles.at(at)
        // (the second written, not each part of it)
        if (jump == null && awake && at.toInt() != bar.at.toInt()) bar.at = at
        if (abs(at - saved) >= 10) save()
    }

    private fun save() {
        val said = play ?: return
        if (!started) return
        saved = at
        api.tell("/api/tv/progress", ProgressAsk(said.save.id, said.save.episodeId, at.toInt(), total.toInt()))
    }

    // ── The end, another episode ────────────────────────

    private fun over() {
        if (total > 0) at = total
        save()
        val next = play?.next
        if (next != null) toEpisode(next.episodeId) else app.close()
    }

    private fun toEpisode(id: String) {
        save()
        episode = id
        failed = emptyList()
        stumbles = 0
        paused = false
        bar.paused = false
        stopVideo()
        play = null
        at = 0.0
        words?.cancel()
        subtitles.show(emptyList(), 0.0)
        bar.waiting = true
        onButtons = false
        wake()
        begin(PlayAsk(this.id, id))
    }

    private fun closeEpisodes() {
        episodes.close()
        wake()
    }

    private fun choose(id: String, on: Boolean) {
        panel.close()
        wake()
        val said = play
        if (on || said == null) return
        if (id.startsWith("v:")) failed = emptyList() // another file
        begin(PlayAsk(this.id, episode, position = at, choose = id, version = said.version, key = said.key))
    }

    private fun trouble(message: String) {
        stopVideo()
        panel.close()
        episodes.close()
        hide()
        notice.show("Lecture impossible", message, "Réessayer")
    }

    private fun again() {
        notice.hide()
        failed = emptyList()
        stumbles = 0
        play = null
        shown()
    }

    // ── The controls ────────────────────────────────────

    private fun wake() {
        if (!awake) {
            awake = true
            if (jump == null) bar.at = at
        }
        hiding?.cancel()
        hiding = scope.launch {
            delay(if (jump == null) 4000 else 10_000) // (the time to look at the pictures)
            if (started && !paused && !bar.waiting && !panel.open && !episodes.open) hide()
        }
    }

    private fun hide() {
        hiding?.cancel()
        awake = false
        onButtons = false
        forget()
    }

    private fun press(button: String) {
        when (button) {
            "panel" -> openPanel()
            "episodes" -> {
                episodes.show(episode.orEmpty())
                awake = false
            }
            "next" -> play?.next?.let { toEpisode(it.episodeId) }
        }
    }

    private fun openPanel() {
        val said = play ?: return
        if (said.panel.isEmpty()) return
        forget()
        panel.show(said.panel, said.hint)
    }

    private fun toggle(to: Boolean) {
        if (!started) return
        if (to != paused) {
            paused = to
            bar.paused = to
            video.paused = to
            if (to) save()
        }
        wake()
    }

    // ── Jumps ───────────────────────────────────────────

    /** A moment is chosen, and nothing more: « OK » goes there. Left (Back, the buttons, ten seconds without a key), it is forgotten */
    private fun hop(seconds: Int) {
        if (!started || total <= 0) return
        val to = ((jump ?: at) + seconds).coerceIn(0.0, maxOf(0.0, total - 2))
        jump = to
        bar.at = to
        bar.jumping = true
        onButtons = false
        wake()
    }

    private fun forget() {
        if (jump == null) return
        jump = null
        bar.jumping = false
        bar.at = at
    }

    /** To the moment chosen; false: none was */
    private fun land(): Boolean {
        val target = jump ?: return false
        val said = play ?: return false
        at = target
        forget()
        val spot = target - said.offset
        if (said.conversion != null && (spot < 0 || (video.duration > 0 && spot > video.duration))) {
            // Outside of what is converted so far: converted again from there
            begin(PlayAsk(id, episode, position = target, version = said.version))
        } else {
            landing = target
            video.seek(spot)
            landed?.cancel()
            landed = scope.launch {
                delay(6000)
                landing = null
            }
        }
        return true
    }

    override fun press(key: Key, held: Int): Boolean {
        if (notice.shown) return notice.press(key)
        if (panel.open) return true.also { panel.press(key) }
        if (episodes.open) return true.also { episodes.press(key) }
        if (awake && onButtons && buttons.press(key)) return true.also { if (!panel.open && !episodes.open) wake() }
        when (key) {
            Key.Left, Key.Right -> if (awake && onButtons) wake() else hop((if (key == Key.Left) -10 else 10) * faster(held))
            Key.Rewind -> hop(-30 * faster(held))
            Key.Forward -> hop(30 * faster(held))
            // To the moment chosen, and on from there; else a pause, or its end
            Key.Ok, Key.Toggle -> toggle(!land() && !paused)
            Key.Play -> {
                land()
                toggle(false)
            }
            Key.Pause -> toggle(true)
            Key.Stop -> app.close()
            Key.Next -> play?.next?.let { toEpisode(it.episodeId) } ?: wake()
            Key.Previous -> hop(-total.toInt())
            Key.Panel, Key.Menu -> openPanel()
            Key.Down -> {
                if (awake && buttons.items.isNotEmpty()) {
                    onButtons = true
                    forget()
                }
                wake()
            }
            Key.Up -> if (awake && !onButtons && started && !paused) {
                hide()
            } else {
                onButtons = false
                wake()
            }
            else -> return false
        }
        return true
    }

    override fun back(): Boolean {
        when {
            notice.shown -> return false
            panel.open -> panel.leave()
            episodes.open -> episodes.leave()
            jump != null -> {
                forget()
                wake()
            }
            awake && started -> hide()
            else -> return false
        }
        return true
    }

    // ── What is seen ────────────────────────────────────

    @Composable
    override fun Draw(here: Boolean) {
        video.Draw()
        if (!video.seen) {
            Spacer(Modifier.at(0, 0, 1920, 1080).background(Color.Black))
            Backdrop(back, 1920, 1080, Modifier.graphicsLayer { alpha = if (notice.shown) .25f else .6f })
        }
        val shown = awake && !episodes.open && !panel.open && !notice.shown
        val there = going(shown, if (shown) 200 else 300)
        Free(Modifier.at(0, 0, 1920, 1080).graphicsLayer { alpha = there.value }) {
            Spacer(Modifier.at(0, 0, 1920, 1080).fade(Color.Black, 0f to .88f, .22f to .66f, .46f to .2f, .6f to 0f, up = true))
            Words(play?.over.orEmpty(), 28, 36, FontWeight.Medium, Color.White.copy(alpha = .88f), Modifier.at(96, 748), w = 1500)
            Words(title, 46, 56, FontWeight.Bold, Color.White, Modifier.at(95, 788), w = 1500, spacing = -.02)
            bar.Draw(!onButtons)
            buttons.Draw(onButtons, Modifier.at(96, 954))
        }
        episodes.Draw()
        notice.Draw(true)
        panel.Draw()
        // (the picture of the moment stands there while jumping)
        if (started && !bar.jumping && !episodes.open) subtitles.Draw(shown, panel.open)
    }
}
