"""movix.py helpers (no network): run with python3 -m unittest discover downloaders"""
import json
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
                     run_ffmpeg=lambda *a: tried.append(a[0]), download_from_embed=embed, MOVIX_SITE="https://movix.ninja")
        asyncio.run(movie(7, "Film", "VOSTFR", "/nonexistent/out.mp4"))
        self.assertEqual(tried, [])                  # before: uqload, the VF stream, then movix's player (VF)
        asyncio.run(movie(7, "Film", "VF", "/nonexistent/out.mp4"))
        self.assertEqual(tried, ["https://p/vf.m3u8", "https://uqload/e", "https://movix.ninja/watch/movie/7"])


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
    """api.movix.ninja, December 2026: Cloudflare refuses scripts (403 page) and serves movix's page."""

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



class FrenchSubtitles(unittest.TestCase):
    """VOSTFR without a VOSTFR player: the VO with subs.wing.st's French subtitles (what movix's site shows)."""

    @staticmethod
    def srt(n, last_end, enc="utf-8"):
        step = last_end / n
        t = lambda x: f"{int(x) // 3600:02d}:{int(x) // 60 % 60:02d}:{int(x) % 60:02d},000"
        cues = [f"{i + 1}\r\n{t(i * step)} --> {t((i + 1) * step)}\r\nRéplique {i + 1}\r\n" for i in range(n)]
        return "\r\n".join(cues).encode(enc)

    def helpers(self, files, asked):
        class Res:
            def __init__(self, body, status=200):
                self.content, self.status_code = body, status

            def json(self):
                return json.loads(self.content)

        def fetch(url, **kw):
            asked.append((url, kw.get("params")))
            if url == "https://subs.wing.st/subtitles":
                return Res(json.dumps({"total": len(files), "subtitles": [f for f, _ in files]}).encode())
            body = next((b for f, b in files if f["url"] == url), None)
            return Res(body or b"not found", 200 if body else 404)
        env = {"SUBS_API": "https://subs.wing.st/subtitles", "SUBS_HOST": "https://subs.wing.st/", "UA": "ua", "requests": None}
        for name in ("_srt_text", "_srt_end"):
            env[name] = grab(name, **env, SRT_TIMES=re.compile(r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})"))
        return grab("french_subtitles", **env), fetch

    def test_the_french_file_of_the_same_cut(self):
        entry = lambda n, lang="fr", host="https://subs.wing.st/sub/": {"url": f"{host}{n}", "language": lang, "type": "srt"}
        files = [
            (entry("en", "en"), self.srt(40, 7600)),
            (entry("short"), self.srt(40, 4000)),             # another cut (or another film)
            (entry("long"), self.srt(40, 8300)),              # ends after the video: a longer cut
            (entry("other-host", host="https://evil.example/"), self.srt(40, 7500)),
            (entry("broken"), b"<html>oops</html>"),
            (entry("good"), self.srt(40, 7500, "cp1252")),    # Windows-1252, the right one
        ]
        asked = []
        french_subtitles, fetch = self.helpers(files, asked)
        text = french_subtitles(603, duration=8160, fetch=fetch)
        self.assertIn("Réplique 40", text)
        self.assertIn("02:05:00,000", text)                     # the one ending at 7500 s
        self.assertEqual(asked[0][1], {"type": "movie", "tmdb": 603})
        self.assertNotIn("https://evil.example/other-host", [u for u, _ in asked])
        self.assertNotIn("https://subs.wing.st/sub/en", [u for u, _ in asked])

    def test_episode_and_nothing(self):
        asked = []
        french_subtitles, fetch = self.helpers([], asked)
        self.assertIsNone(french_subtitles(1396, 1, 2, fetch=fetch))
        self.assertEqual(asked[0][1], {"type": "tv", "tmdb": 1396, "season": 1, "episode": 2})

    def test_file_name(self):
        f = grab("subtitles_file")
        self.assertEqual(f("/media/films/VOSTFR/matrix_1999.mp4"), "/media/films/VOSTFR/matrix_1999.fr.default.srt")



def vo_scope(**env):
    """movix.py's « VOSTFR from the VO » section, with what it uses (no playwright / network)."""
    import asyncio
    import html
    from urllib.parse import urljoin, urlparse
    import nexus_cli
    start = SRC.index("# ── VOSTFR from the VO")
    end = SRC.index("_CURRENT_ITEM = ")
    import shutil
    import subprocess
    scope = {"re": re, "os": os, "html": html, "time": time, "asyncio": asyncio, "json": json, "urljoin": urljoin,
             "urlparse": urlparse, "nexus_cli": nexus_cli, "requests": None, "UA": "ua", "MOVIX_SITE": "https://movix.ninja",
             "async_playwright": async_playwright, "step": lambda *a: None, "french_subtitles": lambda *a, **k: None,
             "shutil": shutil, "subprocess": subprocess, "subtitles_file": grab("subtitles_file"), "_ALLOW_PRIVATE": False}
    for name in ("_srt_text", "_srt_end"):
        scope[name] = grab(name, SRT_TIMES=re.compile(r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})"))
    exec(SRC[start:end], scope)
    scope.update(env)
    return scope


# The Dark Knight on Vodix (owner's server, December 2026), shortened
MASTER = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFF [DTS-HD MA 5.1]",LANGUAGE="fre",DEFAULT=YES,AUTOSELECT=YES,URI="stream-1.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VO Anglaise [DTS-HD MA 5.1]",LANGUAGE="eng",DEFAULT=NO,AUTOSELECT=NO,URI="stream-2.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=30362644,AVERAGE-BANDWIDTH=6536271,CODECS="hvc1.2.4.L150.90,mp4a.40.2",RESOLUTION=3840x2160,VIDEO-RANGE=PQ,AUDIO="group_audio"
stream-0.m3u8
"""
BASE = "https://vodix.top/media/9ph/e1f/tok/index.m3u8?v=0"


def vtt(n, lang="Réplique"):
    cues = [f"{i + 1}\n00:{i // 60:02d}:{i % 60:02d}.500 --> 00:{i // 60:02d}:{i % 60:02d}.900 line:85%\n<v Joker>{lang} {i + 1}</v> &amp; <i>moi</i>"
            for i in range(n)]
    return "WEBVTT\n\nNOTE made by Vodix\n\n" + "\n\n".join(cues) + "\n"


class Res:
    def __init__(self, body, status=200, url=""):
        self.content = body if isinstance(body, bytes) else body.encode()
        self.status_code, self.url = status, url
        self.text = self.content.decode("utf-8", "replace")

    def json(self):
        return json.loads(self.content)


class VostfrFromTheVo(unittest.TestCase):
    """The Dark Knight, December 2026: no VOSTFR player anywhere; movix plays it in VO with French
    subtitles. Vodix's « MULTi » stream has the English audio next to the French one, and French text."""

    def test_the_original_audio_track(self):
        sc = vo_scope()
        video, audio, code = sc["vo_tracks"](MASTER, BASE, "en")
        self.assertEqual(video, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8")
        self.assertEqual(audio, "https://vodix.top/media/9ph/e1f/tok/stream-2.m3u8")
        self.assertEqual(code, "eng")
        self.assertEqual(sc["vo_tracks"](MASTER, BASE)[1:], (audio, "eng"))          # language unknown: « VO … »
        self.assertIsNone(sc["vo_tracks"](MASTER, BASE, "ja"))                        # an English dub is no VO
        self.assertIsNone(sc["vo_tracks"](MASTER, BASE, "fr"))                        # French film
        self.assertIsNone(sc["vo_tracks"](MASTER.replace('LANGUAGE="eng"', 'LANGUAGE="fr"'), BASE, "en"))
        jp = MASTER.replace('NAME="VO Anglaise [DTS-HD MA 5.1]",LANGUAGE="eng"', 'NAME="Japonais",LANGUAGE="ja"')
        self.assertEqual(sc["vo_tracks"](jp, BASE, "ja")[2], "jpn")
        self.assertIsNone(sc["vo_tracks"]("#EXTM3U\n#EXTINF:6,\na.ts\n", BASE, "en"))   # no variants

    def test_webvtt_to_subrip(self):
        sc = vo_scope()
        srt = sc["vtt_to_srt"]("﻿" + vtt(12))
        self.assertTrue(srt.startswith("1\n00:00:00,500 --> 00:00:00,900\nRéplique 1 & <i>moi</i>\n"))
        self.assertIn("12\n00:00:11,500 --> 00:00:11,900\nRéplique 12", srt)
        self.assertNotIn("NOTE", srt)
        self.assertNotIn("line:", srt)
        self.assertIsNone(sc["vtt_to_srt"](vtt(3)))                 # a few lines: not a film's subtitles
        self.assertIn("01:02:03,004 --> 01:02:05,000", sc["vtt_to_srt"]("WEBVTT\n\n" + "\n\n".join(
            "01:02:03.004 --> 01:02:05.000\nx" for _ in range(10))))

    def test_vodix_french_text_subtitles(self):
        sc = vo_scope()
        files = {
            "https://vodix.top/media/9ph/e1f/tok/subtitles.json": json.dumps([
                {"label": "VFF Forced", "language": "fre", "format": "bitmap", "url": "sub-0.json", "forced": True, "default": True},
                {"label": "VFF Full", "language": "fre", "format": "bitmap", "url": "sub-1.json", "forced": False},
                {"label": "VFF Forced (texte)", "language": "fre", "format": "text", "url": "sub-4.vtt", "forced": True},
                {"label": "Ailleurs", "language": "fre", "format": "text", "url": "http://127.0.0.1/x.vtt"},
                {"label": "VFF Full (texte)", "language": "fre", "format": "text", "url": "sub-2.vtt", "forced": False},
                {"label": "VO Anglaise", "language": "eng", "format": "text", "url": "sub-3.vtt", "forced": False}]),
            "https://vodix.top/media/9ph/e1f/tok/sub-2.vtt": vtt(40),
        }
        asked = []

        def fetch(url, **kw):
            asked.append(url)
            return Res(files[url]) if url in files else Res("no", 404)
        srt = sc["vodix_french_subtitles"](BASE, fetch)
        self.assertIn("40\n00:00:39,500 --> 00:00:39,900\nRéplique 40", srt)
        self.assertEqual(asked, ["https://vodix.top/media/9ph/e1f/tok/subtitles.json", "https://vodix.top/media/9ph/e1f/tok/sub-2.vtt"])
        self.assertIsNone(sc["vodix_french_subtitles"]("https://vodix.top/media/other/index.m3u8", fetch))

    def flow(self, streams, files, subs_site=None):
        import asyncio
        import tempfile
        d = tempfile.mkdtemp()
        self.addCleanup(lambda: __import__("shutil").rmtree(d, ignore_errors=True))
        calls = []

        class Cli:
            _hls_attrs = staticmethod(__import__("nexus_cli")._hls_attrs)

            @staticmethod
            def ffmpeg_download(url, part, item, headers, more_inputs=(), output_args=()):
                calls.append((url, list(more_inputs), list(output_args), headers, item))
                with open(part, "wb") as f:
                    f.write(b"film")
                return True

        async def streams_of(url):
            calls.append(("page", url))
            return streams
        wing = []
        sc = vo_scope(vodix_streams=streams_of, nexus_cli=Cli,
                      french_subtitles=lambda *a, **k: wing.append((a, k)) or subs_site)
        part, subs = os.path.join(d, ".part-tdk.mp4"), os.path.join(d, "tdk.fr.default.srt")
        fetch = lambda url, **kw: Res(files[url], url=url) if url in files else Res("no", 404, url)
        why = asyncio.run(sc["vo_with_subtitles"]("https://movix.ninja/watch/movie/155", part, subs, "en",
                                                  (155, None, None), "The Dark Knight (2008)", fetch))
        return why, calls, part, subs, wing

    def test_download_the_vo_and_its_subtitles(self):
        files = {BASE: MASTER, "https://vodix.top/media/9ph/e1f/tok/subtitles.json":
                 json.dumps([{"label": "VFF Full (texte)", "language": "fre", "format": "text", "url": "sub-2.vtt"}]),
                 "https://vodix.top/media/9ph/e1f/tok/sub-2.vtt": vtt(30)}
        why, calls, part, subs, wing = self.flow([BASE], files)
        self.assertIsNone(why)
        self.assertEqual(calls[0], ("page", "https://movix.ninja/watch/movie/155"))
        url, more, args, headers, item = calls[1]
        self.assertEqual(url, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8")
        self.assertEqual(more, ["https://vodix.top/media/9ph/e1f/tok/stream-2.m3u8"])     # English, not the VFF
        self.assertEqual(args, ["-map", "0:v:0", "-map", "1:a:0", "-metadata:s:a:0", "language=eng"])
        self.assertIn("Referer: https://movix.ninja/\r\n", headers)
        self.assertEqual(item, "The Dark Knight (2008)")
        with open(subs, encoding="utf-8") as f:
            self.assertIn("Réplique 30", f.read())
        self.assertEqual(wing, [])

    def test_subs_wing_st_when_vodix_has_no_text(self):
        files = {BASE: MASTER, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8": "#EXTM3U\n#EXTINF:6.0,\na\n#EXTINF:4.5,\nb\n"}
        why, calls, part, subs, wing = self.flow([BASE], files, subs_site="1\n00:00:01,000 --> 00:00:02,000\nSalut\n")
        self.assertIsNone(why)
        self.assertEqual(wing, [((155, None, None), {"duration": 10.5})])
        with open(subs, encoding="utf-8") as f:
            self.assertIn("Salut", f.read())

    def test_why_nothing(self):
        why, calls, part, subs, _ = self.flow([], {})
        self.assertEqual(why, "Pas de VOSTFR sur movix, ni de VO avec des sous-titres français")
        why, calls, part, subs, _ = self.flow([BASE], {BASE: MASTER})          # VO, no French subtitles anywhere
        self.assertEqual(why, "VO sur movix, mais sans sous-titres français")
        self.assertEqual(len(calls), 1)                                         # nothing downloaded
        self.assertFalse(os.path.exists(subs))


@unittest.skipIf(async_playwright is None, "playwright missing")
class VodixThroughThePage(unittest.TestCase):
    """movix's page asks Vodix for the stream (after its own calculation): Nexus reads the answer."""

    def serve(self, vodix_sources):
        import http.server
        import threading

        class Site(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def reply(self, body, ctype="application/json"):
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.end_headers()
                self.wfile.write(body.encode())

            def do_GET(self):
                if self.path.startswith("/watch/"):
                    self.reply("""<html><body><script>
                      fetch('/api/vodix/movie/155').then(r => r.json()).then(d => d.sources.length && setTimeout(() =>
                        fetch('/e/9ph3232nlwxl/source', {method: 'POST', body: '{"nonce":"1"}'}), 800))
                    </script></body></html>""", "text/html")
                else:
                    self.reply(json.dumps({"success": True, "sources": vodix_sources}))

            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                self.reply('{"url": "/media/9ph3232nlwxl/e1f/tok/index.m3u8?v=0"}')
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{srv.server_port}"

    def run_page(self, sources):
        import asyncio
        site = self.serve(sources)
        sc = vo_scope(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", _stream_ok=lambda u: u.startswith(site))
        t = time.monotonic()
        try:
            found = asyncio.run(sc["vodix_streams"](site + "/watch/movie/155", wait_s=20))
        except Exception as e:
            if "Executable doesn't exist" in str(e) or "playwright install" in str(e):
                self.skipTest("no Chromium for Playwright here")
            raise
        return site, found, time.monotonic() - t

    def test_the_stream_the_page_asked_for(self):
        site, found, _ = self.run_page([{"code": "9ph3232nlwxl", "quality": "2160p", "language": "MULTi"}])
        self.assertEqual(found, [site + "/media/9ph3232nlwxl/e1f/tok/index.m3u8?v=0"])

    def test_nothing_on_vodix_is_known_at_once(self):
        _, found, took = self.run_page([])
        self.assertEqual(found, [])
        self.assertLess(took, 12)


class OneFilePerFilm(unittest.TestCase):
    """A film asked in VF when its VOSTFR is there (or the other way round): one file with both sounds."""

    def setUp(self):
        import tempfile
        self.d = tempfile.mkdtemp()
        self.addCleanup(lambda: __import__("shutil").rmtree(self.d, ignore_errors=True))

    def touch(self, rel, body=b"x"):
        p = os.path.join(self.d, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f:
            f.write(body)
        return p

    def test_the_tracks_of_a_master(self):
        t = vo_scope()["master_tracks"](MASTER, BASE, "en")
        self.assertEqual(t["fr"], ("https://vodix.top/media/9ph/e1f/tok/stream-1.m3u8", "fre"))
        self.assertEqual(t["vo"], ("https://vodix.top/media/9ph/e1f/tok/stream-2.m3u8", "eng"))
        self.assertEqual((t["width"], t["height"], t["codec"], t["bandwidth"]), (3840, 2160, "hevc", 30362644))
        quebec = MASTER.replace('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFF',
                                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFQ",LANGUAGE="fre",URI="q.m3u8"\n'
                                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFF')
        self.assertTrue(vo_scope()["master_tracks"](quebec, BASE, "en")["fr"][0].endswith("stream-1.m3u8"))   # France's dub first

    def test_the_film_files_there(self):
        sc = vo_scope()
        legacy = self.touch("VF/the_dark_knight_2008.mp4")
        renamed = self.touch("The Dark Knight (2008) [tmdbid-155]/The Dark Knight (2008).mp4")
        hinted = self.touch("VOSTFR/batman_2.mp4")
        with open(os.path.join(self.d, "VOSTFR", ".batman_2.mp4.nexus.json"), "w") as f:
            json.dump({"source": "movix", "tmdb_id": 155, "lang": "VOSTFR"}, f)
        self.touch("Heat (1995) [tmdbid-949]/Heat (1995).mp4")
        self.touch("The Dark Knight (2008) [tmdbid-155]/.part-The Dark Knight (2008).mp4")
        self.touch("The Dark Knight (2008) [tmdbid-155]/The Dark Knight (2008).fr.srt")
        found = sc["film_files"](self.d, 155, [legacy, os.path.join(self.d, "VOSTFR", "the_dark_knight_2008.mp4")])
        self.assertEqual(sorted(found), sorted([legacy, renamed, hinted]))

    def test_what_a_file_holds(self):
        sc = vo_scope()
        versions = sc["film_versions"]
        vo = self.touch("Film (2008) [tmdbid-1]/Film (2008).mp4")
        self.assertEqual(versions(vo, {"audio": ["eng"]}), {"VF": False, "VOSTFR": False, "vo": True})   # VO, no subtitles
        self.touch("Film (2008) [tmdbid-1]/Film (2008).fr.default.srt")
        self.touch("Film (2008) [tmdbid-1]/Film (2008).fr.forced.srt")
        self.assertEqual(versions(vo, {"audio": ["eng"]}), {"VF": False, "VOSTFR": True, "vo": True})
        self.assertEqual(versions(vo, {"audio": ["fre", "eng"]}), {"VF": True, "VOSTFR": True, "vo": True})
        self.assertEqual(sc["french_sidecars"](vo), [os.path.join(self.d, "Film (2008) [tmdbid-1]", "Film (2008).fr.default.srt")])
        # No language in the file: its name, the language the download asked, else French
        self.assertEqual(versions(self.touch("VOSTFR/film_2008.mp4"), {"audio": [None]}), {"VF": False, "VOSTFR": True, "vo": True})
        self.assertEqual(versions(self.touch("VF/film_2008.mp4"), {"audio": [None]}), {"VF": True, "VOSTFR": False, "vo": False})
        self.assertEqual(versions(self.touch("x/Film (2008).mp4"), {"audio": []})["VF"], True)
        hinted = self.touch("y/Film (2008).mp4")
        with open(os.path.join(self.d, "y", ".Film (2008).mp4.nexus.json"), "w") as f:
            json.dump({"tmdb_id": 1, "lang": "VOSTFR"}, f)
        self.assertEqual(versions(hinted, {"audio": [None]}), {"VF": False, "VOSTFR": True, "vo": True})
        self.assertEqual(versions(self.touch("z/Film.2008.MULTi.mkv"), {"audio": [None, None]})["VF"], True)
        self.assertEqual(sc["plain_subtitles"]("/f/Film (2008).fr.default.srt"), "/f/Film (2008).fr.srt")
        self.assertEqual(sc["_iso3"]("fra"), "fre")
        self.assertEqual(sc["_iso3"]("en"), "eng")
        self.assertIsNone(sc["_iso3"]("und"))

    def flow(self, existing, info, lang, streams=(BASE,), files=None, subs_site=None):
        import asyncio
        calls = []
        formats = self.formats = []

        class Cli:
            _hls_attrs = staticmethod(__import__("nexus_cli")._hls_attrs)
            part_path = staticmethod(__import__("nexus_cli").part_path)

            @staticmethod
            def ffmpeg_download(url, part, item, headers, more_inputs=(), output_args=(), fmt="mp4"):
                calls.append((url, list(more_inputs), list(output_args)))
                formats.append(fmt)
                with open(part, "wb") as f:
                    f.write(b"both")
                return True

        async def streams_of(url):
            return list(streams)
        wing = []
        files = files if files is not None else {
            BASE: MASTER, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8": "#EXTM3U\n" + "#EXTINF:6.0,\ns\n" * 1522,
            "https://vodix.top/media/9ph/e1f/tok/subtitles.json":
                json.dumps([{"label": "VFF Full (texte)", "language": "fre", "format": "text", "url": "sub-2.vtt"}]),
            "https://vodix.top/media/9ph/e1f/tok/sub-2.vtt": vtt(30)}
        sc = vo_scope(vodix_streams=streams_of, nexus_cli=Cli, probe_film=lambda p: info,
                      french_subtitles=lambda *a, **k: wing.append((a, k)) or subs_site)
        fetch = lambda url, **kw: Res(files[url], url=url) if url in files else Res("no", 404, url)
        out = asyncio.run(sc["add_language"]("https://movix.ninja/watch/movie/155", existing, lang, "en",
                                             (155, None, None), "The Dark Knight (2008)", fetch))
        return out, calls, wing

    def test_vf_joins_the_vodix_vo_there_only_its_sound_downloaded(self):
        film = self.touch("The Dark Knight (2008) [tmdbid-155]/The Dark Knight (2008).mp4", b"vo")
        subs = self.touch("The Dark Knight (2008) [tmdbid-155]/The Dark Knight (2008).fr.default.srt", b"1\n")
        vodix = {"duration": 9133.0, "codec": "hevc", "width": 3840, "height": 2160, "audio": ["eng"]}
        (path, why), calls, _ = self.flow(film, vodix, "VF")
        self.assertEqual((path, why), (film, None))
        self.assertEqual(calls[0][0], "https://vodix.top/media/9ph/e1f/tok/stream-1.m3u8")      # the French sound only
        self.assertEqual(calls[1][0], film)                                                     # put in the file there
        self.assertEqual(calls[1][2], ["-map", "0:v:0",
                                       "-map", "1:a:0", "-metadata:s:a:0", "language=fre", "-disposition:a:0", "default",
                                       "-map", "0:a:0", "-metadata:s:a:1", "language=eng", "-disposition:a:1", "0"])
        self.assertEqual(len(calls), 2)                                                         # no video downloaded
        with open(film, "rb") as f:
            self.assertEqual(f.read(), b"both")
        self.assertFalse(os.path.exists(subs))                                                  # not shown with the French sound
        self.assertTrue(os.path.exists(subs.replace(".fr.default.srt", ".fr.srt")))
        self.assertEqual([n for n in os.listdir(os.path.dirname(film)) if n.startswith(".")], [])

    def test_vostfr_retakes_a_film_from_another_player_with_both_sounds(self):
        film = self.touch("VF/the_dark_knight_2008.mp4", b"vf")
        other = {"duration": 9120.0, "codec": "h264", "width": 1920, "height": 800, "audio": [None]}
        (path, why), calls, wing = self.flow(film, other, "VOSTFR")
        self.assertEqual((path, why), (film, None))
        url, more, args = calls[0]
        self.assertEqual(url, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8")
        self.assertEqual(more, ["https://vodix.top/media/9ph/e1f/tok/stream-2.m3u8", "https://vodix.top/media/9ph/e1f/tok/stream-1.m3u8"])
        self.assertEqual(args[:8], ["-map", "0:v:0", "-map", "1:a:0", "-metadata:s:a:0", "language=eng", "-disposition:a:0", "default"])
        with open(film.replace(".mp4", ".fr.srt"), encoding="utf-8") as f:
            self.assertIn("Réplique 30", f.read())
        self.assertEqual(wing, [])

    def test_an_mkv_stays_an_mkv(self):
        # An OxTorrent VF (.mkv), VOSTFR asked: the film from Vodix keeps its name (same film in Nexus, progress kept)
        film = self.touch("Heat (1995) [tmdbid-949]/Heat (1995).mkv", b"vf")
        (path, why), calls, _ = self.flow(film, {"duration": 10.0, "codec": "h264", "width": 1920, "height": 800, "audio": ["fre"]}, "VOSTFR")
        self.assertEqual(path, film)
        self.assertEqual(self.formats, ["matroska"])
        with open(film, "rb") as f:
            self.assertEqual(f.read(), b"both")
        avi = self.touch("VOSTFR/heat_1995.avi", b"vo")
        (path, why), calls, _ = self.flow(avi, {"duration": 10.0, "codec": "mpeg4", "width": 1280, "height": 720, "audio": ["eng"]}, "VF")
        self.assertEqual(path, avi[:-4] + ".mp4")                     # HEVC does not go in an AVI
        self.assertEqual(self.formats, ["mp4"])
        self.assertFalse(os.path.exists(avi))

    def test_the_vo_there_only_its_subtitles_missing(self):
        film = self.touch("Film.2008.MULTi.mkv", b"multi")
        (path, why), calls, wing = self.flow(film, {"duration": 7000.0, "codec": "h264", "width": 1920, "height": 800,
                                                    "audio": ["fre", "eng"]}, "VOSTFR", subs_site="1\n00:00:01,000 --> 00:00:02,000\nSalut\n")
        self.assertEqual((path, why), (film, None))
        self.assertEqual(calls, [])                                     # nothing downloaded
        self.assertEqual(wing, [((155, None, None), {"duration": 7000.0})])
        self.assertTrue(os.path.exists(os.path.join(self.d, "Film.2008.MULTi.fr.srt")))

    def test_nothing_on_vodix(self):
        film = self.touch("VF/film_2008.mp4")
        self.assertEqual(self.flow(film, {"audio": [None]}, "VOSTFR", streams=())[0], (None, None))
        vo_only = MASTER.replace('NAME="VFF [DTS-HD MA 5.1]",LANGUAGE="fre"', 'NAME="Commentaires",LANGUAGE="eng"')
        (path, why), calls, _ = self.flow(film, {"audio": [None]}, "VOSTFR", files={BASE: vo_only})
        self.assertEqual((path, why, calls), (None, None, []))           # not both sounds: the film apart, as before

    def test_a_new_vostfr_keeps_the_french_sound_too(self):
        import asyncio
        calls = []

        class Cli:
            _hls_attrs = staticmethod(__import__("nexus_cli")._hls_attrs)

            @staticmethod
            def ffmpeg_download(url, part, item, headers, more_inputs=(), output_args=()):
                calls.append((url, list(more_inputs), list(output_args)))
                with open(part, "wb") as f:
                    f.write(b"film")
                return True

        async def streams_of(url):
            return [BASE]
        files = {BASE: MASTER, "https://vodix.top/media/9ph/e1f/tok/subtitles.json":
                 json.dumps([{"label": "VFF Full (texte)", "language": "fre", "format": "text", "url": "sub-2.vtt"}]),
                 "https://vodix.top/media/9ph/e1f/tok/sub-2.vtt": vtt(30)}
        sc = vo_scope(vodix_streams=streams_of, nexus_cli=Cli)
        part, subs = os.path.join(self.d, ".part-tdk.mp4"), os.path.join(self.d, "tdk.fr.default.srt")
        fetch = lambda url, **kw: Res(files[url], url=url) if url in files else Res("no", 404, url)
        self.assertIsNone(asyncio.run(sc["vo_with_subtitles"]("https://movix.ninja/watch/movie/155", part, subs, "en",
                                                              (155, None, None), "tdk", fetch, keep_french=True)))
        self.assertEqual(calls[0][1], ["https://vodix.top/media/9ph/e1f/tok/stream-2.m3u8", "https://vodix.top/media/9ph/e1f/tok/stream-1.m3u8"])
        self.assertEqual(calls[0][2], ["-map", "0:v:0",
                                       "-map", "1:a:0", "-metadata:s:a:0", "language=eng", "-disposition:a:0", "default",
                                       "-map", "2:a:0", "-metadata:s:a:1", "language=fre", "-disposition:a:1", "0"])
        self.assertFalse(os.path.exists(subs))
        self.assertTrue(os.path.exists(os.path.join(self.d, "tdk.fr.srt")))


@unittest.skipIf(not __import__("shutil").which("ffmpeg"), "ffmpeg missing")
class OneFilePerFilmWithFfmpeg(unittest.TestCase):
    """The French sound put in a real VO file (ffmpeg): same video, both sounds, French first."""

    def test_the_sound_joins_the_file(self):
        import asyncio
        import subprocess
        import tempfile
        import nexus_cli
        d = tempfile.mkdtemp()
        self.addCleanup(lambda: __import__("shutil").rmtree(d, ignore_errors=True))
        film = os.path.join(d, "Film (2008).mp4")
        fre = os.path.join(d, "source-fre.m4a")
        run = lambda *a: subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *a], check=True)
        run("-f", "lavfi", "-i", "testsrc=size=320x180:rate=24", "-f", "lavfi", "-i", "sine=frequency=880", "-t", "4",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-metadata:s:a:0", "language=eng", film)
        run("-f", "lavfi", "-i", "sine=frequency=440", "-t", "4", "-c:a", "aac", fre)
        with open(os.path.join(d, "Film (2008).fr.default.srt"), "w") as f:
            f.write("1\n00:00:01,000 --> 00:00:02,000\nSalut\n")

        class Cli:
            _hls_attrs = staticmethod(nexus_cli._hls_attrs)
            part_path = staticmethod(nexus_cli.part_path)

            @staticmethod
            def ffmpeg_download(url, part, item, headers=None, more_inputs=(), output_args=(), fmt="mp4"):
                # The sound from Vodix: a local file here; the rest is the real thing
                if url.startswith("https://"):
                    url, headers = fre, None
                return nexus_cli.ffmpeg_download(url, part, item, headers, more_inputs=more_inputs, output_args=output_args, fmt=fmt)
        info = vo_scope()["probe_film"](film)
        self.assertEqual((info["codec"], info["width"], info["audio"]), ("h264", 320, ["eng"]))
        master = MASTER.replace("RESOLUTION=3840x2160", "RESOLUTION=320x180").replace("hvc1.2.4.L150.90", "avc1.64000d")
        files = {BASE: master, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8": "#EXTM3U\n#EXTINF:4.0,\ns\n"}

        async def streams_of(url):
            return [BASE]
        sc = vo_scope(vodix_streams=streams_of, nexus_cli=Cli)
        fetch = lambda url, **kw: Res(files[url], url=url) if url in files else Res("no", 404, url)
        path, why = asyncio.run(sc["add_language"]("https://movix.ninja/watch/movie/1", film, "VF", "en", (), "Film", fetch))
        self.assertEqual((path, why), (film, None))
        out = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type:stream_tags=language:stream_disposition=default",
                                         "-of", "json", film], capture_output=True, text=True).stdout)["streams"]
        self.assertEqual([(s["codec_type"], s.get("tags", {}).get("language"), s["disposition"]["default"]) for s in out],
                         [("video", "und", 1), ("audio", "fre", 1), ("audio", "eng", 0)])
        self.assertEqual(sc["film_versions"](film), {"VF": True, "VOSTFR": True, "vo": True})
        self.assertEqual(sorted(os.listdir(d)), ["Film (2008).fr.srt", "Film (2008).mp4", "source-fre.m4a"])


class StreamAddresses(unittest.TestCase):
    def test_never_the_server_network(self):
        ok = vo_scope()["_stream_ok"]
        self.assertTrue(ok("https://vodix.top/media/x/index.m3u8"))
        for bad in ("http://vodix.top/x.m3u8", "https://127.0.0.1/x.m3u8", "https://192.168.1.2/x.m3u8",
                    "https://localhost/x.m3u8", "https://nas.local/x.m3u8", "https://intranet/x.m3u8"):
            self.assertFalse(ok(bad), bad)


if __name__ == "__main__":
    unittest.main()
