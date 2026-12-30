"""scanmanga.py on a made-up site that asks for its session as Cloudflare does (cookie, User-Agent, client
hints, Referer): no network. Chrome is played by a stand-in, and by the real one where it is installed
(nodriver, Chrome, a DISPLAY). Run with python3 -m unittest discover downloaders"""
import http.server
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
import zlib
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nexus_cli
try:
    import scanmanga as sm
except ImportError:      # curl_cffi / bs4 missing on this machine
    sm = None

try:
    import nodriver
    CHROME = sm.chrome_path() if sm and os.environ.get("DISPLAY") else None
except Exception:
    CHROME = None

JPEG = b"\xff\xd8\xff\xe0page"
ID = "scanmanga:manga:11446~Beware-of-the-Dog"


CHROME_SAYS = {"ua": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
               "brands": [{"brand": "Chromium", "version": "159"}, {"brand": "Not/A)Brand", "version": "8"}], "platform": "Linux"}


def row(label, href, title=""):
    return (f"<li class='chapitre' ><div class='chapitre_nom'><a style='font-weight:bold;' href=\"{href}\">{label}</a>{title}</div>"
            f"<a href=\"{href}\" class='lecture_en_ligne typcn'>Lire en ligne</a></li>")


# As www.scan-manga.com writes it, its badly closed names included
TITLE_PAGE = """<h2 itemprop="name headline">Beware of the Dog!</h2>
<div><span' itemprop="name alternativeHeadline">Méchant chien , <span' itemprop="name alternativeHeadline">È Quǎn</span'></span'></div>
<div class="image_manga"><img itemprop="image" src="https://static.scan-manga.com/img/manga/Dog_1.jpg"></div>
<div class="contenu_texte_fiche_technique"><ul><li itemprop="genre">Manhua Shonen</li><li>2022</li><li>En cours</li></ul></div>
<p itemprop="description"> Un  chien. </p><div class='texte_volume_manga'><ul>""" + "".join([
    row("Chapitre Extra 1", "/lecture-en-ligne/Dog-Chapitre-Extra-1-FR_9.html"),
    row("Chapitre 4", "https://www.lezhinfr.com/viewer/x/4"),
    row("Chapitre 3", "/lecture-en-ligne/Dog-Chapitre-3-FR_5.html"),
    row("Chapitre 2.5", "/lecture-en-ligne/Dog-Chapitre-2-5-FR_4.html", " : Bonus"),
    row("Chapitre 2", "/lecture-en-ligne/Dog-Chapitre-2-FR_3.html"),
    row("Chapitre 2", "/lecture-en-ligne/Dog-Chapitre-2-FR_2.html"),
    row("Chapitre 1", "/lecture-en-ligne/Dog-Chapitre-1-FR_1.html")]) + "</ul></div>"
HOME = """<div class="listing shonenlisting" datetime="1797985118"><a class="nom_manga" href="https://www.scan-manga.com/11446/Beware-of-the-Dog.html">Dog</a> - <a class="lel_tchapt" href="https://www.scan-manga.com/lecture-en-ligne/Dog-Chapitre-3-FR_5.html">Chapitre 3</a></div>
<div class="listing shonenlisting"><a class="nom_manga" href="/10844/Novel.html">Dog (Novel)</a><a class="lel_tchapt" href="/lecture-en-ligne/N-FR_6.html">T.1 Ch. 1</a></div>"""
SEARCH = {"title": [
    {"nom_match": "Dog Days", "url": "/6764-80562/Dog-Days.html", "type": "Manhwa", "statut": 1, "image": "Days.jpg", "l_ch": 9, "v_l_ch": "Saison 1"},
    {"nom_match": "Dog", "url": "/11446/Beware-of-the-Dog.html", "type": "Manhua", "statut": 3, "image": "Dog_1.jpg", "l_ch": 3},
    {"nom_match": "Dog (Novel)", "url": "/7/Dog-Novel.html", "type": "Novel", "statut": 1},
    {"nom_match": "Dogma", "url": "/8/Dogma.html", "type": "Manga", "statut": 5},
    {"nom_match": "The Gods' Kitchen", "nom": "Kami no Daidokoro", "url": "/9/Kitchen.html", "type": "Manga", "statut": 1},
    {"nom_match": "Évité", "url": "https://evil.example/x", "type": "Manga", "statut": 1}]}
# Chapter 1: its pages in the page, held back by lazy loading. Chapter 2: made by the reader's script, as one scrolls
LAZY_READER = "<img src='/logo.png'>" + "".join(f'<img src="data:image/gif;base64,R0lGOD" data-original="/scans/1/{n}.jpg">' for n in (1, 2, 3))
SCRIPT_READER = """<select><option>Page 1</option><option>Page 2</option><option>Page 3</option><option>Page 4</option></select><div id="r"></div>
<script>let n = 0; const add = () => { if (n < %d) { const i = new Image(); i.dataset.src = '/scans/2/' + (++n) + '.jpg'; i.style = 'display:block;height:2500px'
  document.getElementById('r').append(i) } }; add(); addEventListener('scroll', add)</script>"""
# As the site's own: a box per page, its picture made in the page when it comes near (blob:), the second let go once shown
BLOB_READER = """<div id="r"></div><script>
for (let n = 1; n <= 4; n++) { const b = document.createElement('div'); b.className = 'image-container strip'; b.style = 'height:3000px'; r.append(b)
  new IntersectionObserver(async ([e], o) => { if (!e.isIntersecting || n === %d) return; o.disconnect()
    const blob = await (await fetch('/real/' + n + '.png')).blob(); const i = new Image(); i.src = URL.createObjectURL(blob)
    if (n === 2) i.onload = () => URL.revokeObjectURL(i.src); b.append(i) }).observe(b) }
</script>"""

# A title « réservé à un public averti »: no page until « OK »; a notice with that button alone is only told
def notice(text, choice=False):
    return ("<div class='overlay_avertissement'><div class='overlay_avertissement-container'><p>%s</p><button class='oui-avertissement-btn'>OK</button>"
            "%s</div></div>") % (text, "<button class='non-avertissement-btn'>Annuler</button>" if choice else "")


ADULT_READER = notice("Cette oeuvre est réservé à un public averti.", True) + """<div id="r"></div><script>
document.querySelector('.oui-avertissement-btn').addEventListener('click', () => { document.querySelector('.overlay_avertissement').remove()
  for (const n of [1, 2]) { const b = document.createElement('div'); b.className = 'image-container'; r.append(b)
    fetch('/real/' + n + '.png').then((f) => f.blob()).then((f) => { const i = new Image(); i.src = URL.createObjectURL(f); b.append(i) }) } })
</script>"""


def png(n):
    """A real picture, 2 px wide and n + 1 px high."""
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, n + 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress((b"\0" + bytes(6)) * (n + 1))) + chunk(b"IEND", b"")


# Cloudflare's page: a script sets the cookie, then the page is asked again
CHECK = "<title>Un instant…</title><script>setTimeout(() => { document.cookie = 'cf_clearance=%s;path=/'; location.reload() }, 300)</script>"

# The same, when it wants a person: only a click on its box, at (40..80, 100..140), lets through
BOX = "<title>Un instant…</title><button style='position:absolute;left:40px;top:100px;width:40px;height:40px' " \
      "onclick=\"document.cookie='cf_clearance=%s;path=/';location.reload()\"></button>"


@unittest.skipIf(sm is None, "curl_cffi / bs4 missing")
class ScanManga(unittest.TestCase):

    def setUp(self):
        self.good, self.asked, self.opened, self.reader_pages, self.refuse, self.closed = "s1", [], [], 4, None, False
        self.stuck, self.box, self.reader = 0, False, None
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def send(self, code, body, ctype="text/html; charset=utf-8"):
                data = body if isinstance(body, bytes) else body.encode()
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                path = urlparse(self.path).path
                outer.asked.append((path, dict(self.headers)))
                if outer.refuse and outer.refuse(path):
                    outer.refuse = None
                    outer.good = "s2"
                if outer.closed or f"cf_clearance={outer.good}" not in self.headers.get("Cookie", ""):
                    return self.send(403, (BOX if outer.box else CHECK) % outer.good)
                # The site answers 500 when the client hints are not the User-Agent's
                if "X11; Linux" not in self.headers["User-Agent"] or self.headers.get("sec-ch-ua-mobile") != "?0" or "Chromium" not in self.headers.get("sec-ch-ua", ""):
                    return self.send(500, "")
                if path.startswith("/scans/"):
                    if self.headers.get("Referer") != sm.SITE + "/" and "/lecture-en-ligne/" not in self.headers.get("Referer", ""):
                        return self.send(404, "")
                    return self.send(200, JPEG + path.encode(), "image/jpeg")
                if path.startswith("/real/"):
                    return self.send(200, png(int(path[6])), "image/png")
                body = {"/": HOME, "/11446/Beware-of-the-Dog.html": TITLE_PAGE, "/search": json.dumps(SEARCH),
                        "/lecture-en-ligne/Dog-Chapitre-1-FR_1.html": LAZY_READER,
                        "/lecture-en-ligne/Dog-Chapitre-2-FR_3.html": SCRIPT_READER % outer.reader_pages,
                        "/lecture-en-ligne/Dog-Chapitre-3-FR_5.html": outer.reader or BLOB_READER % outer.stuck}.get(path)
                self.send(200 if body else 404, body or "")
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.dest, data = Path(tmp.name) / "scans", Path(tmp.name) / "data"
        self.dest.mkdir()

        async def browse(url, read=None):
            """Chrome's stand-in: the session of the moment."""
            self.opened.append(urlparse(url).path)
            return ({"headers": sm.identity(CHROME_SAYS), "cookies": {"cf_clearance": self.good}, "at": sm.time.time()},
                    ([f"{sm.SITE}/scans/2/{n}.jpg" for n in range(1, self.reader_pages + 1)], 4 if self.reader_pages else 0, "3 blob, 1 canvas") if read else None)
        self.real_browse = sm._browse
        base = f"http://127.0.0.1:{srv.server_port}"
        for k, v in (("SITE", base), ("SEARCH_URL", base + "/search"), ("DATA", data), ("PROFILE", data / "profile"),
                     ("SESSION_FILE", data / "session.json"), ("LOCK_FILE", data / "lock"), ("CHECK_FILE", data / "check.json"), ("READ_DIR", data / "read"), ("SESSION", sm.Session()),
                     ("_browse", browse), ("JSON_MODE", True)):
            self.addCleanup(setattr, sm, k, getattr(sm, k))
            setattr(sm, k, v)
        self.out = io.StringIO()
        self.addCleanup(setattr, nexus_cli, "_OUT", nexus_cli._OUT)
        nexus_cli._OUT = self.out
        old = os.environ.get("DISPLAY")
        self.addCleanup(lambda: os.environ.pop("DISPLAY", None) if old is None else os.environ.__setitem__("DISPLAY", old))
        os.environ.setdefault("DISPLAY", ":test")

    def lines(self, kind=None):
        return [d for d in map(json.loads, self.out.getvalue().splitlines()) if kind in (None, d["type"])]

    def download(self, chapters, folder=None):
        args = nexus_cli.parser("").parse_args(["--json", "--download", ID, "--chapters", chapters, "--dest", str(self.dest)]
                                               + (["--folder", folder] if folder else []))
        return sm.json_download(args)

    # ── what the site says ──

    def test_chapter_numbers(self):
        for label, n in (("Ch. 41", 41), ("Chapitre 41", 41), ("Chapitre 6.5", 6.5), ("Chapitre Extra 2", None), ("T.10 Ch. 6.5", 6.5), ("Ch. 4-2", 4.2), ("Ch. 4-12", None), ("One Shot", 1), ("Ch. Extra 36", None), ("", None)):
            self.assertEqual(sm.chapter_number(label), n, label)

    def test_search(self):
        sm.json_search("dog", 0)
        res = self.lines("result")
        # The title of that name first; no novel, no address that is not a title's
        self.assertEqual([r["id"] for r in res], [ID, "scanmanga:manga:6764-80562~Dog-Days"])
        self.assertEqual(res[1]["description"], "Manhwa · En cours · Saison 1 · Ch. 9")
        self.assertEqual(res[0]["poster_url"], "https://static.scan-manga.com/img/manga/Dog_1.jpg")
        self.assertTrue(all(r["source"] == "scanmanga" and r["kind"] == "manga" and r["langs"] == ["VF"] for r in res))
        self.assertTrue(all("close" not in r for r in res))

    def test_the_titles_that_are_the_one_typed(self):
        """The site's search answers any title that holds the letters of one of the words."""
        def titles(query, *names):
            sm.quick_search = lambda q: [{"nom_match": a, "nom": b, "url": f"/{i}/t.html", "type": "Manga", "statut": 1}
                                         for i, (a, b) in enumerate(((*n, "")[:2] if isinstance(n, tuple) else (n, "")) for n in names)]
            return [r["title"] for r in sm.search_results(query)]
        self.addCleanup(setattr, sm, "quick_search", sm.quick_search)
        self.assertEqual(titles("les gouttes de dieu", "The Margrave's Worthless Mage", "La Lettre d'Adieu", "Le Prince de Lesnie",
                                ("Les Gouttes de Dieu - Mariage", "Kami no Shizuku - Mariage")), ["Les Gouttes de Dieu - Mariage"])
        # Its exact name first, then those that begin with it, then those that hold it
        self.assertEqual(titles("nana", "Kimi to Nana", "Nana to Kaoru", "Nana", "Banana Fish"), ["Nana", "Nana to Kaoru", "Kimi to Nana"])
        # Typed without its accents, its marks or its spaces, by its other name, with a mistake
        self.assertEqual(titles("re zero", "Love: Zero", "Re:Zero kara Hajimeru"), ["Re:Zero kara Hajimeru"])
        self.assertEqual(titles("dan da dan", "Dancer", "Dandadan"), ["Dandadan"])
        self.assertEqual(titles("ile infernale", "While You're at It", "L'Île infernale"), ["L'Île infernale"])
        self.assertEqual(titles("shingeki no kyojin", ("L'Attaque sur les titans", "Shingeki no Kyojin")), ["L'Attaque sur les titans"])
        self.assertEqual(titles("jujutsu kaizen", "Jujutsu Kaisen", "Toritsu Jujutsu Gakkou"), ["Jujutsu Kaisen"])
        # Only empty words, or another alphabet: nothing is put aside for them
        self.assertEqual(titles("the one", "The One", "Someone"), ["The One"])
        self.assertEqual(titles("made in abyss", "Follow the Sheep in the Abyss"), [])
        self.assertEqual(titles("ワンピース", "One Piece"), ["One Piece"])

    def test_a_name_the_site_does_not_find_as_typed(self):
        site = {"paradise": ["Shadow of Paradise", "Hell's Paradise: Jigokuraku"], "berse": ["Berserk", "Berserk of Gluttony"]}
        asked = []

        def quick(term):
            asked.append(term)
            return [{"nom_match": n, "url": f"/{i}/t.html", "type": "Manga", "statut": 1} for i, n in enumerate(site.get(term, []))]
        self.addCleanup(setattr, sm, "quick_search", sm.quick_search)
        sm.quick_search = quick
        self.assertEqual([r["title"] for r in sm.search_results("Hells Paradise")], ["Hell's Paradise: Jigokuraku"])
        self.assertEqual(asked, ["Hells Paradise", "paradise"])         # its longest word, and no more once found
        self.assertEqual([r["title"] for r in sm.search_results("berserck")], ["Berserk", "Berserk of Gluttony"])
        asked.clear()
        self.assertEqual(sm.search_results("gto"), [])
        self.assertEqual(asked, ["gto"])

    def test_a_search_that_finds_nothing(self):
        r = type("R", (), {"json": lambda self: []})()        # what the site sends then: [], not {"title": []}
        self.addCleanup(setattr, sm, "get", sm.get)
        sm.get = lambda *a, **k: r
        self.assertEqual(sm.search_results("berserck"), [])
        r.json = lambda: "<html>"
        with self.assertRaises(sm.SiteError):
            sm.search_results("berserck")

    def test_details(self):
        (self.dest / "Beware of the Dog" / "VF").mkdir(parents=True)
        (self.dest / "Beware of the Dog" / "VF" / "Chapitre 2.pdf").write_bytes(b"x")     # from another site
        sm.json_details(ID, str(self.dest))
        d = self.lines("details")[0]
        self.assertEqual((d["title"], d["year"], d["description"]), ("Beware of the Dog!", 2022, "Un chien."))
        # Neither the extra without a number nor the one of the publisher's site
        self.assertEqual([(c["n"], c["label"], c["downloaded"]) for c in d["langs"][0]["chapters"]],
                         [(1, "Chapitre 1", False), (2, "Chapitre 2", True), (2.5, "Chapitre 2.5 · Bonus", False), (3, "Chapitre 3", False)])

    def test_a_number_twice_is_the_newest(self):
        info = sm.title_info("11446", "Beware-of-the-Dog")
        self.assertTrue(info["chapters"][1]["url"].endswith("_3.html"))

    def test_latest(self):
        sm.json_latest()
        self.assertEqual(self.lines("latest"), [{"type": "latest", "kind": "manga", "id": ID, "slug": "11446~Beware-of-the-Dog",
                                                 "path": "/lecture-en-ligne/Dog-Chapitre-3-FR_5.html", "info": "Chapitre 3", "when": "1797985118"}])

    def test_ids(self):
        for bad in ("scanmanga:manga:1", "scanmanga:manga:1~../x", "scanmanga:manga:x~y", "anisama:manga:x"):
            with self.assertRaises(SystemExit):
                sm.parse_id(bad)

    # ── session ──

    def test_the_session_is_kept_for_the_next_runs(self):
        sm.get("/")
        self.assertEqual(sm.SESSION_FILE.stat().st_mode & 0o777, 0o600)
        sm.SESSION = sm.Session()
        sm.get("/")
        self.assertEqual(self.opened, ["/"])

    def test_a_session_got_as_a_phone_is_not_used(self):
        sm.DATA.mkdir()
        sm.SESSION_FILE.write_text(json.dumps({"ua": "Android", "major": "159", "cookies": {"cf_clearance": "s1"}, "at": sm.time.time()}))
        sm.get("/")
        self.assertEqual(self.opened, ["/"])

    def test_a_refused_session_is_renewed_once_for_all_the_pages(self):
        self.refuse = lambda path: path == "/scans/1/2.jpg"
        self.assertEqual(self.download("1"), 0)
        self.assertEqual(self.opened, ["/", "/lecture-en-ligne/Dog-Chapitre-1-FR_1.html"])

    def test_a_site_that_always_refuses_is_not_asked_forever(self):
        sm.get("/")
        self.closed = True
        with self.assertRaises(sm.SiteError):
            for _ in range(5):
                sm.get("/")
        self.assertLessEqual(len(self.opened), sm.MAX_RENEWALS + 1)

    def test_without_a_screen(self):
        """As Nexus starts it: a screen in memory for Chrome only, gone with it; without Xvfb it says what to install."""
        os.environ.pop("DISPLAY")
        path = os.environ["PATH"]
        self.addCleanup(os.environ.__setitem__, "PATH", path)
        os.environ["PATH"] = ""
        with self.assertRaisesRegex(sm.SiteError, "xvfb"):
            sm.get("/")
        os.environ["PATH"] = path
        if not sm.shutil.which("Xvfb"):
            self.skipTest("Xvfb missing")
        fake, seen = sm._browse, []

        async def browse(url, read=None):
            seen.append(os.environ.get("DISPLAY"))
            return await fake(url, read)
        sm._browse = browse
        sm.get("/")
        self.assertRegex(seen[0], r"^:\d+$")
        self.assertNotIn("DISPLAY", os.environ)
        self.assertFalse(os.path.exists(f"/tmp/.X11-unix/X{seen[0][1:]}"))

    # ── pages ──

    def test_pick_pages(self):
        img = lambda *urls, w=0, h=0: {"urls": list(urls), "w": w, "h": h}
        pages = sm.pick_pages([img("https://static.scan-manga.com/img/logo.png"), img("https://ads.example/a/1.jpg"),
                               img("https://cdn.example/c/1.jpg", "data:x"), img("https://cdn.example/c/2.webp?t=1", w=800, h=1200),
                               img("https://cdn.example/c/thumb.jpg", w=90, h=120), img("http://192.168.1.4/c/1.jpg"),
                               img("https://cdn.example/c/1.jpg")], "https://www.scan-manga.com/")
        self.assertEqual(pages, ["https://cdn.example/c/1.jpg", "https://cdn.example/c/2.webp?t=1"])

    def test_image_types(self):
        self.assertEqual([sm.image_ext(d) for d in (JPEG, b"RIFF1234WEBPVP8", b"\x89PNG\r\n\x1a\n", b"<html>403", b"")],
                         ["jpg", "webp", "png", None, None])

    # ── download ──

    def test_download(self):
        self.assertEqual(self.download("1-2"), 0)
        root = self.dest / "Beware of the Dog!"
        with zipfile.ZipFile(root / "VF" / "Chapitre 1.cbz") as z:
            self.assertEqual(z.namelist(), ["001.jpg", "002.jpg", "003.jpg"])
            self.assertEqual(z.read("002.jpg"), JPEG + b"/scans/1/2.jpg")
        with zipfile.ZipFile(root / "VF" / "Chapitre 2.cbz") as z:
            self.assertEqual(len(z.namelist()), 4)
        self.assertEqual(sorted(p.name for p in (root / "VF").iterdir()), ["Chapitre 1.cbz", "Chapitre 2.cbz"])
        self.assertEqual(nexus_cli.title_hint(root)["scan_manga"]["names"], ["Beware of the Dog!", "Méchant chien", "È Quǎn"])
        for path, h in self.asked:
            if path.startswith("/scans/"):
                self.assertEqual((h["Referer"], h["User-Agent"]), (sm.SITE + "/", CHROME_SAYS["ua"]))
                self.assertIn("cf_clearance=s1", h["Cookie"])
        self.download("1-2")
        self.assertEqual(self.lines("done")[-1], {"type": "done", "ok": 0, "failed": 0, "skipped": 2})

    def test_a_chapter_cut_short_is_not_kept(self):
        self.reader_pages = 3
        self.assertEqual(self.download("2"), 2)
        self.assertIn("3 page(s) sur 4", self.lines("error")[0]["message"])
        self.assertEqual(list(self.dest.iterdir()), [])        # no empty title in the library

    def test_a_reader_without_pages_says_what_it_shows(self):
        self.reader_pages = 0
        self.assertEqual(self.download("2"), 2)
        self.assertIn("3 blob, 1 canvas", self.lines("error")[0]["message"])

    def test_a_chapter_the_site_does_not_have_is_told_in_its_words(self):
        said = ["Ce chapitre n'est pas disponible (503)"]

        class Tab:
            async def evaluate(self, js):
                return {sm.READER: json.dumps({"images": [], "count": 0}), sm.NOTICE: said[0], sm.SEEN: "2 vide"}.get(js, True)
        self.addCleanup(setattr, sm.asyncio, "sleep", sm.asyncio.sleep)

        async def at_once(_):
            pass
        sm.asyncio.sleep = at_once
        with self.assertRaisesRegex(LookupError, r"scan-manga dit : « Ce chapitre n'est pas disponible \(503\) »"):
            sm.asyncio.run(sm._read_pages(Tab()))
        said[0] = ""
        self.assertEqual(sm.asyncio.run(sm._read_pages(Tab())), ([], 0, "2 vide"))

    def test_joins_the_folder_already_there(self):
        (self.dest / "Le chien").mkdir()
        self.download("1", "Le chien")
        self.assertTrue((self.dest / "Le chien" / "VF" / "Chapitre 1.cbz").is_file())

    # ── Chrome's start ──

    def fake_chrome(self, script):
        path = Path(self.dest) / "chrome"
        path.write_text("#!/bin/sh\n" + script)
        path.chmod(0o755)
        old = os.environ.get("SCANMANGA_CHROME")
        self.addCleanup(lambda: os.environ.pop("SCANMANGA_CHROME", None) if old is None else os.environ.__setitem__("SCANMANGA_CHROME", old))
        os.environ["SCANMANGA_CHROME"] = str(path)
        with __import__("socket").socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        return lambda: [f"--remote-debugging-port={port}"]

    SERVE = 'exec "%s" -c "import http.server as h,sys;\nclass H(h.BaseHTTPRequestHandler):\n def do_GET(s): s.send_response(200); s.end_headers()\n def log_message(s,*a): pass\nh.HTTPServer((\'127.0.0.1\',int(sys.argv[1].split(\'=\')[1])),H).serve_forever()" "$1"\n' % sys.executable

    def test_a_slow_chrome_is_waited_for(self):
        chrome = sm.start_chrome(self.fake_chrome("sleep 4\n" + self.SERVE))
        self.assertIsNone(chrome.poll())
        sm._stop(chrome)

    def test_without_the_sandbox_only_where_the_system_refuses_it(self):
        chrome = sm.start_chrome(self.fake_chrome('[ "$2" = --no-sandbox ] || { echo "[1:1:FATAL:x.cc(1)] No usable sandbox!" >&2; exit 1; }\n' + self.SERVE))
        sm._stop(chrome)
        config = self.fake_chrome('echo "[1:1:ERROR:x.cc(1)] $2 error while loading shared libraries: libnss3.so" >&2; exit 127\n')
        with self.assertRaisesRegex(sm.SiteError, "démarrage : error while loading shared libraries: libnss3.so"):
            sm.start_chrome(config)

    def test_a_profile_left_locked_is_freed(self):
        """Its Chrome still running is stopped; a process that only got its number is not."""
        for ours in (True, False):
            left = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"] + ([f"--user-data-dir={sm.PROFILE}"] if ours else []))
            self.addCleanup(left.wait)
            self.addCleanup(left.kill)
            sm.PROFILE.mkdir(parents=True, exist_ok=True)
            (sm.PROFILE / "SingletonLock").symlink_to(f"machine-{left.pid}")
            (sm.PROFILE / "SingletonCookie").symlink_to("1")
            threading.Thread(target=left.wait, daemon=True).start()     # as init does with an orphan
            sm.free_profile()
            self.assertEqual(list(sm.PROFILE.iterdir()), [])
            self.assertEqual(left.poll() is not None, ours)
        sm.free_profile()

    def test_shared_memory(self):
        self.assertTrue(sm.small_shm("/nowhere"))

    def test_ubuntus_snap_is_not_used(self):
        path = Path(self.dest) / "chromium-browser"
        path.write_text('#!/bin/sh\nexec /snap/bin/chromium "$@"\n')
        self.assertTrue(sm.is_snap(path))
        self.assertFalse(sm.is_snap(sys.executable))

    @unittest.skipIf(CHROME is None, "nodriver, Chrome or a DISPLAY missing")
    def test_the_real_chrome(self):
        """Cloudflare's page let through, the reader scrolled, the session used by curl_cffi."""
        sm._browse = self.real_browse
        self.assertEqual(self.download("2"), 0, self.out.getvalue())
        with zipfile.ZipFile(self.dest / "Beware of the Dog!" / "VF" / "Chapitre 2.cbz") as z:
            self.assertEqual([z.read(n) for n in z.namelist()], [JPEG + f"/scans/2/{n}.jpg".encode() for n in (1, 2, 3, 4)])

    @unittest.skipIf(CHROME is None, "nodriver, Chrome or a DISPLAY missing")
    def test_the_sites_reader(self):
        """Pictures without an address: read in Chrome, in order, as the site made them (drawn again when let go)."""
        sm._browse = self.real_browse
        self.assertEqual(self.download("3"), 0, self.out.getvalue())
        with zipfile.ZipFile(self.dest / "Beware of the Dog!" / "VF" / "Chapitre 3.cbz") as z:
            pages = [z.read(n) for n in z.namelist()]
        self.assertEqual([struct.unpack(">I", p[20:24])[0] for p in pages], [2, 3, 4, 5])
        self.assertEqual([pages[0], pages[2], pages[3]], [png(1), png(3), png(4)])
        self.assertEqual(self.lines("progress")[-1]["pages_total"], 4)

    @unittest.skipIf(CHROME is None, "nodriver, Chrome or a DISPLAY missing")
    def test_a_title_for_a_warned_public(self):
        """The site asks before its reader loads anything; its notices without a choice are only told, at once."""
        sm._browse, self.reader = self.real_browse, ADULT_READER
        self.assertEqual(self.download("3"), 0, self.out.getvalue())
        with zipfile.ZipFile(self.dest / "Beware of the Dog!" / "VF" / "Chapitre 3.cbz") as z:
            self.assertEqual([z.read(n) for n in z.namelist()], [png(1), png(2)])
        self.reader = notice("Ce chapitre n'est pas disponible (503)")
        at = sm.time.monotonic()
        with self.assertRaisesRegex(LookupError, "scan-manga dit : « Ce chapitre n'est pas disponible"):
            sm.chapter_pages(sm.SITE + "/lecture-en-ligne/Dog-Chapitre-3-FR_5.html")
        self.assertLess(sm.time.monotonic() - at, 20)

    @unittest.skipIf(CHROME is None, "nodriver, Chrome or a DISPLAY missing")
    def test_a_page_that_does_not_come_fails_the_chapter(self):
        sm._browse, self.stuck = self.real_browse, 3
        self.addCleanup(setattr, sm, "PAGE_WAIT", sm.PAGE_WAIT)
        sm.PAGE_WAIT = 2
        self.assertEqual(self.download("3"), 2)
        self.assertIn("La page 3 sur 4", self.lines("error")[0]["message"])
        self.assertEqual(sm.SESSION.saved()["cookies"]["cf_clearance"], "s1")      # the session got is kept
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_a_check_stops_the_job(self):
        """Cloudflare wants a person: said once, with `check`, and the page is kept for `--verify`."""
        async def browse(url, read=None):
            raise sm.CheckNeeded("à cocher")
        sm._browse = browse
        with self.assertRaises(sm.CheckNeeded):
            self.download("1-3")
        self.assertEqual(json.loads(sm.CHECK_FILE.read_text())["url"], sm.SITE + "/")

    @unittest.skipIf(CHROME is None, "nodriver, Chrome or a DISPLAY missing")
    def test_a_person_ticks_the_box(self):
        """The window is shown, nothing is clicked until they tap, their tap lands where they put it."""
        sm._browse, self.box = self.real_browse, True
        sm.DATA.mkdir(parents=True)
        sm.CHECK_FILE.write_text(json.dumps({"url": sm.SITE + "/"}))
        seen = []

        def taps():
            end = sm.time.monotonic() + 40
            while not self.lines("screen") and sm.time.monotonic() < end:
                sm.time.sleep(0.1)
            yield "nonsense"
            yield json.dumps({"x": 5, "y": 0.5})
            yield json.dumps({"x": 0.9, "y": 0.9})      # beside the box
            sm.time.sleep(2)
            seen.append(sm.SESSION_FILE.exists())
            s = self.lines("screen")[-1]
            yield json.dumps({"x": 60 / s["width"], "y": 120 / s["height"]})
        sm.json_verify(taps())
        self.assertEqual(seen, [False])
        self.assertEqual(sm.SESSION.saved()["cookies"]["cf_clearance"], "s1")
        self.assertFalse(sm.CHECK_FILE.exists())
        self.assertLess(self.lines("screen")[0]["width"], 600)

    @unittest.skipIf(CHROME is None, "nodriver, Chrome or a DISPLAY missing")
    def test_the_chapters_are_read_in_the_window_that_passed(self):
        """One tick for all those that waited: their download opens no Chrome, which would be asked again (here the
        cookie goes when it closes, as if the site refused it)."""
        sm._browse, self.box = self.real_browse, True
        sm.DATA.mkdir(parents=True)
        pages = ["/lecture-en-ligne/Dog-Chapitre-2-FR_3.html", "/lecture-en-ligne/Dog-Chapitre-3-FR_5.html"]
        sm.CHECK_FILE.write_text(json.dumps({"url": sm.SITE + pages[0], "next": [sm.SITE + pages[1]]}))

        def taps():
            while not self.lines("screen"):
                sm.time.sleep(0.1)
            sm.time.sleep(1)
            s = self.lines("screen")[-1]
            yield json.dumps({"x": 60 / s["width"], "y": 120 / s["height"]})
        sm.json_verify(taps())
        self.assertEqual(len(self.lines("passed")), 1)
        sm.SESSION, self.asked[:] = sm.Session(), []
        self.assertEqual(self.download("2,3"), 0, self.out.getvalue())
        self.assertFalse(set(pages) & {p for p, _ in self.asked})
        self.assertEqual(list(sm.READ_DIR.iterdir()), [])
        for n in (2, 3):
            with zipfile.ZipFile(self.dest / "Beware of the Dog!" / "VF" / f"Chapitre {n}.cbz") as z:
                self.assertEqual(len(z.namelist()), 4)

    def test_a_chapter_read_is_taken_once(self):
        a, b = (f"{sm.SITE}/lecture-en-ligne/x_{n}.html" for n in (1, 2))
        sm.keep_read(a, [b"x", "https://e/1.jpg"])
        self.assertIsNone(sm.take_read(b))
        self.assertEqual(sm.take_read(a), [b"x", "https://e/1.jpg"])
        self.assertIsNone(sm.take_read(a))

    def test_a_check_on_a_chapter_keeps_those_left(self):
        async def browse(url, read=None):
            if read and "Chapitre-2" in url:
                raise sm.CheckNeeded("à cocher")
            return await self.fake_browse(url, read)
        self.fake_browse, sm._browse = sm._browse, browse
        with self.assertRaises(sm.CheckNeeded):
            self.download("1-3")
        d = json.loads(sm.CHECK_FILE.read_text())
        self.assertIn("Chapitre-2", d["url"])
        self.assertEqual([u.rpartition("/")[2] for u in d["next"]], ["Dog-Chapitre-2-5-FR_4.html", "Dog-Chapitre-3-FR_5.html"])


if __name__ == "__main__":
    unittest.main()
