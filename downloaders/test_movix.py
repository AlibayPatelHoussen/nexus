"""movix.py helpers (no network): run with python3 -m unittest discover downloaders"""
import os
import re
import time
import unittest

SRC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "movix.py"), encoding="utf-8").read()
ns = {"re": re, "time": time}
for name in ("_aired", "_lang_links", "_ep_langs"):
    i = SRC.index(f"def {name}")
    exec(SRC[i:SRC.index("\ndef ", i + 5)], ns)
ns["LANG_KEYS"] = eval(re.search(r"LANG_KEYS = (\{.*?\})\n", SRC).group(1))
aired, lang_links, ep_langs = ns["_aired"], ns["_lang_links"], ns["_ep_langs"]


class Aired(unittest.TestCase):
    def test_announced_episodes_are_not_out(self):
        self.assertTrue(aired({"title": "E01 - Décision qui fâche", "air_date": "2025-10-16"}))
        self.assertFalse(aired({"title": "E01 - Épisode 1", "air_date": "2099-01-01"}))
        self.assertFalse(aired({"title": "E03 - Épisode 3", "air_date": ""}))   # TMDB placeholder, no date
        self.assertTrue(aired({"title": "E03 - Le retour", "air_date": ""}))



class Languages(unittest.TestCase):
    def test_fstream_episode(self):
        ep = {"number": 1, "title": "x", "languages": {
            "VF": [], "VOSTFR": [{"url": "https://fsvid.lol/e/a", "player": "Premium"}, {"url": "https://uqload.vc/b"}],
            "VOENG": [{"url": "https://x/c"}], "Default": [{"url": "https://x/d"}]}}
        self.assertEqual(lang_links(ep), {"VF": [], "VOSTFR": ["https://fsvid.lol/e/a", "https://uqload.vc/b"]})
        self.assertEqual(ep_langs(lang_links(ep)), ["VOSTFR"])

    def test_wiflix_film_and_unknown(self):
        self.assertEqual(lang_links({"players": {"vf": ["https://a/1", "https://a/1"], "vostfr": []}}),
                         {"VF": ["https://a/1"], "VOSTFR": []})
        self.assertIsNone(ep_langs({"VF": [], "VOSTFR": []}))     # no source knows: both offered
        self.assertIsNone(ep_langs(None))


def grab(name, **env):
    """One top-level function of movix.py (async too), run with the names it needs (no playwright / network)."""
    lines = SRC.splitlines()
    start = next(i for i, l in enumerate(lines) if re.match(rf"(async )?def {name}\(", l))
    end = next((i for i in range(start + 1, len(lines)) if lines[i] and not lines[i][0].isspace()), len(lines))
    scope = {"re": re, "os": os, **env}
    for helper in ("_lang_of", "_for_lang"):
        if helper != name:
            h = next(i for i, l in enumerate(lines) if l.startswith(f"def {helper}("))
            e = next(i for i in range(h + 1, len(lines)) if lines[i] and not lines[i][0].isspace())
            exec("\n".join(lines[h:e]), scope)
    exec("\n".join(lines[start:end]), scope)
    return scope[name]


class AskedLanguageOnly(unittest.TestCase):
    """« VOSTFR » chosen, the VOSTFR players failed: movix fell back on the VF (owner, December 2026)."""
    PURSTREAM = {"sources": [{"name": "Purstream VF 1080p", "url": "https://p/vf.m3u8"},
                             {"name": "Purstream VOSTFR", "url": "https://p/vostfr.m3u8"}]}

    def test_source_names(self):
        lang_of = grab("_lang_of")
        self.assertEqual([lang_of(n) for n in ("Purstream VF", "VFF 1080p", "TRUEFRENCH", "VOSTFR", "SUBFRENCH", "VO",
                                                "link_0_uqload.net", "link_2_vf-stream.com", "MULTi", "")],
                         ["VF", "VF", "VF", "VOSTFR", "VOSTFR", "VOSTFR", None, None, None, None])
        for_lang = grab("_for_lang")
        src = [{"name": "link_0_uqload.net"}, {"name": "Purstream VF"}, {"name": "Purstream VOSTFR"}]
        self.assertEqual([x["name"] for x in for_lang(src, "VOSTFR")], ["Purstream VOSTFR"])
        self.assertEqual([x["name"] for x in for_lang(src, "VF")], ["Purstream VF", "link_0_uqload.net"])

    def test_episode_purstream(self):
        answer = {}
        url = grab("get_purstream_url", get_json=lambda *a, **k: answer, MOVIX_API="https://api")
        answer.update(self.PURSTREAM)
        self.assertEqual(url(1, 1, 1, lang="vostfr"), "https://p/vostfr.m3u8")
        self.assertEqual(url(1, 1, 1, lang="vf"), "https://p/vf.m3u8")
        answer["sources"] = self.PURSTREAM["sources"][:1]           # VF only
        self.assertIsNone(url(1, 1, 1, lang="vostfr"))               # before: the VF one
        answer["sources"] = [{"name": "Source 1", "url": "https://p/x.m3u8"}]   # says nothing: the French dub
        self.assertEqual(url(1, 1, 1, lang="vf"), "https://p/x.m3u8")
        self.assertIsNone(url(1, 1, 1, lang="vostfr"))

    def test_film(self):
        import asyncio
        tried = []

        async def embed(u, out):
            tried.append(u)
            return False
        sources = [{"name": "link_0_uqload.net", "url": "https://uqload/e"}, {"name": "Purstream VF", "url": "https://p/vf.m3u8"}]
        movie = grab("download_movie", get_movie_sources=lambda _: sources, step=lambda *_: None,
                     run_ffmpeg=lambda *a: tried.append(a[0]), download_from_embed=embed)
        asyncio.run(movie(7, "Film", "VOSTFR", "/nonexistent/out.mp4"))
        self.assertEqual(tried, [])                  # before: uqload, the VF stream, then movix's player (VF)
        asyncio.run(movie(7, "Film", "VF", "/nonexistent/out.mp4"))
        self.assertEqual(tried, ["https://p/vf.m3u8", "https://uqload/e", "https://movix.college/watch/movie/7"])


try:
    from playwright.async_api import async_playwright
except ImportError:          # not installed with the CI's Python
    async_playwright = None


def grab_class(name, **env):
    lines = SRC.splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith(f"class {name}"))
    end = next(i for i in range(start + 1, len(lines)) if lines[i] and not lines[i][0].isspace())
    scope = dict(env)
    exec("\n".join(lines[start:end]), scope)
    return scope[name]


@unittest.skipIf(async_playwright is None, "playwright missing")
class ApiThroughThePage(unittest.TestCase):
    """api.movix.ninja, December 2026: Cloudflare refuses scripts (403 page) and serves movix.college's page."""

    def serve(self, handler):
        import http.server
        import threading
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{srv.server_port}"

    def test_the_site_page_makes_the_calls(self):
        import asyncio
        import atexit
        import http.server
        import threading
        import urllib.error
        import urllib.request
        from concurrent.futures import ThreadPoolExecutor
        site = None

        class Site(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(b"User-agent: *")

        class Api(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                if self.headers.get("Origin") != site:          # what a script sends: refused
                    status, body = 403, b"<!DOCTYPE html><title>Attention Required! | Cloudflare</title>"
                elif self.path.startswith("/api/missing"):
                    status, body = 404, b'{"success":false}'
                else:
                    status, body = 200, ('{"path": "%s", "players": {"vostfr": ["https://voe.sx/e/1"]}}' % self.path).encode()
                self.send_response(status)
                self.send_header("Access-Control-Allow-Origin", site or "")
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
        site = self.serve(Site)
        api_base = self.serve(Api) + "/api"
        with self.assertRaises(urllib.error.HTTPError):                  # before: the script itself
            urllib.request.urlopen(api_base + "/fstream/movie/603", timeout=10)
        PageApi = grab_class("PageApi", asyncio=asyncio, threading=threading, atexit=atexit,
                             async_playwright=async_playwright, UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", print=lambda *a: None)
        api = PageApi(site)
        self.addCleanup(api.close)
        status, text = api.get(api_base + "/fstream/movie/603")
        if status is None and api.page is None:
            self.skipTest("no Chromium for Playwright here")
        self.assertEqual(status, 200)
        self.assertIn('"vostfr"', text)
        with ThreadPoolExecutor(max_workers=4) as pool:              # json_details asks several sources at once
            self.assertEqual(list(pool.map(lambda i: api.get(f"{api_base}/wiflix/movie/{i}")[0], range(6))), [200] * 6)
        self.assertEqual(api.get(api_base + "/missing/tv/1")[0], 404)


if __name__ == "__main__":
    unittest.main()
