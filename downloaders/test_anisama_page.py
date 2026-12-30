"""anime-sama page parsing (no network): run with python3 -m unittest discover downloaders"""
import os
import re
import unittest

SRC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "anisama.py"), encoding="utf-8").read()


def _load(name):
    i = SRC.index(f"def {name}")
    j = SRC.index("\ndef ", i + 5)
    ns = {"re": re}
    exec(SRC[i:j], ns)
    return ns[name]


active_scripts = _load("_active_scripts")
LINK = re.compile(r"panneau\w*\(\s*[\"']([^\"']*)[\"']\s*,\s*[\"']([a-z0-9_-]+)/([a-z0-9]+)/?[\"']", re.I)

PAGE = """<div><script>
/*panneauAnime("nom", "url"); -> on en met autant qu'on veut*/
panneauAnime("Saison 1", "saison1/vostfr");
/*panneauAnime("Saison 2", "saison2/vostfr");
panneauAnime("OAV", "oav/vostfr");*/
// panneauAnime("Kai", "kai/vostfr");
</script></div>
<!-- <h2>Manga</h2><script>
panneauScan("Scans", "scan/vf");
</script></div> -->
<script>var u = "https://site/a"; panneauScan("Scans", "scan/vf");</script>
<script>panneauScan("Naruto Gaiden", "scan_one_shot/vf");</script>"""


class Page(unittest.TestCase):
    def test_only_what_the_browser_runs(self):
        links = LINK.findall(active_scripts(PAGE))
        self.assertEqual(links, [("Saison 1", "saison1", "vostfr"), ("Scans", "scan", "vf"),
                                 ("Naruto Gaiden", "scan_one_shot", "vf")])

    def test_season_segments(self):
        seg = re.search(r'ANIME_SEGMENT = re\.compile\(r"(.+?)"\)', SRC).group(1)
        ok = re.compile(seg)
        for s in ("saison1", "saison12", "saison1hs", "kai", "kaihs", "kai2", "film", "film3", "oav", "speciaux"):
            self.assertTrue(ok.match(s), s)
        for s in ("url", "scan", "scan_one_shot", "nom"):
            self.assertFalse(ok.match(s), s)

    def test_episode_links_without_closing_quotes(self):
        ns = {"re": re, "json": __import__("json")}
        for name in ("_is_embed_url", "_parse_episodes_js"):
            i = SRC.index(f"def {name}")
            exec(SRC[i:SRC.index("\ndef ", i + 5)], ns)
        ns["EMBED_DOMAINS"] = eval("(" + re.search(r"EMBED_DOMAINS = \((.*?)\)\n", SRC, re.S).group(1) + ")")
        js = ("var eps1 = [\n 'https://ansembed.net/embed-7no7mzi6fpyl.html,\n"
              " 'https://ansembed.net/embed-fpohgbitel2s.html,\n"
              " 'https://ansembed.net/embed-c9ckj48zs3lj.html'\n];")
        self.assertEqual(len(ns["_parse_episodes_js"](js)), 3)
        self.assertEqual(len(ns["_parse_episodes_js"]("var eps1 = [];")), 0)


    def test_site_search_answers(self):
        try:
            from bs4 import BeautifulSoup
        except ImportError:
            self.skipTest("bs4 missing")
        ns = {"re": re, "BeautifulSoup": BeautifulSoup, "BASE_URL": "https://anime-sama.to"}
        for name in ("_slug_of", "_parse_site_results", "_parse_catalogue_cards", "_variant_title", "_norm", "_relevant"):
            i = SRC.index(f"def {name}")
            exec(SRC[i:SRC.index("\ndef ", i + 5)], ns)
        fetch = ('<a href="https://anime-sama.to/catalogue/frieren" class="asn-search-result"><img src="x">'
                 '<h3 class="asn-search-result-title"><mark>Frieren</mark></h3>'
                 '<p class="asn-search-meta">Anime · Scans · 2023</p></a>')
        self.assertEqual(ns["_parse_site_results"](fetch),
                         [{"title": "Frieren", "url": "https://anime-sama.to/catalogue/frieren", "alt": ""}])
        rel = ns["_relevant"]
        hit = lambda t, slug, alt="": {"title": t, "url": f"https://anime-sama.to/catalogue/{slug}", "alt": alt}
        self.assertTrue(rel(hit("Kaiju N°8", "kaiju-n8"), "kaiju"))
        self.assertFalse(rel(hit("Kaiji", "kaiji"), "kaiju"))
        self.assertFalse(rel(hit("Les Enfants de la Mer", "les-enfants-de-la-mer"), "kaiju"))
        self.assertTrue(rel(hit("Frieren", "frieren", "Sousou no Frieren"), "sousou frieren"))
        self.assertTrue(rel(hit("Pokémon", "pokemon"), "pokemon"))
        cards = ('<a class="as-carte-lien" href="https://anime-sama.to/catalogue/naruto/"><span>Anime</span>'
                 '<span>Scans</span><img alt="Naruto" src="x"></a>'
                 '<a class="as-carte-lien" href="/catalogue/bleach/"><img alt="Bleach"></a>'
                 '<a href="/catalogue/naruto/saison1/vostfr/">ep</a>')
        self.assertEqual(ns["_parse_catalogue_cards"](cards, "naruto"),
                         [{"title": "Naruto", "url": "https://anime-sama.to/catalogue/naruto"}])
        vt = ns["_variant_title"]
        self.assertEqual(vt("One Piece", {"name": "Scans (noir et blanc)", "seg": "scan_noir-et-blanc"}),
                         "One Piece — Scans (noir et blanc)")
        self.assertEqual(vt("Naruto", {"name": "Naruto Gaiden", "seg": "scan_one_shot"}), "Naruto Gaiden")
        self.assertEqual(vt("Naruto", {"name": "Scans", "seg": "scan_one_shot"}), "Naruto — one shot")


class LinksTest(unittest.TestCase):
    """Since 12/11/2026 the season page lists « lien:<id> »; /api/lien.php gives the player's address."""

    # anime-sama.tv/catalogue/one-piece/saison1/vostfr/ (December 2026), trimmed
    SEASON = ("<div id=\"sousBlocMiddle\"><script data-source=\"bdd\">"
              "var eps1 = [\"lien:109343\",\"lien:109345\",\"lien:109347\"];\n"
              "var eps2 = [\"lien:287953\",\"lien:287956\",\"lien:287957\"];\n"
              "var eps3 = [\"lien:287954\",\"lien:287955\"];\n"
              "var epsMeta = {\"109343\":[\"ansembed.net\"],\"287953\":[\"voe.sx\"],\"287954\":[\"uqload.vc\"],"
              "\"109345\":[\"ansembed.net\"],\"287956\":[\"voe.sx\"],\"287955\":[\"uqload.vc\"],"
              # some hosts come with a number beside them
              "\"109347\":[\"ansembed.net\",1],\"287957\":[\"voe.sx\",0]};\n"
              "var epsJeton = \"3086.1797825600.9cd8ef7bff3477442f427d4a\";\nvar epsOrdreFinal = true;\n"
              "</script><!-- script vidéo --><script defer src=\"/js/contenu/videos.js?v=1\"></script>"
              "<script>$(document).ready(function(){ if(typeof eps1 === 'undefined'){} });</script></div>")
    PAGE = "https://anime-sama.tv/catalogue/one-piece/saison1/vostfr/"

    def setUp(self):
        try:
            from bs4 import BeautifulSoup
        except ImportError:
            self.skipTest("bs4 missing")
        import json
        self.ns = {"re": re, "json": json, "BeautifulSoup": BeautifulSoup, "BASE_URL": "https://anime-sama.tv"}
        i = SRC.index("LIEN_RE = ")
        exec(SRC[i:SRC.index("\n", i)], self.ns)
        exec("EMBED_DOMAINS = (" + re.search(r"EMBED_DOMAINS = \((.*?)\)\n", SRC, re.S).group(1) + ")", self.ns)
        for name in ("_is_embed_url", "_page_links", "_parse_episodes_js", "_episodes_in_page", "_fresh_jeton", "resolve_lien"):
            i = SRC.index(f"def {name}")
            exec(SRC[i:SRC.index("\ndef ", i + 5)], self.ns)
        self.ns["_LIENS"] = {}

    def test_the_page_lists_the_episodes(self):
        eps = self.ns["_episodes_in_page"](self.SEASON, self.PAGE)
        self.assertEqual(len(eps), 3)
        # The players by their host (epsMeta): ansembed first, then the others for the same episode
        self.assertEqual(eps[0]["url"], "lien:109343")
        self.assertEqual(sorted(eps[0]["alt_urls"]), ["lien:287953", "lien:287954"])
        self.assertEqual(eps[2]["alt_urls"], ["lien:287957"])
        self.assertEqual((eps[0]["jeton"], eps[0]["page"]), ("3086.1797825600.9cd8ef7bff3477442f427d4a", self.PAGE))
        self.assertEqual(self.ns["_episodes_in_page"]("<script>var x = 1;</script>", self.PAGE), [])

    def test_a_link_gives_the_player_address(self):
        calls = []
        answers = [{"erreur": "expire"}, {"u": "https://ansembed.net/embed-i18njeqxljc8.html"}]

        class R:
            def __init__(self, data):
                self.data = data

            def json(self):
                return self.data

        def fake_get(url, params=None, headers=None, timeout=None):
            calls.append((url, dict(params or {}), (headers or {}).get("Referer")))
            return R(answers.pop(0))
        self.ns["SESSION"] = type("S", (), {"get": staticmethod(fake_get)})
        # A token past its day: the page is read again for a new one
        self.ns["get"] = lambda url, **kw: type("P", (), {"text": 'var epsJeton = "3087.1797912000.abc";'})()
        ep = {"url": "lien:109343", "jeton": "3086.1797825600.old", "page": self.PAGE}
        resolve = self.ns["resolve_lien"]
        self.assertEqual(resolve("lien:109343", ep), "https://ansembed.net/embed-i18njeqxljc8.html")
        self.assertEqual(calls, [
            ("https://anime-sama.tv/api/lien.php", {"j": "3086.1797825600.old", "l": "109343"}, self.PAGE),
            ("https://anime-sama.tv/api/lien.php", {"j": "3087.1797912000.abc", "l": "109343"}, self.PAGE),
        ])
        # Asked once: the address is kept for the run; an address is left as it is
        self.assertEqual(resolve("lien:109343", ep), "https://ansembed.net/embed-i18njeqxljc8.html")
        self.assertEqual(len(calls), 2)
        self.assertEqual(resolve("https://video.sibnet.ru/shell.php?videoid=1", ep), "https://video.sibnet.ru/shell.php?videoid=1")
        # No address from the site: nothing, the next player is tried
        answers.append({"erreur": "absent"})
        self.assertEqual(resolve("lien:999", ep), "")


class StreamInThePageTest(unittest.TestCase):
    """Players that write their stream in their page (December 2026): no browser for them."""
    ANSEMBED = """<script>player.setup({ sources: [{ file: 'https://cdn.example/hls2/03/,ep_n,ep_l,.urlset/master.m3u8?t=aB_c&s=17&e=43200' }],
      tracks: [{ file: 'https://cdn.example/fr.vtt', kind: 'captions' }], image: "https://cdn.example/ep.jpg" });</script>"""
    SENDVID = """<video id="v" poster="//t.example/p.jpg"><source src="https://videos.example/2f/8d/ep.mp4?validfrom=1&amp;validto=2&amp;ip=x" type="video/mp4"></video>"""
    PACKED = """<script>eval(function(p,a,c,k,e,d){return p}('0 1=2("3")',4,4,'var|player|jwplayer|vplayer'.split('|'),0,{}))</script>"""

    def setUp(self):
        import html
        import types
        self.pages, self.browser, self.asked = {}, [], []

        def get(session, url, headers=None, timeout=None):
            self.asked.append((url, headers["Referer"]))
            if url not in self.pages:
                raise OSError("refused")
            return types.SimpleNamespace(status_code=200, text=self.pages[url])
        cli = types.SimpleNamespace(safe_get=get, public_url=lambda u: "127.0.0.1" not in u)
        self.ns = {"re": re, "html": html, "nexus_cli": cli, "requests": None, "BASE_URL": "https://anime.example", "print": lambda *a: None,
                   "SESSION": types.SimpleNamespace(headers={"User-Agent": "Nexus-test"}),
                   "_resolve_with_playwright": lambda url: self.browser.append(url) or "https://found.example/by-the-browser.m3u8"}
        exec(SRC[SRC.index("# Players that write their stream"):SRC.index("def download_direct")], self.ns)

    def direct(self, page):
        self.pages["https://player.example/embed-1.html"] = page
        return self.ns["resolve_direct_url"]("https://player.example/embed-1.html")

    def test_written_in_the_page(self):
        stream = "https://cdn.example/hls2/03/,ep_n,ep_l,.urlset/master.m3u8?t=aB_c&s=17&e=43200"
        self.assertEqual(self.direct(self.ANSEMBED), stream)
        self.assertEqual(self.direct(self.ANSEMBED.replace("/", "\\/").replace("file:", '"file":')), stream)      # a JSON text
        self.assertEqual(self.direct(self.SENDVID), "https://videos.example/2f/8d/ep.mp4?validfrom=1&validto=2&ip=x")
        self.assertEqual((self.browser, self.asked[0]), ([], ("https://player.example/embed-1.html", "https://anime.example/")))

    def test_the_browser_for_the_others(self):
        for page in (self.PACKED, "<h1>File Not Found</h1>", self.ANSEMBED.replace("cdn.example", "127.0.0.1")):
            self.assertEqual(self.direct(page), "https://found.example/by-the-browser.m3u8")
        self.assertEqual(self.ns["resolve_direct_url"]("https://down.example/e/1"), "https://found.example/by-the-browser.m3u8")
        self.assertEqual(self.ns["resolve_direct_url"]("http://127.0.0.1/e/1"), "")
        self.assertEqual(len(self.browser), 4)


class DomainTest(unittest.TestCase):
    """anime-sama.to moved to anime-sama.tv (13/12/2026): .to sends every page to its « transfert » page."""

    # anime-sama.to/transfert/ (December 2026), trimmed: the new address only in its script
    TRANSFER = ("<html><head><title>Anime-Sama : transfert vers anime-sama.tv</title></head><body>"
                "<main><h1>Anime-Sama déménage sur anime-sama.tv</h1><p>Transfert de tes listes…</p></main>"
                "<script>/* Transfert .to → .tv (13/12/2026). Sur anime-sama.to : on l'envoie à "
                "anime-sama.tv/transfert/ */ (function () { var TV = 'https://anime-sama.tv'; "
                "if (location.host === 'www.anime-sama.to') location.href = 'https://anime-sama.to/'; })()</script>"
                "</body></html>")

    def setUp(self):
        try:
            from bs4 import BeautifulSoup
        except ImportError:
            self.skipTest("bs4 missing")
        self.ns = {"re": re, "BeautifulSoup": BeautifulSoup}
        for name in ("_host", "_domain_works", "_announced_domains"):
            i = SRC.index(f"def {name}")
            exec(SRC[i:SRC.index("\ndef ", i + 5)], self.ns)

    def test_the_transfer_page_names_the_new_address(self):
        found = self.ns["_announced_domains"]("https://anime-sama.to/transfert/", self.TRANSFER)
        self.assertEqual(found, ["https://anime-sama.to", "https://anime-sama.tv"])
        # A pivot page listing its addresses as links, as before
        links = '<a href="https://anime-sama.si/">Accéder</a><a href="https://anime-sama.si/catalogue/">x</a>'
        self.assertEqual(self.ns["_announced_domains"]("https://anime-sama.fr/", links),
                         ["https://anime-sama.fr", "https://anime-sama.si"])

    def test_a_domain_sending_to_its_transfer_page_does_not_work(self):
        class R:
            def __init__(self, url, status=200):
                self.url, self.status_code = url, status
        answers = {
            "https://anime-sama.to/catalogue/": R("https://anime-sama.to/transfert/"),
            "https://anime-sama.tv/catalogue/": R("https://anime-sama.tv/catalogue/"),
            "https://anime-sama.si/catalogue/": R("https://anime-sama.si/catalogue/", 404),
            "https://anime-sama.fr/catalogue/": R("https://autre-site.com/"),
        }
        self.ns["SESSION"] = type("S", (), {"get": staticmethod(lambda url, **kw: answers[url])})
        works = self.ns["_domain_works"]
        self.assertFalse(works("https://anime-sama.to"))
        self.assertTrue(works("https://anime-sama.tv"))
        self.assertFalse(works("https://anime-sama.si"))
        self.assertFalse(works("https://anime-sama.fr"))

    def test_no_address_written_in_the_code(self):
        # Every page is asked on the address found at start (BASE_URL), never on anime-sama.to itself
        body = SRC[SRC.index("BASE_URL   = resolve_base_url()"):]
        self.assertNotIn('"https://anime-sama.to/', body)
        self.assertNotIn('f"https://anime-sama.to', body)
        self.assertNotIn('= "https://anime-sama.to"', body)


class EditionsTest(unittest.TestCase):
    """One Piece: colour and black & white scans are versions of ONE manga, like VF / VOSTFR."""

    def setUp(self):
        import tempfile
        from pathlib import Path
        self.tmp = tempfile.TemporaryDirectory()
        self.ns = {"re": re, "Path": Path, "DOWNLOAD_DIR": Path(self.tmp.name)}
        i = SRC.index('EDITIONS = {')
        exec(SRC[i:SRC.index("\ndef _title_of", i)], self.ns)
        for name in ("_variant_title", "slugify"):
            i = SRC.index(f"def {name}")
            exec(SRC[i:SRC.index("\ndef ", i + 5)], self.ns)

    def tearDown(self):
        self.tmp.cleanup()

    NB = {"seg": "scan_noir-et-blanc", "name": "Scans (noir et blanc)", "langs": ["VF"], "edition": "NB"}

    def test_edition_of(self):
        ed = self.ns["_edition_of"]
        self.assertEqual(ed({"name": "Scans (noir et blanc)", "seg": "scan_noir-et-blanc"}), "NB")
        self.assertEqual(ed({"name": "Scans", "seg": "scan_couleur"}), "CO")
        self.assertEqual(ed({"name": "Version colorisée", "seg": "scan2"}), "CO")
        self.assertIsNone(ed({"name": "Naruto Gaiden", "seg": "scan_one_shot"}))

    def test_split_lang(self):
        sp = self.ns["_split_lang"]
        self.assertEqual(sp("VFNB"), ("VF", "NB"))
        self.assertEqual(sp("VOSTFRCO"), ("VOSTFR", "CO"))
        self.assertEqual(sp("VF"), ("VF", None))
        self.assertEqual(sp("VOSTFR"), ("VOSTFR", None))

    def test_options_one_language(self):
        opts = self.ns["_scan_options"](["VF"], [self.NB, {"seg": "scan_one_shot", "name": "Gaiden", "langs": ["VF"], "edition": None}])
        # Real One Piece page: « Scans (couleur) » = scan/vf, « Scans (noir et blanc) » = scan_noir-et-blanc/vf;
        # black & white (the weekly one) comes first, so it is the default
        self.assertEqual([(o["lang"], o["seg"], o["folder"], o["label"]) for o in opts], [
            ("VFNB", "scan_noir-et-blanc", "VF Noir et blanc", "Noir et blanc"),
            ("VF", "scan", "VF", "Couleur"),
        ])

    def test_options_two_languages(self):
        nb = {**self.NB, "langs": ["VF", "VOSTFR"]}
        labels = [o["label"] for o in self.ns["_scan_options"](["VF"], [nb])]
        self.assertEqual(labels, ["Noir et blanc · VF", "Noir et blanc · VOSTFR", "Couleur · VF"])

    def test_options_without_editions(self):
        opts = self.ns["_scan_options"](["VF", "VOSTFR"], [])
        self.assertEqual([(o["lang"], o["label"]) for o in opts], [("VF", "VF"), ("VOSTFR", "VOSTFR")])

    def test_old_id_keeps_plain_code(self):
        opts = self.ns["_scan_options"](["VF"], [self.NB], only="scan_noir-et-blanc")
        self.assertEqual([(o["lang"], o["folder"]) for o in opts], [("VF", "VF Noir et blanc")])

    def test_old_edition_folder_moves_into_the_manga(self):
        root = self.ns["DOWNLOAD_DIR"]
        old = root / "One Piece — Scans (noir et blanc)" / "VF"
        old.mkdir(parents=True)
        (old / "Chapitre 1.pdf").write_bytes(b"%PDF")
        (root / "One Piece" / "VF").mkdir(parents=True)
        self.ns["_move_old_editions"]("One Piece", [self.NB])
        self.assertTrue((root / "One Piece" / "VF Noir et blanc" / "Chapitre 1.pdf").exists())
        self.assertFalse((root / "One Piece — Scans (noir et blanc)").exists())
        self.ns["_move_old_editions"]("One Piece", [self.NB])     # nothing left to move: no error


if __name__ == "__main__":
    unittest.main()


class PageRgbTest(unittest.TestCase):
    """Scan pages of any kind become faithful 8-bit RGB before they go into the chapter PDF."""

    def setUp(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow not installed")
        self.Image = Image
        self.page_rgb = _load("page_rgb")

    def test_16_bit_greyscale_is_scaled_not_clipped(self):
        # A 16-bit page: black ink, dark grey (a coat), mid grey, white paper
        img = self.Image.new("I;16", (4, 1))
        img.putdata([0, 8000, 32768, 65535])
        self.assertEqual([p[0] for p in self.page_rgb(img).getdata()], [0, 31, 127, 255])
        # Pillow alone turns everything but the ink white: the outline-only page of the report
        self.assertEqual([p[0] for p in img.convert("RGB").getdata()], [0, 255, 255, 255])

    def test_transparent_pages_are_laid_on_white(self):
        img = self.Image.new("RGBA", (2, 1))
        img.putdata([(0, 0, 0, 255), (0, 0, 0, 0)])
        self.assertEqual(list(self.page_rgb(img).getdata()), [(0, 0, 0), (255, 255, 255)])

    def test_usual_pages_are_untouched(self):
        img = self.Image.new("L", (2, 1))
        img.putdata([10, 200])
        self.assertEqual(list(self.page_rgb(img).getdata()), [(10, 10, 10), (200, 200, 200)])
        self.assertEqual(self.page_rgb(self.Image.new("RGB", (1, 1), (1, 2, 3))).getpixel((0, 0)), (1, 2, 3))

