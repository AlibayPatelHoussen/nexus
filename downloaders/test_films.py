"""films.py: pages whose announced compression is wrong (no network: a local HTTP server).
Run with python3 -m unittest discover downloaders"""
import asyncio
import gzip
import http.server
import os
import re
import sys
import threading
import time
import types
import unittest
from unittest import mock
from urllib.parse import urljoin

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nexus_cli  # noqa: E402

try:
    import requests
except ImportError:          # the script itself needs it; nothing to test without it
    requests = None
try:
    from playwright.async_api import async_playwright
except ImportError:          # not installed with the CI's Python
    async_playwright = None

SRC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "films.py"), encoding="utf-8").read()
HTML = b'<html><form action="/s"><input type="text" name="q"></form>films</html>'


class _Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        plain = "identity" in (self.headers.get("Accept-Encoding") or "")
        body, encoding = HTML, None
        if self.path == "/lying":          # « gzip » on plain HTML, whatever the client accepts
            encoding = "gzip"
        elif self.path == "/fixable":      # wrong label only when compression is accepted
            encoding = None if plain else "gzip"
        elif self.path == "/gzip":         # honest compression
            body, encoding = gzip.compress(HTML), "gzip"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        if encoding:
            self.send_header("Content-Encoding", encoding)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@unittest.skipIf(requests is None, "requests not installed")
class WrongCompressionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        i, j = SRC.index("def _decode_body"), SRC.index("\ndef slugify")
        cls.ns = {"requests": requests, "SESSION": requests.Session(), "time": time, "_public": lambda u: True,
                  "urljoin": __import__("urllib.parse").parse.urljoin}
        exec(SRC[i:j], cls.ns)
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_a_page_labelled_gzip_but_plain_is_read(self):
        with self.assertRaises(requests.exceptions.ContentDecodingError):
            requests.get(self.base + "/lying", timeout=5)      # what the owner saw
        for path in ("/lying", "/fixable", "/gzip", "/ok"):
            r = self.ns["get_page"](self.base + path)
            self.assertIsNotNone(r, path)
            self.assertEqual(r.content, HTML, path)

    def test_decode_body_tries_each_compression_then_keeps_the_bytes(self):
        decode = self.ns["_decode_body"]
        self.assertEqual(decode(gzip.compress(HTML), "gzip"), HTML)
        self.assertEqual(decode(HTML, "gzip"), HTML)


class StreamInThePageTest(unittest.TestCase):
    """The stream of a film's player, written in its page (sharecloudy, December 2026)."""

    def names(self, **env):
        ns = {"asyncio": asyncio, "os": os, "re": re, "urljoin": urljoin, "nexus_cli": nexus_cli, "async_playwright": async_playwright,
              "_ALLOW_PRIVATE": True, "FILMS_DIR": "/films", "_file_title": lambda page, title, url: page or title, "slugify": lambda t: t, "_RESULT": {},
              **{n: lambda *a: "" for n in ("ok", "err", "step", "dl", "sep")}, "print": lambda *a: None, **env}
        exec(SRC[SRC.index("_STREAM_IN_PAGE ="):SRC.index("\n# ── Main")], ns)
        return ns

    def test_what_is_read_in_a_page(self):
        def frame(url, html, size=600):
            async def content():
                if html is None:
                    raise RuntimeError("gone")
                return html

            async def element():
                async def box():
                    return {"width": size, "height": 1}
                return types.SimpleNamespace(bounding_box=box)
            return types.SimpleNamespace(url=url, content=content, frame_element=element)

        async def agent(_):
            return "Nexus-test"

        def read(*frames, **env):
            page = types.SimpleNamespace(url="https://films.example/b/1", frames=[frame(*f) for f in frames], evaluate=agent)
            return asyncio.run(self.names(**env)["_stream_in_frames"](page))
        film = ("https://films.example/b/1", "<iframe src='https://player.example/iframe/x'></iframe>")
        self.assertIsNone(read(film))
        self.assertEqual(read(film, ("https://gone.example/", None), ("https://player.example/iframe/x", 'sources: [ { file: "https://s1.player.example/f/a.m3u8", label: "HD" } ]')),
                         ("https://s1.player.example/f/a.m3u8", {"user-agent": "Nexus-test", "referer": "https://player.example/"}))
        # The player's, before an advert's
        advert = ("https://ads.example/x", "file: 'https://ads.example/spot.m3u8'", 300)
        self.assertEqual(read(film, advert, ("https://player.example/", "file: 'https://s1.example/a.m3u8'"))[0], "https://s1.example/a.m3u8")
        # As JSON writes it, relative, in an attribute
        for text, found in ((r"""{"file":"https:\/\/s1.player.example\/f\/a.m3u8?t=1"}""", "https://s1.player.example/f/a.m3u8?t=1"),
                            ("hls.loadSource('/f/a.m3u8')", "https://player.example/f/a.m3u8"), ('<video src="//cdn.example/a.m3u8?t=1&amp;u=2">', "https://cdn.example/a.m3u8?t=1&u=2")):
            self.assertEqual(read(("https://player.example/iframe/x", text))[0], found)
        # A page's script chooses the address: never one of the server's network
        with mock.patch.object(nexus_cli, "ALLOW_PRIVATE", False):
            self.assertIsNone(read(("https://player.example/", 'file: "http://127.0.0.1:3001/a.m3u8"'), _ALLOW_PRIVATE=False))

    @unittest.skipIf(async_playwright is None, "playwright missing")
    def test_a_player_that_asks_for_nothing_by_itself(self):
        pages = {"/film": b"<title>Dune (2021)</title><iframe src='/player'></iframe>", "/asks": b"<title>Dune</title><script>fetch('/f/asked.m3u8')</script>",
                 "/player": b"<script src='/gone.js'></script><script>jwplayer('p').setup({file: '/f/written.m3u8'})</script>",
                 "/away": b"<title>Titanic (1997)</title><iframe src='/moving'></iframe>", "/moving": "<meta charset=utf-8><p>Vidéo en cours de transfert...</p>".encode(),
                 "/ads": b"<title>Shrek</title><iframe src='/advert' width=120 height=60></iframe><iframe src='/slow' width=640 height=360></iframe>",
                 "/advert": b"<p>Page not found</p>", "/slow": b"<p>Loading</p><script>setTimeout(() => fetch('/f/slow.m3u' + 8), 4500)</script>"}

        class Site(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                self.send_response(200 if self.path in pages else 404)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(pages.get(self.path, b""))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base, taken = f"http://127.0.0.1:{server.server_port}", []
        ns = self.names(run_ffmpeg=lambda url, headers, cookies, referer, out: taken.append((url, headers.get("referer"), out)))
        ns["PLAYER_S"] = 2
        try:
            asyncio.run(ns["playwright_download"](base + "/film", "x"))
            asyncio.run(ns["playwright_download"](base + "/asks", "x"))
            asyncio.run(ns["playwright_download"](base + "/ads", "x"))          # an advert's words are not the player's
            t = time.monotonic()
            asyncio.run(ns["playwright_download"](base + "/away", "x"))
        except Exception as e:
            if "Executable doesn't exist" in str(e) or "playwright install" in str(e):
                self.skipTest("no Chromium for Playwright here")
            raise
        self.assertEqual(taken, [(base + "/f/written.m3u8", base + "/", "/films/Dune (2021).mp4"), (base + "/f/asked.m3u8", base + "/asks", "/films/Dune.mp4"),
                                 (base + "/f/slow.m3u8", base + "/slow", "/films/Shrek.mp4")])
        # The host has not got it: its words are told, without the minute's wait
        self.assertEqual(ns["_RESULT"]["why"], "L'hébergeur du film répond « Vidéo en cours de transfert » : réessaie plus tard, ou prends-le sur un autre site")
        self.assertLess(time.monotonic() - t, 20)
