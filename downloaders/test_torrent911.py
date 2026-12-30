"""torrent911.py (oxtorrent.py's engine with Torrent911's profile), on a local copy of its pages: no network.
Run with python3 -m unittest discover downloaders"""
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import oxtorrent as ox
    import torrent911 as t911
except ImportError:      # bs4 / requests missing on this machine
    ox = t911 = None


def card(n, slug, title, cat, sub="Science-Fiction", year="2021"):
    """One result as Torrent911 shows it (December 2026): no size, no seeds."""
    return f"""<div class="banner-byx"><li>
<div class="banner-bux">{sub} <div class="banner-bcx">({year})</div></div>
<a href="/torrent/{n}/{slug}" alt="{title}"><div class="banner-img"><img src="/pictures/{slug}.jpg" alt="{title}"></div></a>
<div class="banner-title"><a href="/torrent/{n}/{slug}" title="{title}"><div class="maxi"><span class="search-active">Dune</span> …</div></a></div>
<div class="banner-langue">FRENCH <div class="banner-qualite">{cat}</div></div></li></div>"""


def page(cards, more=""):
    return f"""<html><head><title>Recherche dune - Torrent911</title></head><body>
<fieldset><a href="/recherche/films/dune">Films</a> <a href="/recherche/series/dune">Séries TV</a></fieldset>
<table class="table table-hover"><tbody>{''.join(cards)}</tbody></table>{more}</body></html>"""


SEARCH_1 = page([
    card(84438, "dune-multi-webrip-1080p-2021", "Dune MULTI WEBRIP 1080p 2021", "FILMS"),
    card(121714, "dune-prophecy-s01e01-multi-hdtv-1080p-2024", "Dune: Prophecy S01E01 MULTI HDTV 1080p 2024", "SERIES",
         "/CATEGORY/SERIES-HD-", "2024"),
    card(5, "dune-broken-french-2020", "Dune Broken FRENCH 2020", "FILMS"),          # its page: 404
    card(7, "dune-soundtrack", "Dune Soundtrack 2021", "MUSIQUES"),                  # not for the library
], '<ul class="pagination"><li><a href="/recherche/dune/2">2</a></li></ul>')
SEARCH_2 = page([card(84437, "dune-truefrench-webrip-720p-2021", "Dune TRUEFRENCH WEBRIP 720p 2021", "FILMS")],
                '<a href="/recherche/dune/1">1</a>')


def detail(cat, size, seeds, leech, desc, picture):
    return f"""<html><head><title>Torrent911 détail</title></head><body>
<div id="collapseOne"><table class="table">
<tr><td>Télécharger:</td><td><a href="magnet:?xt=urn:btih:KFVQLGUIOKKEI53KE5VGYILSYLBKYSRQ&tr=udp://tracker.opentrackr.org:1337/announce">
<div class="downtorrent"><button>Télécharger le torrent</button></div></a></td></tr>
<tr><td>Langue:</td><td><strong>FRENCH</strong></td></tr><tr><td>Catégories:</td><td><strong>{cat}</strong></td></tr>
<tr><td>Poids du fichier:</td><td><strong>{size}</strong></td></tr>
<tr><td>Seeders:</td><td><strong><font id="retourSeeds"> {seeds} </font></strong></td></tr>
<tr><td>Leechers:</td><td><strong><font id="retourLeechers">{leech}</font></strong></td></tr></table></div>
<div id="torrentsimage"><img class="img-rounded" src="{picture}"></div>
<div class="block-detail">Description</div><div id="torrentsdesc">{desc}</div>
<div class="block-detail">Mots Clés</div><div id="torrentsdesc"><a href="/recherche/FRENCH">FRENCH</a></div></body></html>"""


PAGES = {
    "/": "<html><head><title>Torrent911 - Telecharger avec Torrent911 Officiel</title></head><body>…</body></html>",
    "/recherche/dune": SEARCH_1,
    "/recherche/dune/2": SEARCH_2,
    # Films: the release in a <strong> before the story
    "/torrent/84438/dune-multi-webrip-1080p-2021": detail(
        "Films", "10.3Go", 538, 242, "<strong>Dune.2021.MULTi.TRUEFRENCH.1080p.WEB.H264-EXTREME</strong>L'histoire de Paul Atreides.",
        "/pictures/dune-multi-webrip-1080p-2021.jpg"),
    "/torrent/84437/dune-truefrench-webrip-720p-2021": detail(
        "Films", "4.2Go", 497, 90, "<strong>Dune.2021.TRUEFRENCH.720p.WEB.H264-EXTREME</strong>L'histoire de Paul Atreides.",
        "/pictures/dune-720p.jpg"),
    # Series: the release in .maximum
    "/torrent/121714/dune-prophecy-s01e01-multi-hdtv-1080p-2024": detail(
        "Séries", "1.5Go", 744, 139, '<p></p><div class="maximum"><strong>Dune.Prophecy.S01E01.MULTi.1080p.WEB.x264-FW</strong></div>'
        "<div>Dans un futur où l'humanité a voyagé à travers la galaxie.</div>", "https://zimage.cc/uploads/screen/95c8.webp"),
}


@unittest.skipIf(ox is None, "bs4 / requests missing")
class Torrent911(unittest.TestCase):

    def setUp(self):
        import http.server
        import io
        import tempfile
        import threading
        import nexus_cli
        self.asked = []
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                outer.asked.append(self.path)
                if self.path == "/moved/":                      # the old address: sent to the new one
                    self.send_response(301)
                    self.send_header("Location", outer.base + "/")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                body = PAGES.get(self.path)
                self.send_response(200 if body else 404)
                data = (body or "introuvable").encode()
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.base = f"http://127.0.0.1:{srv.server_port}"

        # oxtorrent.py is OxTorrent's script too: its profile comes back after each test
        keep = ("SOURCE", "NAME", "URL_ENV", "PORTAL", "SITES", "DEFAULT_BASE", "BASE_FILE", "DATA", "tmdb_match")
        saved = {k: getattr(ox, k) for k in keep}
        self.addCleanup(lambda: [setattr(ox, k, v) for k, v in saved.items()])
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        ox.DATA = ox.Path(tmp.name)
        ox.use_site(**dict(t911.SITE, sites=[self.base]))
        ox.tmdb_match = lambda *a: None
        for k in ("TORRENT911_URL", "OXTORRENT_URL"):
            v = os.environ.pop(k, None)
            if v is not None:
                self.addCleanup(os.environ.__setitem__, k, v)
        self.out, old_out = io.StringIO(), nexus_cli._OUT
        nexus_cli._OUT = self.out
        self.addCleanup(setattr, nexus_cli, "_OUT", old_out)
        ox.FAILURES.clear()

    def lines(self):
        return [json.loads(line) for line in self.out.getvalue().splitlines()]

    def test_profile(self):
        self.assertEqual(t911.SITE["sites"], ["https://www.torrent911.app"])
        self.assertEqual((ox.SOURCE, ox.NAME, ox.URL_ENV, ox.PORTAL), ("torrent911", "Torrent911", "TORRENT911_URL", None))
        self.assertEqual(ox.BASE_FILE.name, "torrent911.json")
        self.assertEqual(ox._parse_id("torrent911:film:84438-dune-2021"), ("film", "84438-dune-2021"))

    def test_cards(self):
        rows = ox.parse_results(SEARCH_1)
        self.assertEqual([(r["detail"], r["category"], r["size"], r["card"]) for r in rows[:2]], [
            ("84438-dune-multi-webrip-1080p-2021", "FILMS", "", True),
            ("121714-dune-prophecy-s01e01-multi-hdtv-1080p-2024", "SERIES", "", True)])
        self.assertEqual(rows[0]["name"], "Dune MULTI WEBRIP 1080p 2021")
        self.assertEqual(len(rows), 4)

    def test_next_page(self):
        self.assertEqual(ox.next_page(SEARCH_1, 2, "/recherche/dune"), "/recherche/dune/2")
        self.assertIsNone(ox.next_page(SEARCH_2, 3, "/recherche/dune"))
        self.assertEqual(ox.next_page('<a href="/recherche/one%20piece/3">3</a>', 3, "/recherche/one%20piece"), "/recherche/one%20piece/3")
        # a search for « 2 »: the « Films » link of that search is no page 2
        self.assertIsNone(ox.next_page('<a href="/recherche/films/2">Films</a>', 2, "/recherche/2"))

    def test_detail_pages(self):
        film = ox.parse_detail(PAGES["/torrent/84438/dune-multi-webrip-1080p-2021"])
        self.assertEqual((film["release"], film["size"], film["seeds"], film["category"]),
                         ("Dune.2021.MULTi.TRUEFRENCH.1080p.WEB.H264-EXTREME", "10.3Go", 538, "Films"))
        self.assertEqual(film["description"], "L'histoire de Paul Atreides.")
        self.assertTrue(film["magnet"].startswith("magnet:?xt=urn:btih:KFVQ"))
        ep = ox.parse_detail(PAGES["/torrent/121714/dune-prophecy-s01e01-multi-hdtv-1080p-2024"])
        self.assertEqual(ep["release"], "Dune.Prophecy.S01E01.MULTi.1080p.WEB.x264-FW")

    def test_site_is_kept_a_day(self):
        self.assertEqual(ox.site_base(), self.base)
        self.assertEqual(json.loads(ox.BASE_FILE.read_text())["torrent911"], True)
        self.asked.clear()
        self.assertEqual(ox.site_base(), self.base)
        self.assertEqual(self.asked, [])

    def test_a_redirect_to_a_new_domain_is_followed(self):
        ox.SITES = ["http://localhost:" + self.base.rsplit(":", 1)[1] + "/moved"]     # another host, sent to 127.0.0.1
        self.assertEqual(ox.site_base(), self.base)
        self.assertEqual(json.loads(ox.BASE_FILE.read_text())["base"], self.base)

    def test_search_reads_the_pages_of_the_cards(self):
        ox.json_search("dune", 0)
        res = {r["id"]: r for r in self.lines()}
        self.assertEqual(set(res), {"torrent911:group:film:dune-2021", "torrent911:group:serie:dune-prophecy-2024"})
        film = res["torrent911:group:film:dune-2021"]
        self.assertEqual((film["source"], film["kind"], film["title"], film["year"]), ("torrent911", "film", "Dune", 2021))
        # both pages of results, sorted by seeds; the release's own name says MULTI (the card said nothing more)
        self.assertEqual([(v["id"], v["release"], v["resolution"], v["language"], v["size"], v["seeders"]) for v in film["versions"]], [
            ("torrent911:film:84438-dune-multi-webrip-1080p-2021", "Dune.2021.MULTi.TRUEFRENCH.1080p.WEB.H264-EXTREME", "1080p", "MULTI", "10.3Go", 538),
            ("torrent911:film:84437-dune-truefrench-webrip-720p-2021", "Dune.2021.TRUEFRENCH.720p.WEB.H264-EXTREME", "720p", "TRUEFRENCH", "4.2Go", 497)])
        self.assertEqual(film["versions"][0]["size_bytes"], int(10.3 * 1024 ** 3))
        (season,) = res["torrent911:group:serie:dune-prophecy-2024"]["seasons"]
        self.assertEqual([(e["number"], e["versions"][0]["language"]) for e in season["episodes"]], [(1, "MULTI")])
        # the page that answers 404 leaves its card out; the music card's page is never read
        self.assertIn("/torrent/5/dune-broken-french-2020", self.asked)
        self.assertNotIn("/torrent/7/dune-soundtrack", self.asked)

    def test_cards_past_the_limit_are_left_out(self):
        old, ox.DETAIL_LIMIT = ox.DETAIL_LIMIT, 1
        self.addCleanup(setattr, ox, "DETAIL_LIMIT", old)
        rows = ox.search("dune")
        self.assertEqual([r["detail"] for r in rows], ["84438-dune-multi-webrip-1080p-2021"])

    def test_a_question_the_site_can_answer(self):
        """An apostrophe, a slash or dots: Torrent911 has no page for them (404, and Nexus said « inaccessible »)."""
        swat = card(9, "s-w-a-t-s08e01-french-2024", "S.W.A.T. S08E01 FRENCH 2024", "SERIES")
        other = card(10, "the-further-adventures-2024", "The Further Mis Adventures of Cliff Booth 2024", "FILMS")
        with mock.patch.dict(PAGES, {"/recherche/L%20%C3%A9t%C3%A9%20de%20Dune": SEARCH_2, "/recherche/SWAT": page([other, swat]),
                                     "/recherche/x%20y": page([other, card(11, "x-y-2024", "X/Y 2024", "FILMS")])}), \
                mock.patch.object(ox, "fill_cards", lambda rows: rows):
            self.assertEqual(ox.search(" L'été de « Dune » ?! "), [])
            self.assertFalse(ox.SEARCH["failed"])
            self.assertEqual([r["detail"] for r in ox.search("S.W.A.T.")], ["9-s-w-a-t-s08e01-french-2024"])
            self.assertEqual([r["detail"] for r in ox.search("x/y")], ["11-x-y-2024"])
            for query, path in (("x" * 80, "x" * 49), ("Le Seigneur des anneaux : Le Retour du roi (version longue)", "Le%20Seigneur%20des%20anneaux%20Le%20Retour%20du%20roi%20version"),
                                ("a" * 24 + " " + "b" * 24 + " c", "a" * 24 + "%20" + "b" * 24)):
                self.asked.clear()
                self.assertEqual(ox.search(query), [])
                self.assertEqual(self.asked[0], "/recherche/" + path)

    def test_initials(self):
        for text, said in (("S.W.A.T.", "SWAT "), ("E.T. l'extra-terrestre", "ET  l'extra-terrestre"), ("S.W.A.T.S08E01.FRENCH", "SWAT S08E01.FRENCH"),
                           ("Dune.2021.MULTi.DDP5.1.H.264", "Dune.2021.MULTi.DDP5.1.H.264"), ("Dr. Who", "Dr. Who")):
            self.assertEqual(ox._initials(text), said)

    def test_the_longest_word_when_the_page_has_only_the_others(self):
        """The site gives what has one of the words, the newest first: the film asked for may be far behind."""
        prophecy = card(121714, "dune-prophecy-s01e01-multi-hdtv-1080p-2024", "Dune: Prophecy S01E01 MULTI HDTV 1080p 2024", "SERIES")
        with mock.patch.dict(PAGES, {"/recherche/Dune%20Prophecy": SEARCH_2, "/recherche/prophecy": page([prophecy])}):
            self.assertEqual([r["detail"] for r in ox.search("Dune : Prophecy")], ["121714-dune-prophecy-s01e01-multi-hdtv-1080p-2024"])
        # Not there either, or that second page cannot be read: no result, not a site that is down
        with mock.patch.dict(PAGES, {"/recherche/Dune%20Prophecy": SEARCH_2}):
            self.assertEqual(ox.search("Dune : Prophecy"), [])
            self.assertFalse(ox.SEARCH["failed"])

    def test_details_give_a_full_picture_address(self):
        ox.json_details("torrent911:film:84438-dune-multi-webrip-1080p-2021")
        (d,) = self.lines()
        self.assertEqual(d["poster_url"], self.base + "/pictures/dune-multi-webrip-1080p-2021.jpg")
        self.assertEqual((d["release"], d["langs"], d["quality"], d["downloadable"]),
                         ("Dune.2021.MULTi.TRUEFRENCH.1080p.WEB.H264-EXTREME", ["MULTI"], "1080p", True))

    def test_an_oxtorrent_id_is_not_torrent911s(self):
        with self.assertRaises(SystemExit):
            ox._parse_id("oxtorrent:film:84438")
        self.assertIn("Identifiant invalide", self.out.getvalue())

    def test_unreachable_names_the_site(self):
        ox.FAILURES.append("www.torrent911.app répond HTTP 502")
        self.assertEqual(ox.unreachable(), "Torrent911 inaccessible : www.torrent911.app répond HTTP 502")


if __name__ == "__main__":
    unittest.main()
