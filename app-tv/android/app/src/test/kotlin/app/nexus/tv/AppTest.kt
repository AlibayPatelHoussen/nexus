package app.nexus.tv

import android.os.Looper
import android.provider.Settings.Global
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import app.nexus.tv.net.Card
import app.nexus.tv.net.Kept
import app.nexus.tv.player.Told
import app.nexus.tv.screens.Browse
import app.nexus.tv.screens.Connect
import app.nexus.tv.screens.Grid
import app.nexus.tv.screens.Home
import app.nexus.tv.screens.Iptv
import app.nexus.tv.screens.LiveScreen
import app.nexus.tv.screens.PlayerScreen
import app.nexus.tv.screens.Search
import app.nexus.tv.screens.Settings
import app.nexus.tv.screens.TitleScreen
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The whole app, drawn, with a remote control: everything is read the way the television says it aloud (`spoken`) */
@RunWith(RobolectricTestRunner::class)
class AppTest {
    private val nexus = Fake()
    private val videos = mutableListOf<FakeVideo>()
    private val video get() = videos.last()
    private var quits = 0
    private var update = false
    /** How many times the person was sent to the system's page */
    private var allows = 0
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java)
    private val kept = Kept(activity.get())
    private val app by lazy {
        App(activity.get(), OkHttpClient(), object : Host {
            override fun quit() { quits++ }
            override fun allowUpdates() = true.also { allows++ }
            override val listen: ((String) -> Unit) -> Unit = { it("Frieren") }
            override fun video(told: (Told, String) -> Unit) = FakeVideo(told).also { videos += it }
        })
    }

    init {
        // (nothing moves: with a clock that is not the real one, what breathes while it waits holds it for minutes)
        Global.putFloat(activity.get().contentResolver, Global.ANIMATOR_DURATION_SCALE, 0f)
        fun card(id: String, title: String, more: String = "") = """{"id":"$id","act":"title","title":"$title"$more}"""
        fun channel(id: String, title: String) = """{"id":"$id","act":"channel","type":"channel","title":"$title","sub":"France","status":"online","favorite":false}"""
        val menu = listOf("recherche", "accueil", "films", "iptv", "reglages").joinToString { """{"id":"$it","label":"${it.replaceFirstChar(Char::uppercase)}"}""" }
        nexus.says["POST /api/auth/refresh"] = { """{"accessToken":"a"}""" }
        nexus.says["POST /api/tv/start"] = { """{"user":{"name":"Alice","initial":"A"},"menu":[$menu],"home":"accueil","search":"Film, série, anime…","addresses":["${nexus.address}"],"update":$update}""" }
        nexus.says["GET /api/tv/page/accueil"] = {
            """{"title":"Accueil","hero":[${card("f1", "Dune", ""","favorite":false,"facts":"2024 · 2 h 46"""")},${card("f2", "Arrival")}],
            "shelves":[{"id":"suite","title":"Reprendre","style":"wide","items":[{"id":"s1","act":"play","title":"Frieren","sub":"S1, É4","episodeId":"e4","progress":0.4}]},
            {"id":"films","title":"Films","style":"poster","items":[${card("f1", "Dune")},${card("f2", "Arrival")}],"more":"of=films"}]}"""
        }
        nexus.says["GET /api/tv/page/films"] = { """{"title":"Films","shelves":[{"id":"a","title":"Ajoutés récemment","style":"poster","items":[${card("f1", "Dune")}]}]}""" }
        nexus.says["GET /api/tv/page/iptv"] = {
            """{"title":"IPTV","filters":[{"id":"country","label":"Pays","options":[{"label":"France","note":"120","more":"of=iptv&country=FR"}]}],
            "shelves":[{"id":"fr","title":"France","style":"channel","items":[${channel("c1", "TF1")},${channel("c2", "Arte")},${channel("c3", "M6")}]}]}"""
        }
        nexus.says["GET /api/tv/list?of=films&page=1"] = { """{"title":"Films","style":"poster","items":[${(1..24).joinToString { card("l$it", "Film $it") }}],"total":26,"next":2}""" }
        nexus.says["GET /api/tv/list?of=films&page=2"] = { """{"title":"Films","style":"poster","items":[${(25..26).joinToString { card("l$it", "Film $it") }}],"total":26,"next":null}""" }
        nexus.says["GET /api/tv/search"] = { """{"shelves":[{"id":"s","title":"Séries","style":"poster","items":[${card("s1", "Frieren")}]}],"empty":null}""" }
        nexus.says["GET /api/tv/title/s1"] = {
            """{"card":${card("s1", "Frieren", ""","overview":"Une elfe.","full":"Une elfe et ses amis."""")},"favorite":false,"play":{"label":"Reprendre · S1, É4","episodeId":"e4"},"restart":true,
            "versions":{"label":"VF","title":"Langue","options":[{"id":"vf","label":"VF","on":true},{"id":"vostfr","label":"VOSTFR","on":false}]},
            "tabs":[{"id":"1","label":"Saison 1"},{"id":"2","label":"Saison 2"}],"tab":"1",
            "episodes":[${(1..6).joinToString { """{"id":"e$it","line":"Épisode $it","title":"Titre $it"}""" }}],"focus":"e4","shelves":[]}"""
        }
        nexus.says["GET /api/tv/title/s1/episodes"] = { """{"tabs":[],"tab":"2","episodes":[{"id":"e21","line":"Épisode 1","title":"Suite"}]}""" }
        nexus.says["POST /api/tv/title/s1/choose"] = { "{}" }
        nexus.says["POST /api/tv/favorite"] = { "{}" }
        nexus.says["POST /api/tv/progress"] = { "{}" }
        nexus.says["POST /api/tv/play"] = { playing() }
        nexus.says["POST /api/tv/live"] = { """{"id":"${it["id"]}","title":"${it["id"]}","tried":["${it["id"]}-${it.body.toString().split("c1-").size}"],"url":"/api/iptv/play/${it["id"]}","favorite":false,
            "row":{"title":"France","items":[${channel("c1", "TF1")},${channel("c2", "Arte")},${channel("c3", "M6")}]}}""" }
    }

    private fun playing(episode: String = "e4", more: String = "") = """{"key":"k","same":false,"mode":"direct","url":"/api/files/stream?path=$episode","format":"mp4","position":100,"offset":0,"duration":1500,
        "over":"Frieren · S1, É4","title":"L’étape","version":"vf","panel":[{"title":"Langue","items":[{"id":"l:vf","label":"VF","on":true},{"id":"l:vo","label":"VOSTFR","on":false}]},{"title":"Sous-titres","items":[]}],
        "previewsUrl":"/api/files/trickplay","next":{"episodeId":"e5","label":"É5"},"save":{"id":"s1","episodeId":"$episode"},"art":{}$more}"""

    @After
    fun end() {
        app.gone()
        nexus.end()
    }

    private fun signedIn() {
        kept.address = nexus.address
        kept.refresh = "r"
        activity.setup()
        activity.get().setContent { app.Draw() }
        app.open()
    }

    /** Signed in, at home */
    private fun opened() {
        signedIn()
        until("the home page") { app.screen is Home && "Dune" in said }
    }

    private val said get() = app.screen?.spoken.orEmpty()
    private fun press(vararg keys: Key) = keys.forEach {
        app.press(it)
        pass(20)
    }

    private fun hears(what: String) = until("« $what » (said: « $said »)") { what in said }

    @Test
    fun `a new television is connected with a phone`() {
        kept.address = nexus.address
        nexus.says["POST /api/auth/tv/code"] = { """{"code":"47K29P","deviceCode":"d","expiresIn":600,"interval":3,"page":"https://nexus.exemple.fr/tv","qr":""}""" }
        var yes = false
        nexus.says["POST /api/auth/tv/poll"] = { if (yes) """{"status":"ok","accessToken":"a","refreshToken":"r"}""" else """{"status":"waiting"}""" }
        activity.setup()
        activity.get().setContent { app.Draw() }
        app.open()
        hears("4 7 K 2 9 P")
        assertTrue(app.screen is Connect)
        assertEquals("android", nexus.asked("POST /api/auth/tv/code").single()["platform"])
        // Behind another app it asks nothing; back, a code again
        fun polls() = nexus.asked("POST /api/auth/tv/poll").size
        until("a first question") { polls() > 0 }
        app.hidden()
        Thread.sleep(100)
        val before = polls()
        pass(20_000)
        Thread.sleep(100)
        assertEquals(before, polls())
        app.shown()
        until("another code") { nexus.asked("POST /api/auth/tv/code").size == 2 }
        yes = true
        until("the home page") { app.screen is Home }
        assertEquals("r", kept.refresh)
        assertEquals("Alice", app.user.name)
        // What this television plays was said to Nexus
        assertTrue("h264" in nexus.asked("POST /api/tv/start").single().body.toString())
    }

    @Test
    fun `a code is replaced at once at the end of its time, later and later when Nexus does not know it`() {
        kept.address = nexus.address
        nexus.says["POST /api/auth/tv/code"] = { """{"code":"47K29P","deviceCode":"d","expiresIn":40,"interval":3}""" }
        var known = true
        nexus.says["POST /api/auth/tv/poll"] = { if (known) """{"status":"waiting"}""" else """{"status":"expired","why":"unknown"}""" }
        fun codes() = nexus.asked("POST /api/auth/tv/code").size
        fun seconds(n: Int) = repeat(n) {
            pass(1000)
            Thread.sleep(3) // (the answers come from another thread)
        }
        activity.setup()
        activity.get().setContent { app.Draw() }
        app.open()
        hears("4 7 K 2 9 P")
        seconds(35)
        assertEquals(1, codes())
        known = false
        until("another code") { codes() == 2 }
        assertFalse("ne sert plus" in said)
        hears("Ce code ne sert plus")
        // Five minutes: a hundred codes if each was replaced at once
        seconds(300)
        assertTrue("${codes()} codes", codes() in 5..10)
    }

    @Test
    fun `the menu opens at the left, leads to a page, and Back leaves the app from it`() {
        opened()
        press(Key.Left)
        assertTrue(app.rail.open)
        press(Key.Down)
        assertEquals("Films", app.rail.spoken)
        press(Key.Ok)
        hears("Ajoutés récemment, Dune")
        assertTrue(app.screen is Browse)
        app.back()
        assertTrue(app.rail.open)
        app.back()
        assertEquals(1, quits)
    }

    @Test
    fun `at home, the titles in front then the shelves`() {
        opened()
        hears("Dune, Lecture")
        press(Key.Right, Key.Ok)
        hears("Retirer de Ma liste")
        until("the choice kept") { nexus.asked("POST /api/tv/favorite").singleOrNull()?.get("on") == "true" }
        press(Key.Right, Key.Right)
        hears("Arrival")
        press(Key.Down)
        hears("Reprendre, Frieren, S1, É4")
        press(Key.Down, Key.Right, Key.Right)
        hears("Films, Tout voir")
        press(Key.Ok)
        until("the list") { app.screen is Grid && "Film 1" in said }
        repeat(4) { press(Key.Down) }
        until("its second page") {
            app.press(Key.Down)
            "Film 25" in said
        }
        app.back()
        assertTrue(app.screen is Home)
        press(Key.Up, Key.Up)
        hears("Arrival")
    }

    @Test
    fun `a series - its episodes, its seasons, its languages`() {
        opened()
        app.open(Card(id = "s1", title = "Frieren"), null)
        hears("Frieren, Reprendre · S1, É4")
        press(Key.Down)
        hears("Saison 1")
        press(Key.Down)
        hears("Titre 4") // (the one to look at first)
        press(Key.Up, Key.Right)
        until("the other season") { nexus.asked("GET /api/tv/title/s1/episodes?tab=2").isNotEmpty() }
        press(Key.Down)
        hears("Suite")
        press(Key.Up, Key.Up, Key.Right, Key.Right, Key.Right)
        hears("VF")
        press(Key.Ok)
        press(Key.Down, Key.Ok)
        until("the choice") { nexus.asked("POST /api/tv/title/s1/choose").singleOrNull()?.get("choose") == "vostfr" }
        press(Key.Right, Key.Ok)
        hears("Une elfe et ses amis.")
        app.back()
        press(Key.Play)
        until("the player") { app.screen is PlayerScreen }
    }

    @Test
    fun `a video - its moment is kept, jumps, another language, the next episode`() {
        opened()
        press(Key.Down, Key.Ok)
        until("the video") { videos.isNotEmpty() && video.url.isNotEmpty() }
        assertEquals("${nexus.address}/api/files/stream?path=e4", video.url)
        assertEquals(100.0, video.from!!, 0.0)
        video.plays()
        video.position = 111.0
        until("the moment kept") { nexus.asked("POST /api/tv/progress").any { it["position"] == "111" && it["episodeId"] == "e4" } }
        // A moment is chosen, however long one looks: only « OK » goes there
        press(Key.Right, Key.Right)
        hears("2:11, OK pour y aller")
        pass(9000)
        assertEquals(111.0, video.position, 0.0)
        press(Key.Ok)
        assertEquals(131.0, video.position, 0.5)
        assertFalse(video.paused)
        // Left by Back, for the buttons, or without a key for ten seconds: « OK » is a pause again
        press(Key.Left)
        app.back()
        assertEquals("", said)
        press(Key.Left, Key.Down)
        hears("Langue et sous-titres")
        press(Key.Up, Key.Left)
        hears("2:01, OK pour y aller")
        pass(10_100)
        press(Key.Ok)
        assertEquals(131.0, video.position, 0.5)
        assertTrue(video.paused)
        // Paused, the moment stays; chosen from a button too, « OK » goes there and the video goes on
        press(Key.Down, Key.Forward)
        pass(20_000)
        hears("2:41, OK pour y aller")
        press(Key.Ok)
        assertEquals(161.0, video.position, 0.5)
        assertFalse(video.paused)
        // The television stopped it, never an « OK »: one press and it goes on
        press(Key.Right)
        video.told(Told.Paused, "")
        app.back()
        assertEquals(161.0, video.position, 0.5)
        hears("En pause")
        press(Key.Ok)
        assertFalse(video.paused)
        // The panel: the same video goes on when only the words change
        press(Key.Down)
        hears("Langue et sous-titres")
        press(Key.Ok, Key.Down)
        hears("VOSTFR")
        nexus.says["POST /api/tv/play"] = { playing(more = ""","same":true""").replaceFirst(""""same":false,""", "") }
        press(Key.Ok)
        until("the choice") { nexus.asked("POST /api/tv/play").last()["choose"] == "l:vo" }
        assertTrue(video.url.endsWith("e4"))
        nexus.says["POST /api/tv/play"] = { playing("e5") }
        press(Key.Next)
        until("the next episode") { video.url.endsWith("e5") }
        // Over: the page below, read again
        video.plays()
        app.back()
        app.back()
        assertTrue(app.screen is Home && video.released)
    }

    @Test
    fun `a file that does not play is asked in another way, then converted`() {
        opened()
        press(Key.Down, Key.Ok)
        until("the video") { videos.isNotEmpty() && video.url.isNotEmpty() }
        nexus.says["POST /api/tv/play"] = { playing(more = ""","mode":"transcode","conversion":"c","status":"/api/files/transcode/c/status?token=t"""").replaceFirst(""""mode":"direct",""", "").replace(""""offset":0""", """"offset":96""") }
        var percent = 12
        nexus.says["GET /api/files/transcode/c/status"] = { """{"ready":${percent > 90},"done":false,"failed":null,"percent":$percent}""" }
        nexus.says["DELETE /api/files/transcode/c"] = { "{}" }
        video.told(Told.Broken, "no decoder")
        until("the conversion") { nexus.asked("GET /api/files/transcode/c/status?token=t").isNotEmpty() }
        val asked = nexus.asked("POST /api/tv/play").last()
        assertEquals("""["direct"]""", asked.body!!["failed"].toString())
        assertEquals("no decoder", asked["why"])
        assertEquals("", video.url)
        percent = 95
        until("the video converted") { video.url.isNotEmpty() }
        assertEquals(4.0, video.from!!, 0.0)
        video.plays()
        app.back()
        app.back()
        until("the conversion stopped") { nexus.asked("DELETE /api/files/transcode/c?token=t").isNotEmpty() }
    }

    @Test
    fun `nothing plays - said in words, and tried again`() {
        opened()
        press(Key.Down, Key.Ok)
        until("the video") { videos.isNotEmpty() && video.url.isNotEmpty() }
        nexus.says["POST /api/tv/play"] = { throw Fake.Refusal(422, "Ce fichier ne se lit pas ici.", "CANNOT_PLAY") }
        video.told(Told.Broken, "x")
        hears("Ce fichier ne se lit pas ici.")
        nexus.says["POST /api/tv/play"] = { playing() }
        press(Key.Ok)
        until("the video") { video.url.isNotEmpty() }
    }

    @Test
    fun `channels - from the page, the next one, another stream, the heart`() {
        opened()
        app.openPage("iptv")
        hears("France, TF1")
        assertTrue(app.screen is Iptv)
        press(Key.Up)
        hears("Pays")
        press(Key.Down, Key.Right, Key.Ok)
        until("the channel") { videos.isNotEmpty() && video.url.endsWith("c2") }
        assertTrue(app.screen is LiveScreen)
        assertNull(video.from)
        assertEquals("fr", nexus.asked("POST /api/tv/live").single()["from"])
        video.plays()
        // Any arrow shows the channels around, and nothing more: « OK » changes
        for (key in listOf(Key.Up, Key.Down, Key.Left, Key.Right)) {
            pass(5100)
            assertEquals("", said) // (the controls are gone)
            press(key)
            hears("Arte")
        }
        assertEquals(1, nexus.asked("POST /api/tv/live").size)
        press(Key.Left, Key.Ok)
        until("the channel beside") { video.url.endsWith("c1") }
        // Silent for 25 seconds: Nexus is asked for the stream after it
        pass(25_100)
        until("another stream") { nexus.asked("POST /api/tv/live").last().body!!["tried"].toString() == """["c1-1"]""" }
        until("its video") { video.url.endsWith("c1") }
        video.plays()
        // The keys made for it, at once
        press(Key.ChannelDown)
        until("the channel after") { video.url.endsWith("c2") }
        video.plays()
        press(Key.Up, Key.Ok)
        until("the heart") { nexus.asked("POST /api/tv/favorite").lastOrNull()?.get("channel") == "true" }
        press(Key.Right, Key.Ok)
        assertTrue(app.screen is Iptv && video.released)
    }

    @Test
    fun `a search - typed, or said`() {
        opened()
        app.openPage("recherche")
        assertTrue(app.screen is Search)
        assertEquals("Film, série, anime…", app.searched)
        press(Key.Ok)
        app.type('N')
        until("the question") { nexus.asked("GET /api/tv/search?q=an").isNotEmpty() }
        pass(50)
        repeat(7) { press(Key.Down) }
        press(Key.Right, Key.Right)
        hears("parler")
        press(Key.Ok)
        until("what was said") { nexus.asked("GET /api/tv/search?q=frieren").isNotEmpty() }
        until("its answer") {
            app.press(Key.Right)
            "Séries, Frieren" in said
        }
    }

    @Test
    fun `settings - the appearance, signing out`() {
        opened()
        app.openPage("reglages")
        assertTrue(app.screen is Settings)
        hears("Apparence, Auto, choisi")
        press(Key.Right, Key.Ok)
        hears("Clair, choisi")
        assertEquals("clair", kept.look)
        nexus.says["POST /api/auth/logout"] = { "{}" }
        nexus.says["POST /api/auth/tv/code"] = { """{"code":"AAAAAA","deviceCode":"d","interval":3}""" }
        press(Key.Down)
        hears("Se déconnecter")
        press(Key.Ok)
        until("signed out") { app.screen is Connect }
        assertEquals("", kept.refresh)
        assertEquals("r", nexus.asked("POST /api/auth/logout").single()["refreshToken"])
    }

    @Test
    fun `a new version - Nexus is let install it, then it goes on by itself`() {
        update = true
        nexus.says["GET /api/tv/app/android"] = { "\"the app\"" }
        opened()
        assertEquals("Nouvelle version de l’app : Réglages › Mettre à jour", app.word)
        app.openPage("reglages")
        press(Key.Down, Key.Down)
        hears("Mettre à jour")
        press(Key.Ok)
        assertEquals(1, allows)
        // Back without a yes: nothing is taken
        app.allowed()
        assertEquals("Sans cette autorisation, la mise à jour ne peut pas s’installer.", app.word)
        assertTrue(nexus.asked("GET /api/tv/app/android").isEmpty())
        press(Key.Ok)
        assertEquals(2, allows)
        shadowOf(activity.get().packageManager).setCanRequestPackageInstalls(true)
        app.allowed()
        hears("Installation…")
        // Given up, and the system did not say so
        pass(21_000)
        hears("Mettre à jour")
    }

    @Test
    fun `a new version goes on when Android has closed the app, as it does once it is let install`() {
        update = true
        nexus.says["GET /api/tv/app/android"] = { "\"the app\"" }
        shadowOf(activity.get().packageManager).setCanRequestPackageInstalls(true)
        signedIn()
        app.allowed()
        until("the settings") { app.screen is Settings }
        hears("Installation…")
        assertEquals(0, allows)
    }

    @Test
    fun `left before the video began - nothing plays behind another app`() {
        opened()
        val answer = CountDownLatch(1)
        nexus.says["POST /api/tv/play"] = {
            answer.await(5, TimeUnit.SECONDS)
            playing()
        }
        press(Key.Down, Key.Ok)
        until("the question") { nexus.asked("POST /api/tv/play").isNotEmpty() }
        app.hidden()
        answer.countDown()
        repeat(50) {
            Thread.sleep(4)
            pass(4)
        }
        assertEquals("", video.url)
        app.shown()
        until("the video") { video.url.endsWith("e4") }
    }

    @Test
    fun `behind another app, then back`() {
        opened()
        press(Key.Down, Key.Ok)
        until("the video") { videos.isNotEmpty() && video.url.isNotEmpty() }
        video.plays()
        video.position = 300.0
        pass(200)
        app.hidden()
        assertEquals("", video.url)
        until("the moment kept") { nexus.asked("POST /api/tv/progress").any { it["position"] == "300" } }
        pass(1000)
        app.shown()
        until("the video again") { nexus.asked("POST /api/tv/play").last()["position"] == "300.0" }
        // The television was off for the night: Nexus is asked again what is new
        shadowOf(Looper.getMainLooper()).idle()
        app.back()
        app.back()
        app.hidden()
        pass(3_700_000)
        app.shown()
        until("the app opened again") { nexus.asked("POST /api/tv/start").size == 2 }
    }
}
