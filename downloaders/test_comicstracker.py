"""comicstracker.py on a local copy of comics-tracker.net's JSON and pages: no network.
Run with python3 -m unittest discover downloaders"""
import base64
import json
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import comicstracker as ct
except ImportError:      # requests missing on this machine
    ct = None


def edition(id_, title, link=None, pages=None):
    return {"id": id_, "french_title": title, "link": link, "image": f"images/{id_}.webp", "page_count": pages,
            "period_id": "x", "source_type": "edition", "issue_ids": []}


BONE = [edition(f"bone_1995_t{n}", f"Bone Tome {n}: Titre {n}", f"comics/independant/bone/Bone/Bone_1995_T{n}/", 100 + n)
        for n in (2, 1, 3)]
SCANTRAD_PAGE = """<html><body><script id="__NEXT_DATA__" type="application/json">%s</script></body></html>""" % json.dumps({
    "props": {"pageProps": {"series": [
        {"id": "absolute_batman_2026", "title": "Absolute Batman", "status": "en_cours", "image": "images/scantrad/ab7.webp",
         "issues": [{"id": "absolute_batman_2026_n7", "number": 7, "online": True, "online_at": "2026-10-13"},
                    {"id": "absolute_batman_2026_n8", "number": 8, "online": True, "online_at": "2026-12-01"},
                    {"id": "absolute_batman_2026_n9", "number": 9, "online": False, "online_at": None}]},
        {"id": "batgirl_2000", "title": "Batgirl", "status": "terminee", "image": "images/scantrad/bg.webp",
         "issues": [{"id": "batgirl_2026_n1", "number": 1, "online": True, "online_at": "2026-11-02"}]},
        {"id": "../evil", "title": "Évité", "issues": []},
    ]}}})
SEARCH = {"items": [
    {"type": "french_edition", "id": "bone_1995_t2", "french_title": "Bone Tome 2: La Grande Course", "image": "images/bone2.webp",
     "creators": ["Jeff Smith"]},
    {"type": "french_edition", "id": "big_bone_2000", "french_title": "Big Bone", "image": "images/big.webp",
     "contains": "Big Bone (1999) #1-3", "creators": ["Tom", "Jeff Smith"]},
    {"type": "french_edition", "id": "bone_1995_t1", "french_title": "Bone Tome 1: La Forêt", "image": "images/bone1.webp",
     "creators": ["Jeff Smith"]},
    {"type": "french_edition", "id": "absolute_batman_2026_n8", "french_title": "Absolute Batman #8 (Scantrad exclusif)"},
    {"type": "french_edition", "id": "BAD ID", "french_title": "Évité"},
], "total": 5, "has_more": False}
PAGE_KEYS = ["comics/scantrad/Absolute_Batman_8/P00001.jpg", "comics/scantrad/Absolute_Batman_8/P00002.jpg",
             "comics/scantrad/Absolute_Batman_8/notes.txt"]


def unb64(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)).decode()


@unittest.skipIf(ct is None, "requests is not installed")
class ComicsTracker(unittest.TestCase):

    def setUp(self):
        import http.server
        import io
        import threading
        import nexus_cli
        self.asked = []
        self.cdn_up = False
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def send(self, code, body, ctype="application/json", headers=None):
                data = body if isinstance(body, bytes) else body.encode()
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                outer.asked.append(self.path)
                u = urlparse(self.path)
                q = {k: v[0] for k, v in parse_qs(u.query).items()}
                if u.path == "/api/search":
                    return self.send(200, json.dumps(SEARCH if "bone" in q.get("q", "") or "batman" in q.get("q", "")
                                                     else {"items": [], "has_more": False}))
                if u.path == "/api/editions/by-series":
                    return self.send(200, json.dumps(BONE if q.get("seriesId") == "bone_1995" else []))
                if u.path == "/api/editions/batman_ego/data":
                    return self.send(200, json.dumps(edition("batman_ego", "Batman: Ego", "comics/collections/Batman_Ego/", 164)))
                if u.path == "/api/editions/absolute_batman_2026_n8/data":
                    return self.send(200, json.dumps(edition("absolute_batman_2026_n8", "Absolute Batman #8 (Scantrad exclusif)",
                                                             "comics/scantrad/Absolute_Batman_8/")))
                if u.path == "/scantrad":
                    return self.send(200, SCANTRAD_PAGE, "text/html; charset=utf-8")
                if u.path == "/api/r2-proxy/list":
                    if unb64(q["prefix64"]) == "comics/scantrad/Absolute_Batman_8/":
                        return self.send(200, json.dumps(PAGE_KEYS), headers={"x-pages-query": "p=x&e=1&s=sig"})
                    return self.send(200, "[]")
                if u.path == "/api/r2-proxy/image" and q.get("s") == "sig":
                    return self.send(200, b"\xff\xd8page:" + unb64(q["key64"]).encode(), "image/jpeg")
                if u.path.startswith("/cdn/") and outer.cdn_up and q.get("s") == "sig":
                    return self.send(200, b"\xff\xd8cdn:" + u.path[5:].encode(), "image/jpeg")
                return self.send(404 if not u.path.startswith("/api/r2-proxy") else 403, '{"error":"no"}')
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        base = f"http://127.0.0.1:{srv.server_port}"
        for k, v in (("SITE", base), ("IMAGES", base + "/cdn"), ("_SCANTRAD", None)):
            self.addCleanup(setattr, ct, k, getattr(ct, k))
            setattr(ct, k, v)
        ct._CDN["ok"] = True
        self.addCleanup(ct._CDN.__setitem__, "ok", True)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dest = Path(tmp.name)
        self.out, old_out = io.StringIO(), nexus_cli._OUT
        nexus_cli._OUT = self.out
        self.addCleanup(setattr, nexus_cli, "_OUT", old_out)
        self.addCleanup(setattr, ct, "JSON_MODE", ct.JSON_MODE)
        ct.JSON_MODE = True

    def lines(self):
        return [json.loads(line) for line in self.out.getvalue().splitlines()]

    # ── names ──

    def test_titles(self):
        self.assertEqual(ct.clean_title("Bone Tome 2: La Grande Course"), "Bone")
        self.assertEqual(ct.clean_title("Absolute Flash #22 (Scantrad exclusif)"), "Absolute Flash")
        self.assertEqual(ct.clean_title("Spider-Man n°1"), "Spider-Man")
        self.assertEqual(ct.clean_title("Batman: Ego"), "Batman: Ego")
        self.assertEqual(ct.subtitle("Bone Tome 2: La Grande Course"), "La Grande Course")
        self.assertIsNone(ct.subtitle("Spider-Man n°3"))
        self.assertEqual(ct.split_edition("bone_1995_t11"), ("bone_1995", "t", 11))
        self.assertEqual(ct.split_edition("batman_ego"), (None, None, None))
        self.assertEqual(ct.year_of("bone_1995"), 1995)
        self.assertEqual(ct.safe_name('A/B: "C"?'), "AB C")

    # ── search ──

    def test_search_gives_one_title_per_series_and_the_scantrad_series(self):
        ct.json_search("bone", 0)
        res = [l for l in self.lines() if l["type"] == "result"]
        by_id = {r["id"]: r for r in res}
        # Bone's two albums are one title, its whole series counted (by-series: 3 albums)
        self.assertEqual(by_id["comics:manga:bone_1995~t"]["title"], "Bone (1995)")
        self.assertIn("3 tomes", by_id["comics:manga:bone_1995~t"]["description"])
        self.assertIn("/api/image-proxy/image/images/bone1.webp", by_id["comics:manga:bone_1995~t"]["poster_url"])
        self.assertEqual(by_id["comics:manga:big_bone_2000"]["title"], "Big Bone")
        # A scantrad issue belongs to its scantrad series
        self.assertEqual(by_id["comics:manga:absolute_batman_2026~s"]["title"], "Absolute Batman (Scantrad)")
        self.assertIn("2 numéros en ligne", by_id["comics:manga:absolute_batman_2026~s"]["description"])
        self.assertTrue(all(r["source"] == "comics" and r["kind"] == "manga" and r["langs"] == ["VF"] for r in res))
        self.assertNotIn("comics:manga:BAD ID", by_id)
        # The title named like the search first
        self.assertEqual(res[0]["id"], "comics:manga:bone_1995~t")

    def test_a_scantrad_series_named_like_the_search_is_found_without_the_search(self):
        self.assertIn("comics:manga:batgirl_2000~s", [r["id"] for r in ct.search_results("batgirl")])

    # ── details ──

    def test_details_of_a_series(self):
        ct.json_details("comics:manga:bone_1995~t", str(self.dest))
        d = self.lines()[0]
        self.assertEqual((d["type"], d["title"], d["kind"]), ("details", "Bone (1995)", "manga"))
        chs = d["langs"][0]["chapters"]
        self.assertEqual([c["n"] for c in chs], [1, 2, 3])
        self.assertEqual(chs[0]["label"], "Tome 1 · Titre 1")
        self.assertEqual(chs[0]["pages"], 101)
        self.assertFalse(chs[0]["downloaded"])

    def test_details_of_a_scantrad_series_list_the_issues_online(self):
        info = ct.title_info("absolute_batman_2026", "s")
        self.assertEqual(info["title"], "Absolute Batman (Scantrad)")
        self.assertEqual([(c["n"], c["label"]) for c in info["chapters"]], [(7, "Numéro 7"), (8, "Numéro 8")])

    def test_details_of_one_album(self):
        info = ct.title_info("batman_ego", None)
        self.assertEqual((info["title"], [c["label"] for c in info["chapters"]]), ("Batman: Ego", ["One-shot"]))

    def test_the_albums_isbns_go_in_the_hint(self):
        info = {"chapters": [{"isbn": "978-2-84055-063-1"}, {"isbn": None}, {"isbn": "9782840550945"},
                             {"isbn": "9782840550631"}, {"isbn": "abc"}, {"isbn": "2840551034"}, {"isbn": "9782840551041"}]}
        self.assertEqual(ct.isbns(info), ["9782840550631", "9782840550945", "2840551034"])     # cleaned, once, 3 at most

    def test_an_id_from_elsewhere_is_refused(self):
        with self.assertRaises(SystemExit):
            ct.parse_id("comics:manga:../etc")
        self.assertEqual(self.lines()[0]["type"], "error")

    # ── download ──

    def download(self, *extra):
        args = ct.nexus_cli.parser("t").parse_args(["--json", "--download", "comics:manga:absolute_batman_2026~s",
                                                      "--dest", str(self.dest), *extra])
        return ct.json_download(args)

    def test_download_writes_a_cbz_with_the_pages_through_the_site(self):
        self.assertEqual(self.download("--chapters", "8"), 0)
        cbz = self.dest / "Absolute Batman (Scantrad)" / "VF" / "Numéro 8.cbz"
        with zipfile.ZipFile(cbz) as z:
            self.assertEqual(z.namelist(), ["0001.jpg", "0002.jpg"])          # images only, in order
            self.assertEqual(z.read("0002.jpg"), b"\xff\xd8page:comics/scantrad/Absolute_Batman_8/P00002.jpg")
        hint = json.loads((self.dest / "Absolute Batman (Scantrad)" / ".nexus.json").read_text())["comics"]
        self.assertEqual((hint["id"], hint["title"]), ("comics:manga:absolute_batman_2026~s", "Absolute Batman (Scantrad)"))
        self.assertFalse(any(p.name.startswith(".part-") for p in cbz.parent.iterdir()))     # nothing left behind
        types = [l["type"] for l in self.lines()]
        self.assertIn("item_done", types)
        self.assertEqual(self.lines()[-1], {"type": "done", "ok": 1, "failed": 0, "skipped": 0})
        # Again: already there
        self.out.truncate(0), self.out.seek(0)
        self.assertEqual(self.download("--chapters", "8"), 0)
        self.assertIn("item_skipped", [l["type"] for l in self.lines()])

    def test_the_image_host_comes_first_when_it_answers(self):
        self.cdn_up = True
        self.assertEqual(self.download("--chapters", "8"), 0)
        with zipfile.ZipFile(self.dest / "Absolute Batman (Scantrad)" / "VF" / "Numéro 8.cbz") as z:
            self.assertTrue(z.read("0001.jpg").startswith(b"\xff\xd8cdn:"))

    def test_an_issue_without_pages_fails_alone(self):
        self.assertEqual(self.download("--chapters", "7"), 2)          # its edition is unknown to the site
        self.assertEqual(self.lines()[-1]["failed"], 1)
        self.assertFalse((self.dest / "Absolute Batman (Scantrad)" / "VF" / "Numéro 7.cbz").exists())

    def test_a_folder_renamed_by_hand_is_used_again(self):
        mine = self.dest / "Mon Batman"
        mine.mkdir()
        (mine / ".nexus.json").write_text(json.dumps({"comics": {"id": "comics:manga:absolute_batman_2026~s"}}))
        self.assertEqual(ct.target_folder(self.dest, "comics:manga:absolute_batman_2026~s", "Absolute Batman (Scantrad)"), mine)
        self.assertEqual(ct.target_folder(self.dest, "comics:manga:bone_1995~t", "Bone (1995)"), self.dest / "Bone (1995)")

    # ── latest ──

    def test_latest_gives_each_scantrad_series_last_issue(self):
        ct.json_latest()
        cards = {c["id"]: c for c in self.lines()}
        self.assertEqual(cards["comics:manga:absolute_batman_2026~s"]["info"], "Numéro 8")
        self.assertEqual(cards["comics:manga:absolute_batman_2026~s"]["when"], "2026-12-01")
        self.assertIn("comics:manga:batgirl_2000~s", cards)
        self.assertEqual(len(cards), 2)


if __name__ == "__main__":
    unittest.main()
