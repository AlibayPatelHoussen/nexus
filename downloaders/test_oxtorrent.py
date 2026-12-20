"""oxtorrent.py parsing (no network): run with python3 -m unittest discover downloaders"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import oxtorrent as ox
except ImportError as e:      # bs4 / requests missing on this machine
    ox = None
    MISSING = str(e)

ROW = """<table class="table table-hover"><tr><th>Type</th></tr>
<tr><td class="type liste-accueil-type" title="Films"><a href="/category/films"><i class="Films"></i></a></td>
<td class="liste-accueil-nom"><div class="maxi"><a href="/detail/82140" title="Inception.2010.MULTi.VFF.2160p.BluRay.HDR10.HE.AAC.5.1.x265-QTZ">Inception…</a></div></td>
<td class="liste-accueil-taille" title="Taille">4.36 GB</td><td class="sources liste-accueil-sources" title="Sources">82</td>
<td class="clients liste-accueil-clients" title="Clients">38</td><td class="compl liste-accueil-compl" title="Complétés"> 610</td>
<td class="date liste-accueil-date" title="Date"><i class="fa-regular fa-clock"></i> 8 mois</td></tr>
<tr><td class="type liste-accueil-type" title="Musiques"></td><td class="liste-accueil-nom"><a href="/detail/5" title="Album">Album</a></td></tr>
</table>"""

DETAIL = """<div id="collapseOne"><table class="table">
<tr><td>Titre:</td><td>Inception MULTI TRUEFRENCH ULTRA HD 4KLight x265 2010</td></tr>
<tr><td>Catégories:</td><td>Films</td></tr><tr><td>Poids du fichier:</td><td>4.36 GB</td></tr>
<tr><td>Seeders:</td><td>82</td></tr><tr><td>Leechers:</td><td>38</td></tr>
<tr><td>Télécharger:</td><td><a href="/get_torrents/ca7c2e"><button>Télécharger le torrent</button></a>
<a href="magnet:?xt=urn:btih:abc&tr=udp://tracker.opentrackr.org:1337/announce">Magnet Link</a></td></tr>
</table></div>
<div id="torrentsimage"><img class="img-rounded" src="https://zimage.cc/inception.jpg"></div>
<div id="torrentsdesc"><div class="maximum">Inception.2010.MULTi.VFF.2160p.BluRay.x265-QTZ</div>Dom Cobb est un voleur expérimenté.</div>"""


@unittest.skipIf(ox is None, "bs4 / requests missing")
class OxTorrent(unittest.TestCase):
    def test_results(self):
        rows = ox.parse_results(ROW)
        self.assertEqual(rows[0], {"detail": "82140", "name": "Inception.2010.MULTi.VFF.2160p.BluRay.HDR10.HE.AAC.5.1.x265-QTZ",
                                   "category": "Films", "size": "4.36 GB", "seeds": 82, "leech": 38})
        self.assertEqual([ox.kind_of(r["category"]) for r in rows], ["film", None])   # music is left out

    def test_release_names(self):
        r = ox.parse_release("Inception.2010.MULTi.VFF.2160p.BluRay.HDR10.HE.AAC.5.1.x265-QTZ")
        self.assertEqual((r["title"], r["year"], r["langs"], r["quality"], r["season"]), ("Inception", 2010, ["MULTI"], "2160p", None))
        r = ox.parse_release("The.Bear.S03.FRENCH.WEBRIP.1080p.x264")
        self.assertEqual((r["title"], r["year"], r["season"], r["langs"]), ("The Bear", None, 3, ["VF"]))
        r = ox.parse_release("[ OxTorrent.com ] Hacksaw.Ridge.2016.TRUEFRENCH.720p.BluRay.DTS.x264-EXTREME")
        self.assertEqual((r["title"], r["year"]), ("Hacksaw Ridge", 2016))
        r = ox.parse_release("1917.2019.VOSTFR.1080p.WEB")          # a year as the title
        self.assertEqual((r["title"], r["year"], r["langs"]), ("1917", 2019, ["VOSTFR"]))
        self.assertEqual(ox.kind_of("Séries"), "serie")
        r = ox.parse_release("Dune : Deuxième Partie FRENCH DVDRIP 2024")       # year after the tags
        self.assertEqual((r["title"], r["year"], r["quality"]), ("Dune : Deuxième Partie", 2024, "DVDRip"))
        r = ox.parse_release("One Piece E1180 VOSTFR 720P")
        self.assertEqual((r["title"], r["episode"], r["quality"]), ("One Piece", 1180, "720p"))
        r = ox.parse_release("One.Piece.2023.S02.MULTi.1080p.WEB")
        self.assertEqual((r["title"], r["year"], r["season"], r["episode"]), ("One Piece", 2023, 2, None))
        r = ox.parse_release("Dune.Prophecy.S01E01.FRENCH.WEBRip")
        self.assertEqual((r["season"], r["episode"], r["quality"]), (1, 1, "WEBRip"))

    def test_detail_page(self):
        d = ox.parse_detail(DETAIL)
        self.assertEqual((d["size"], d["seeds"], d["torrent"], d["poster_url"]),
                         ("4.36 GB", 82, "/get_torrents/ca7c2e", "https://zimage.cc/inception.jpg"))
        self.assertTrue(d["magnet"].startswith("magnet:?xt=urn:btih:abc"))
        self.assertEqual(d["release"], "Inception.2010.MULTi.VFF.2160p.BluRay.x265-QTZ")
        self.assertEqual(d["description"], "Dom Cobb est un voleur expérimenté.")
        self.assertEqual(ox.size_bytes("4.36 GB"), int(4.36 * 1024 ** 3))

    def test_aria2_progress(self):
        p = ox.parse_progress("[#2089b0 1.2GiB/4.3GiB(28%) CN:44 SD:12 DL:6.1MiB ETA:8m33s]")
        self.assertEqual((p["percent"], p["eta"]), (28, 513))
        self.assertAlmostEqual(p["speed"], 6.1 * 1024 ** 2)
        self.assertIsNone(ox.parse_progress("*** Download Progress Summary as of Mon ***"))

    def test_placing_a_film(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            work = Path(d) / ".part-oxtorrent-1"
            (work / "Inception.2010.MULTi").mkdir(parents=True)
            (work / "Inception.2010.MULTi" / "inception.mkv").write_bytes(b"x")
            (work / "Inception.2010.MULTi" / "sample.mkv").write_bytes(b"x")
            (work / "Inception.2010.MULTi" / "release.nfo").write_bytes(b"x")
            folder, videos = ox.place(work, "film", "Inception", 2010, d)
            self.assertEqual(folder.name, "Inception (2010)")
            self.assertEqual([v.name for v in videos], ["inception.mkv"])
            self.assertEqual(sorted(p.name for p in folder.iterdir()), ["inception.mkv"])

    def test_an_anime_joins_the_folder_already_there(self):
        """Its first episodes came from anime-sama (« One_Piece »): the torrent's go in the same folder."""
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "One_Piece" / "Saison1_—_VOSTFR").mkdir(parents=True)
            (Path(d) / "One_Piece" / "Saison1_—_VOSTFR" / "ep001.mp4").write_bytes(b"x")
            work = Path(d) / ".part-oxtorrent-2"
            (work / "One.Piece.S01E02.VOSTFR").mkdir(parents=True)
            (work / "One.Piece.S01E02.VOSTFR" / "one.piece.s01e02.mkv").write_bytes(b"x")
            folder, _ = ox.place(work, "anime", "One Piece", None, d)
            self.assertEqual(folder, Path(d) / "One_Piece")
            self.assertTrue((folder / "One.Piece.S01E02.VOSTFR" / "one.piece.s01e02.mkv").exists())
            self.assertEqual(sorted(p.name for p in Path(d).iterdir()), [".part-oxtorrent-2", "One_Piece"])

    def test_the_library_show_given_by_nexus(self):
        """Nexus found the show (same TMDB series) under a name the torrent does not tell: its folder."""
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            show = Path(d) / "Frieren (2023) [tmdbid-209867]"
            (show / "Season 01").mkdir(parents=True)
            work = Path(d) / ".part-oxtorrent-3"
            (work / "Sousou.no.Frieren.S01E05").mkdir(parents=True)
            (work / "Sousou.no.Frieren.S01E05" / "e05.mkv").write_bytes(b"x")
            folder, _ = ox.place(work, "anime", "Sousou no Frieren", None, d, None, show.name)
            self.assertEqual(folder, show)
            self.assertTrue((show / "Sousou.no.Frieren.S01E05" / "e05.mkv").exists())
            self.assertFalse((Path(d) / "Sousou no Frieren").exists())


    def test_grouping_real_releases(self):
        import json
        rows = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "testdata_oxtorrent_rows.json")))
        groups = {(g["kind"], g["title"], g["year"]): g for g in ox.group_rows(rows)}
        self.assertEqual(ox.group_key("Georgie & Mandy's First Marriage"), ox.group_key("Georgie.and.Mandys.First.Marriage".replace(".", " ")))
        gm = groups[("serie", "Georgie & Mandy's First Marriage", None)]
        s2 = next(s for s in gm["seasons"] if s["number"] == 2)
        numbers = [e["number"] for e in s2["episodes"]]
        self.assertEqual(numbers, list(range(1, 23)))                 # every episode once…
        self.assertEqual(len(next(e for e in s2["episodes"] if e["number"] == 3)["versions"]), 2)   # …with its versions
        self.assertEqual([p["label"] for p in s2["packs"]], ["Épisodes 12–22"])
        s1 = next(s for s in gm["seasons"] if s["number"] == 1)
        self.assertEqual([p["label"] for p in s1["packs"]], ["Saison complète"])
        # A film in several qualities: one card; the same release listed twice is kept once
        dune = groups[("film", "Dune", 2021)]
        self.assertEqual(len(dune["versions"]), 6)
        self.assertEqual(sorted(v["resolution"] or "" for v in dune["versions"]), ["", "", "1080p", "1080p", "2160p", "720p"])
        self.assertEqual(len(groups[("film", "Dune : Deuxième Partie", 2024)]["versions"]), 7)
        v = next(v for v in groups[("film", "Inception", 2010)]["versions"] if v["id"] == "oxtorrent:film:82140")
        self.assertEqual((v["resolution"], v["source"], v["codec"], v["language"], v["seeders"]), ("2160p", "BluRay", "x265", "MULTI", 82))
        bear = groups[("serie", "The Bear", None)]
        self.assertEqual([(s["number"], len(s["packs"][0]["versions"])) for s in bear["seasons"]], [(1, 1), (2, 2), (3, 2), (4, 2)])
        self.assertFalse(any(g["kind"] not in ("film", "serie", "anime") for g in groups.values()))   # « Vidéos » left out

    def test_language_labels(self):
        self.assertEqual(ox.analyse("Georgie.and.Mandys.First.Marriage.S02E17.FASTSUB.VOSTFR.WEBRip.x264")["language"], "VOSTFR")
        self.assertEqual(ox.analyse("Georgie.and.Mandys.First.Marriage.S02E01.SUBFRENCH.WEBRip.x264.mp4")["language_family"], "VOSTFR")
        a = ox.analyse("Georgie.And.Mandys.First.Marriage.S02e22.Final.Vostfr.Web.H264-Fw (Georgie & Mandy's First Marriage)")
        self.assertEqual((a["season"], a["episode"], a["plain_title"], a["codec"]), (2, 22, "Georgie & Mandy's First Marriage", "x264"))
        self.assertEqual(ox.analyse("Oppenheimer.2023.VFQ.720p.BluRay.x264-Slay3R")["language"], "VFQ")


CHALLENGE = (b'<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body>'
             b'<noscript>Enable JavaScript and cookies to continue</noscript>'
             b'<script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script></body></html>')

# Torrent911, which the portal showed in December 2026: another site, its results laid out as cards (no table),
# OxTorrent named nowhere — Nexus went there and found nothing, for every search
T911 = ("<html><head><title>Torrent911 - Telecharger avec Torrent911 Officiel</title></head><body><div class=\"grid\">"
        + "".join(f'<div class="card"><a href="/torrent/{n}/avatar-{n}">Avatar {n}</a></div>' for n in range(1, 13))
        + "</div></body></html>")

# oxtorrent.co without a result: its (empty) table, and the « top » torrents on the side
CO_NONE = ('<html><body><table class="table table-hover"><tbody></tbody></table><div class="sidebar">'
           + "".join(f'<a href="/torrent/{n}/top-{n}">Top {n}</a>' for n in range(1, 11)) + "</div></body></html>")


@unittest.skipIf(ox is None, "bs4 / requests missing")
class SiteRefused(unittest.TestCase):
    """oxtorrent8.cc, December 2026: Cloudflare's human check on every page, and Nexus only said « 0 résultat »"""

    @classmethod
    def setUpClass(cls):
        import http.server
        import threading

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                kind = self.path.split("/")[1]
                status, headers, body = {
                    "cf": (403, {"Server": "cloudflare", "CF-RAY": "8f1-CDG"}, CHALLENGE),
                    "down": (502, {}, b"Bad gateway"),
                    "cards": (200, {}, T911.encode()),
                    "none": (200, {}, CO_NONE.encode()),
                }.get(kind, (200, {}, ROW.encode()))
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def search(self, prefix):
        import io
        import json
        import nexus_cli
        old_env, os.environ["OXTORRENT_URL"] = os.environ.get("OXTORRENT_URL"), self.base + prefix
        old_out, nexus_cli._OUT = nexus_cli._OUT, io.StringIO()
        ox.FAILURES.clear()
        try:
            ox.json_search("avatar", 0)
            return [json.loads(line) for line in nexus_cli._OUT.getvalue().splitlines()]
        finally:
            nexus_cli._OUT = old_out
            if old_env is None:
                del os.environ["OXTORRENT_URL"]
            else:
                os.environ["OXTORRENT_URL"] = old_env

    def test_the_human_check_is_told_instead_of_no_results(self):
        lines = self.search("/cf")
        self.assertEqual([l["type"] for l in lines], ["error"])
        self.assertIn("vérification « humain » (protection Cloudflare)", lines[0]["message"])
        self.assertTrue(lines[0]["message"].startswith("OxTorrent inaccessible : 127.0.0.1:"))

    def test_a_site_down_is_told_too(self):
        lines = self.search("/down")
        self.assertEqual(lines, [{"type": "error", "message": f"OxTorrent inaccessible : 127.0.0.1:{self.server.server_port} répond HTTP 502"}])

    def test_a_search_without_results_is_no_error(self):
        self.assertEqual(self.search("/ok"), [])      # the page has Inception only
        self.assertEqual(self.search("/none"), [])    # no row, only the side's torrents

    def test_a_results_page_it_cannot_read_is_told(self):
        lines = self.search("/cards")
        self.assertEqual(lines, [{"type": "error", "message": f"OxTorrent inaccessible : 127.0.0.1:{self.server.server_port} : "
                                                                "sa page de résultats a changé, Nexus ne sait plus la lire"}])


# www.oxtorrent.co, December 2026 (what the server read): same site, but the result rows have no classes
# (the icon says the category), pages are /torrent/<n>/<name> (/torrent/<n> alone: 404), magnet only, no « Titre » row
CO_ROWS = """<table class="table table-hover"><tbody>
<tr><td><i class="Films"></i> <a href="/torrent/130579/avatar-fire-and-ash-2025-multi-ca-hdr-2160p-web-h265-slay3r"
 title="Avatar.Fire.and.Ash.2025.MULTi.CA.HDR.2160p.WEB.H265-SLAY3R">Avatar.Fire.and.Ash.2025.MULTi.CA.HDR.2160p.WEB.H265-SLAY3R</a></td>
<td>22.4 GB</td><td><img src="/static/img/up.png"> 1680</td><td><img src="/static/img/down.png"> 5612</td></tr>
<tr><td><i class="Musique"></i> <a href="/torrent/5/avatar-ost" title="Avatar OST">Avatar OST</a></td>
<td>120 MB</td><td>3</td><td>0</td></tr>
</tbody></table>"""

CO_DETAIL = """<html><head><title>Avatar.Fire.and.Ash.2025.MULTi.CA.HDR.2160p.WEB.H265-SLAY3R - OxTorrent.co</title></head><body>
<div id="contenu"><div id="collapseOne"><table class="table">
<tr><td>Après la mort de Neteyam, Jake et Neytiri affrontent leur chagrin.</td></tr>
<tr><td>Catégories:</td><td>Films</td></tr><tr><td>Sous-Catégories:</td><td>Science-Fiction</td></tr>
<tr><td>Poids du fichier:</td><td>22.4GB</td></tr><tr><td>Seeders:</td><td>1680</td></tr><tr><td>Leechers:</td><td>5612</td></tr>
<tr><td>Date d'ajout:</td><td>30/03/2026</td></tr></table></div>
<div id="torrentsimage"><img src="https://zimage.cc/uploads/screen/b37114cd.jpg" alt="Avatar.Fire.and.Ash."></div>
<a href="magnet:?xt=urn:btih:b37114cd6b736527a465f3f995a19fd4be77b2f8&tr=udp://www.torrent.eu.org:451/announce">
<img src="/static/img/download-btn.png" alt="telecharger"></a></div></body></html>"""
CO_ID = "130579-avatar-fire-and-ash-2025-multi-ca-hdr-2160p-web-h265-slay3r"


@unittest.skipIf(ox is None, "bs4 / requests missing")
class OxTorrentCo(unittest.TestCase):
    def test_rows_without_classes(self):
        rows = ox.parse_results(CO_ROWS)
        self.assertEqual(rows[0], {"detail": CO_ID, "name": "Avatar.Fire.and.Ash.2025.MULTi.CA.HDR.2160p.WEB.H265-SLAY3R",
                                   "category": "Films", "size": "22.4 GB", "seeds": 1680, "leech": 5612})
        self.assertEqual([ox.kind_of(r["category"]) for r in rows], ["film", None])   # music is left out

    def test_the_id_keeps_the_page_name(self):
        self.assertEqual(ox.detail_path(CO_ID), "/torrent/130579/avatar-fire-and-ash-2025-multi-ca-hdr-2160p-web-h265-slay3r")
        self.assertEqual(ox.detail_path("82140"), "/detail/82140")             # the portal's site
        self.assertEqual(ox.detail_id("https://www.oxtorrent.co/torrent/7/l%C3%A9on.2.0"), "7-l%C3%A9on%2E2%2E0")
        self.assertIsNone(ox.detail_id("/torrent/7"))
        self.assertEqual(ox._parse_id("oxtorrent:film:" + CO_ID), ("film", CO_ID))
        import io
        import nexus_cli
        from unittest import mock
        with self.assertRaises(SystemExit), mock.patch.object(nexus_cli, "_OUT", io.StringIO()):
            ox._parse_id("oxtorrent:film:130579/../1")

    def test_detail_page_with_a_magnet_only(self):
        d = ox.parse_detail(CO_DETAIL)
        self.assertEqual((d["title"], d["category"], d["size"], d["seeds"], d["leech"], d["torrent"], d["poster_url"]),
                         ("Avatar.Fire.and.Ash.2025.MULTi.CA.HDR.2160p.WEB.H265-SLAY3R", "Films", "22.4GB", 1680, 5612, None,
                          "https://zimage.cc/uploads/screen/b37114cd.jpg"))
        self.assertTrue(d["magnet"].startswith("magnet:?xt=urn:btih:b37114cd"))
        rel = ox.parse_release(d["release"] or d["title"])
        self.assertEqual((rel["title"], rel["year"], rel["quality"]), ("Avatar Fire and Ash", 2025, "2160p"))


def co_rows(*names, cat="Séries", start=1):
    """oxtorrent.co result rows for these release names."""
    return "".join(f'<tr><td><i class="{cat}"></i> <a href="/torrent/{start + i}/{ox.re.sub(r"[^a-z0-9]+", "-", n.lower())}" '
                   f'title="{n}">{n}</a></td><td>120 MB</td><td>{50 - i}</td><td>1</td></tr>' for i, n in enumerate(names))


@unittest.skipIf(ox is None, "bs4 / requests missing")
class OxTorrentCoSeries(unittest.TestCase):
    def test_one_card_whatever_the_years_of_the_seasons(self):
        rows = ox.parse_results("<table>" + co_rows(
            "Georgie.and.Mandys.First.Marriage.2024.S01E05.FRENCH.WEBRip.x264",
            "Georgie.and.Mandys.First.Marriage.2025.S02E09.FRENCH.WEBRip.x264",
            "Georgie.and.Mandys.First.Marriage.S02E11.FASTSUB.VOSTFR.WEBRip.x264 (Georgie & Mandy's First Marriage)",
            "Shogun.1980.S01E01.MULTi.1080p.WEB", "Shogun.2024.S01E01.MULTi.1080p.WEB") + "</table>")
        self.assertEqual({r["category"] for r in rows}, {"Séries"})
        groups = {(g["title"], g["year"]): g for g in ox.group_rows(rows)}
        self.assertEqual(sorted(groups, key=str), [("Georgie & Mandy's First Marriage", 2024), ("Shogun", 1980), ("Shogun", 2024)])
        gm = groups[("Georgie & Mandy's First Marriage", 2024)]       # before: 3 cards (2024, 2025, no year)
        self.assertEqual([(s["number"], [e["number"] for e in s["episodes"]]) for s in gm["seasons"]], [(1, [5]), (2, [9, 11])])

    def test_numbered_result_pages(self):
        import http.server
        import threading
        asked = []

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                asked.append(self.path)
                n = int(self.path.rsplit("/", 1)[1]) if "/page/" in self.path else 1
                more = f'<a href="https://www.oxtorrent.co/recherche/georgie/page/{n + 1}">{n + 1}</a>' if n < 9 else ""
                body = ("<table>" + co_rows(f"Georgie.and.Mandys.First.Marriage.S02E{n:02d}.FRENCH.WEBRip", start=n * 100)
                        + "</table>" + more).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        old = os.environ.get("OXTORRENT_URL")
        os.environ["OXTORRENT_URL"] = f"http://127.0.0.1:{srv.server_port}"
        try:
            rows = ox.search("georgie")
        finally:
            if old is None:
                del os.environ["OXTORRENT_URL"]
            else:
                os.environ["OXTORRENT_URL"] = old
        self.assertEqual(asked, ["/recherche/georgie"] + [f"/recherche/georgie/page/{n}" for n in (2, 3, 4)])   # MAX_PAGES
        self.assertEqual(sorted(ox.analyse(r["name"])["episode"] for r in rows), [1, 2, 3, 4])

    def test_next_page_link(self):
        self.assertEqual(ox.next_page('<a href="/recherche/one%20piece/page/2">2</a>', 2), "/recherche/one%20piece/page/2")
        self.assertIsNone(ox.next_page('<a href="/recherche/one%20piece/page/2">2</a>', 3))
        self.assertIsNone(ox.next_page('<a href="/recherche/avatar/51">2</a>', 2))     # the portal's site: offsets


@unittest.skipIf(ox is None, "bs4 / requests missing")
class PortalRefused(unittest.TestCase):
    """The portal shows oxtorrent8.cc (Cloudflare's human check) or Torrent911 (another site): oxtorrent.co is used
    instead, and remembered."""

    def setUp(self):
        import http.server
        import io
        import tempfile
        import threading
        import nexus_cli

        def server(routes):
            class H(http.server.BaseHTTPRequestHandler):
                def log_message(self, *a):
                    pass

                def do_GET(self):
                    status, headers, body = routes(self.path)
                    self.send_response(status)
                    for k, v in headers.items():
                        self.send_header(k, v)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
            srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            self.addCleanup(srv.server_close)
            self.addCleanup(srv.shutdown)
            return f"http://127.0.0.1:{srv.server_port}"

        self.asked = []
        self.other = server(lambda path: (200, {}, T911.encode()))
        blocked = server(lambda path: (200, {}, f'<iframe id="main-iframe" src="{self.blocked}/home"></iframe>'.encode())
                         if path == "/portal" else
                         (200, {}, f'<iframe id="main-iframe" src="{self.other}/"></iframe>'.encode())
                         if path == "/portal911" else (403, {"Server": "cloudflare", "CF-RAY": "8f1-CDG"}, CHALLENGE))
        self.blocked = blocked

        def co(path):
            self.asked.append(path)
            if path == "/":
                return 200, {}, ("<html><head><title>OxTorrent - Téléchargement de Torrent OxTorrent.co Officiel</title>"
                                 "</head><body>" + CO_ROWS + "</body></html>").encode()
            if path == "/recherche/avatar":
                return 200, {}, CO_ROWS.encode()
            if path == ox.detail_path(CO_ID):
                return 200, {}, CO_DETAIL.encode()
            return 404, {}, b"introuvable"
        self.co = server(co)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        saved = {"PORTAL": ox.PORTAL, "SITES": ox.SITES, "DEFAULT_BASE": ox.DEFAULT_BASE, "BASE_FILE": ox.BASE_FILE,
                 "DATA": ox.DATA, "tmdb_match": ox.tmdb_match}
        ox.PORTAL, ox.SITES, ox.DEFAULT_BASE, ox.tmdb_match = blocked + "/portal", [self.co], self.co, lambda *a: None
        ox.DATA = ox.Path(tmp.name)
        ox.BASE_FILE = ox.DATA / "oxtorrent.json"
        self.addCleanup(lambda: [setattr(ox, k, v) for k, v in saved.items()])
        env = os.environ.pop("OXTORRENT_URL", None)
        if env is not None:
            self.addCleanup(os.environ.__setitem__, "OXTORRENT_URL", env)
        self.out, old_out = io.StringIO(), nexus_cli._OUT
        nexus_cli._OUT = self.out
        self.addCleanup(setattr, nexus_cli, "_OUT", old_out)
        ox.FAILURES.clear()

    def lines(self):
        import json
        return [json.loads(line) for line in self.out.getvalue().splitlines()]

    def test_oxtorrent_co_is_used_and_remembered(self):
        self.assertEqual(ox.site_base(), self.co)
        self.assertIn("vérification « humain »", ox.FAILURES[0])          # the portal's address was tried first
        self.assertEqual(ox.json.loads(ox.BASE_FILE.read_text())["base"], self.co)
        self.asked.clear()
        self.assertEqual(ox.site_base(), self.co)                         # a day without asking again
        self.assertEqual(self.asked, [])

    def test_another_site_on_the_portal_is_not_used(self):
        ox.PORTAL = self.blocked + "/portal911"
        self.assertEqual(ox.site_base(), self.co)
        self.assertEqual(ox.FAILURES, [f"127.0.0.1:{self.other.rsplit(':', 1)[1]} n’est pas OxTorrent (un autre site)"])
        kept = ox.json.loads(ox.BASE_FILE.read_text())
        self.assertEqual((kept["base"], kept["oxtorrent"]), (self.co, True))

    def test_an_address_kept_before_the_pages_were_checked_is_asked_again(self):
        ox.PORTAL = self.blocked + "/portal911"
        ox.BASE_FILE.write_text(ox.json.dumps({"base": self.other, "at": ox.time.time()}))     # Torrent911, kept by an older Nexus
        self.assertEqual(ox.site_base(), self.co)
        self.assertEqual(ox.json.loads(ox.BASE_FILE.read_text())["base"], self.co)

    def test_a_result_gives_its_tmdb_id(self):
        """Nexus finds a library title among the cards by it (« Télécharger » on its page)."""
        ox.tmdb_match = lambda *a: {"id": 83533, "media_type": "movie", "title": "Avatar : De feu et de cendres",
                                    "year": 2025, "poster_url": None, "description": None}
        ox.json_search("avatar", 0)
        (res,) = self.lines()
        self.assertEqual((res["tmdb_id"], res["title"]), (83533, "Avatar : De feu et de cendres"))

    def test_search_then_details_on_oxtorrent_co(self):
        ox.json_search("avatar", 0)
        (res,) = self.lines()
        self.assertEqual((res["kind"], res["title"], res["year"]), ("film", "Avatar Fire and Ash", 2025))
        self.assertEqual(res["versions"][0]["id"], "oxtorrent:film:" + CO_ID)
        self.out.truncate(0)
        self.out.seek(0)
        ox.json_details(res["versions"][0]["id"])
        (d,) = self.lines()
        self.assertEqual((d["type"], d["title"], d["size"], d["seeds"], d["downloadable"]),
                         ("details", "Avatar Fire and Ash", "22.4GB", 1680, True))
        self.assertIn(ox.detail_path(CO_ID), self.asked)


if __name__ == "__main__":
    unittest.main()
