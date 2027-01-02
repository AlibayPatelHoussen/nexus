"""movix.py (no network): run with python3 -m unittest discover downloaders"""
import asyncio
import functools
import http.server
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.request
from unittest import mock
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fusion  # noqa: E402
import nexus_cli  # noqa: E402
import test_fusion  # noqa: E402

try:
    from playwright.async_api import async_playwright
except ImportError:          # not installed with the CI's Python
    async_playwright = None

PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "movix.py")
with open(PATH, encoding="utf-8") as _f:
    CODE = compile(_f.read(), PATH, "exec")
# Never the network (and the CI's Python has no requests): a test gives its own answers
NO_REQUESTS = types.SimpleNamespace(Session=lambda: types.SimpleNamespace(headers={}), RequestException=OSError)


def movix(**env):
    """movix.py's names, from a fresh copy of the script, with `env` in place of what it would call."""
    stubs = {"requests": NO_REQUESTS}
    if async_playwright is None:
        stubs |= {"playwright": types.ModuleType("playwright"), "playwright.async_api": types.SimpleNamespace(async_playwright=None)}
    scope = {"__name__": "movix", "__file__": PATH}
    with mock.patch.dict(sys.modules, stubs), mock.patch("os.makedirs"):
        exec(CODE, scope)
    scope.update({"print": lambda *a, **k: None, **env})
    return scope


class NoNetwork:
    """nexus_cli without its network nor its ffmpeg."""
    _hls_attrs, part_path, emit = staticmethod(nexus_cli._hls_attrs), staticmethod(nexus_cli.part_path), staticmethod(lambda *a, **k: None)
    signed_like, signed_playlist = staticmethod(nexus_cli.signed_like), staticmethod(nexus_cli.signed_playlist)
    refused = staticmethod(lambda *a: False)
    NoRoom, SPARE_ROOM = nexus_cli.NoRoom, nexus_cli.SPARE_ROOM
    public_url = staticmethod(lambda *a: True)
    hls_download = staticmethod(lambda *a, **k: None)             # left to ffmpeg
    probe_picture = staticmethod(lambda *a, **k: None)


class Answers:
    """movix's API: what it answers by address (None: 404), and what it was asked."""

    def __init__(self, **by_path):
        self.by_path, self.asked = by_path, []

    def __call__(self, path, params=None):
        self.asked.append((path, params))
        return self.by_path.get(path.strip("/").split("/")[0])


class Aired(unittest.TestCase):
    def test_announced_episodes_are_not_out(self):
        aired = movix()["_aired"]
        self.assertTrue(aired({"title": "E01 - Décision qui fâche", "air_date": "2025-10-16"}))
        self.assertFalse(aired({"title": "E01 - Épisode 1", "air_date": "2099-01-01"}))
        self.assertFalse(aired({"title": "E03 - Épisode 3", "air_date": ""}))   # TMDB placeholder, no date
        self.assertTrue(aired({"title": "E03 - Le retour", "air_date": ""}))


class Languages(unittest.TestCase):
    mx = movix()

    def test_fstream_episode(self):
        links = self.mx["_lang_links"]({"number": 1, "title": "x", "languages": {
            "VF": [], "VOSTFR": [{"url": "https://fsvid.lol/e/a", "player": "Premium"}, {"url": "https://uqload.vc/b"}],
            "VOENG": [{"url": "https://x/c"}], "Default": [{"url": "https://x/d"}]}})
        self.assertEqual(links, {"VF": [], "VOSTFR": ["https://fsvid.lol/e/a", "https://uqload.vc/b"], "?": ["https://x/d"]})
        self.assertEqual(self.mx["_ep_langs"](links), ["VOSTFR"])

    def test_wiflix_film_and_unknown(self):
        self.assertEqual(self.mx["_lang_links"]({"players": {"vf": ["https://a/1", "https://a/1"], "vostfr": []}}),
                         {"VF": ["https://a/1"], "VOSTFR": [], "?": []})
        self.assertIsNone(self.mx["_ep_langs"]({"VF": [], "VOSTFR": [], "?": []}))     # no source knows: both offered
        self.assertIsNone(self.mx["_ep_langs"](None))

    def test_subtitles_make_a_language_of_the_vo(self):
        langs = self.mx["_ep_langs"]
        self.assertEqual(langs({"VF": ["https://a"], "VOSTFR": [], "?": []}, {"fr", "en"}), ["VF", "VOSTFR", "VOSTA"])
        self.assertEqual(langs(None, {"en"}), ["VOSTA"])                                # Panchayat
        self.assertEqual(langs({"VF": [], "VOSTFR": ["https://a"], "?": []}, {"en"}), ["VOSTFR"])   # a VOSTFR player: no VOSTA
        # A season sampled: players that say nothing, streams with several sounds, Vodix's labels
        nothing = {"VF": [], "VOSTFR": [], "MULTI": [], "?": []}
        self.assertEqual(langs({**nothing, "?": ["https://a"]}), ["VF"])
        self.assertEqual(langs({**nothing, "MULTI": ["https://a"]}, {"fr"}), ["VF", "VOSTFR"])
        self.assertEqual(langs(nothing, (), {"MULTI": ["1080p"]}), ["VF", "VOSTFR"])
        self.assertIsNone(langs(nothing))

    def test_source_names(self):
        self.assertEqual([self.mx["_lang_of"](n) for n in (
            "Purstream VF", "VFF 1080p", "TRUEFRENCH", "VOSTFR", "SUBFRENCH", "VO", "pulse | 1080p | VOSTFR",
            "link_0_uqload.net", "link_2_vf-stream.com", "pulse | 1080p | MULTI", "")],
            ["VF", "VF", "VF", "VOSTFR", "VOSTFR", "VOSTFR", "VOSTFR", None, None, None, None])


class Players(unittest.TestCase):
    """Every source asked, each player under its language (movix's answers, December 2026, shortened)."""
    PULSE = "https://zebi.senpai-stream.club/movie/864692/master.m3u8"

    def players(self, *ref, **answers):
        api = Answers(**answers)
        mx = movix(_api=api)
        return mx["title_players"](*ref), api.asked

    def test_a_film_links_knows(self):
        # « data » is one object for a film: read as a list, it stopped every film /links had
        links = {"success": True, "type": "movie", "data": {"id": "155", "links": [
            "https://bysebuho.com/e/1", {"url": "https://neocine.embedseek.com/#2", "added_at": "2026-06-25T03:05:57.504Z"}]}}
        found, asked = self.players(155, links=links)
        self.assertEqual(found, {"VF": [], "VOSTFR": [], "MULTI": [], "?": ["https://bysebuho.com/e/1", "https://neocine.embedseek.com/#2"], "streams": []})
        self.assertIn(("/links/movie/155", None), asked)
        self.assertIn(("/purstream/movie/155/stream", None), asked)

    def test_purstream_without_links(self):
        # Before: purstream was only asked when /links had something (Pathaan, RRR: it has not)
        found, _ = self.players(864692, purstream={"purstream_id": 8951, "sources": [
            {"url": self.PULSE, "name": "pulse | 1080p | MULTI", "format": "m3u8"}]})
        self.assertEqual((found["MULTI"], found["streams"]), ([self.PULSE], [("MULTI", self.PULSE, "1080p")]))
        found, _ = self.players(579974, purstream={"sources": [{"url": self.PULSE, "name": "pulse | 1080p | VOSTFR"}]})
        self.assertEqual((found["VOSTFR"], found["?"]), ([self.PULSE], []))

    def test_each_player_once_under_the_language_a_source_says(self):
        found, _ = self.players(
            864692, wiflix={"success": True, "players": {"vf": [{"name": "uqload.vc", "url": "https://uqload.vc/1"}], "vostfr": []}},
            fstream={"success": True, "players": {"VFQ": [], "VFF": [], "VOSTFR": [{"url": "https://vidzy.org/2"}],
                                                  "Default": [{"url": "https://uqload.vc/1"}, {"url": "https://filemoon.sx/3"}]}},
            tmdb={"player_links": [{"decoded_url": "https://vidoza.net/4", "language": "French"}, {"clone_url": "https://filemoon.sx/3"}]})
        self.assertEqual(found, {"VF": ["https://uqload.vc/1"], "VOSTFR": ["https://vidzy.org/2"], "MULTI": [],
                                 "?": ["https://filemoon.sx/3", "https://vidoza.net/4"], "streams": []})

    def test_an_episode(self):
        season = {"success": True, "episodes": {"1": {"languages": {"VF": [{"url": "https://uqload.vc/1"}], "VOSTFR": [{"url": "https://uqload.vc/2"}]}},
                                                "2": {"languages": {"VOSTFR": [{"url": "https://uqload.vc/3"}]}}}}
        links = {"success": True, "data": [{"season_number": 1, "episode_number": 1, "links": ["https://voe.sx/4"]}]}
        coflix = {"current_episode": {"player_links": [{"decoded_url": "https://vidoza.net/5", "language": "French"}]}}
        found, asked = self.players(76479, 1, 1, fstream=season, links=links, tmdb=coflix)
        self.assertEqual(found, {"VF": ["https://uqload.vc/1"], "VOSTFR": ["https://uqload.vc/2"], "MULTI": [],
                                 "?": ["https://voe.sx/4", "https://vidoza.net/5"], "streams": []})
        self.assertIn(("/links/tv/76479", {"season": 1, "episode": 1}), asked)
        # In VOSTFR only: a player that says nothing is no VF (it was taken for one, and for the other)
        found, _ = self.players(76479, 1, 2, fstream=season, links=links, tmdb=coflix)
        self.assertEqual(found, {"VF": [], "VOSTFR": ["https://uqload.vc/3"], "MULTI": [], "?": [], "streams": []})

    def test_the_picture_a_source_says(self):
        says = movix()["named_grade"]
        self.assertEqual([says(n) for n in ("2160p", "pulse | 1440p | MULTI", "pulse | 1080p | VF", "4K", "UHD", "720p", "", None, "Lecteur 21080p")],
                         ["4K", "1440p", "1080p", "4K", "4K", "720p", None, None, None])
        found = movix(_api=Answers(vodix={"success": True, "sources": [
            {"code": "a", "quality": "1080p", "language": "MULTi"}, {"code": "b", "quality": "2160p", "language": "MULTi"}, {"code": "c", "language": "VO"}]}))
        self.assertEqual(found["vodix_labels"](693134), {"MULTI": ["1080p", "4K"], "VO": [None]})
        self.assertEqual(movix(_api=Answers())["vodix_labels"](1), {})

    def test_more_than_1080p_is_said(self):
        finer = movix()["finer"]
        self.assertEqual(finer([("MULTI", "https://p/1", "1080p")], {"MULTI": ["1080p"]}), {})
        self.assertEqual(finer([("MULTI", "https://p/1", "1440p")], {}), {"VF": "1440p", "VOSTFR": "1440p", "VOSTA": "1440p"})
        self.assertEqual(finer([("MULTI", "https://p/1", "1440p")], {"VO": ["4K", None]}), {"VF": "1440p", "VOSTFR": "4K", "VOSTA": "4K"})
        self.assertEqual(finer([], {"VF": ["4K"]}), {"VF": "4K"})


class Pictures(unittest.TestCase):
    """What a picture shows: its lines, and its weight (owner, January 2027: « The Big Bang Theory » in 360p where a 1080p was)."""

    def test_its_grade(self):
        mx = movix()
        grade = lambda w, h, mbits=None, codec="h264": mx["grade"]({"width": w, "height": h, "bandwidth": mbits and mbits * 1e6, "codec": codec})
        self.assertEqual([grade(*x) for x in ((1920, 1080), (1920, 800), (1440, 1080), (1280, 720), (1280, 536), (864, 488), (640, 360), (3840, 1608), (2560, 1068))],
                         ["1080p", "1080p", "1080p", "720p", "720p", "480p", "360p", "4K", "1440p"])
        self.assertIsNone(mx["grade"]({"width": None, "height": None, "bandwidth": 5e6}))
        # Dune 2 as Vodix has it (average weights), a 1080p that weighs nothing, and what the same weight is worth in HEVC or in an old .avi
        self.assertEqual((grade(1920, 804, 2.2), grade(3840, 1608, 5.7, "hevc")), ("1080p", "4K"))
        self.assertEqual((grade(1920, 1080, 0.5), grade(1920, 1080, 0.5, "hevc")), ("480p", "720p"))
        self.assertEqual((grade(1280, 720, 0.9), grade(1280, 720, 0.9, "mpeg4")), ("720p", "480p"))

    def test_the_variant_taken(self):
        mx = movix()
        line = "#EXT-X-STREAM-INF:BANDWIDTH={},CODECS=\"{}\"{}\n{}.m3u8\n"
        master = lambda *videos: "#EXTM3U\n" + "".join(line.format(b, c, f",RESOLUTION={r}" if r else "", n) for n, b, c, r in videos)
        avc, hevc = "avc1.640028,mp4a.40.2", "hvc1.2.4.L150.90,mp4a.40.2"
        taken = lambda text, **k: mx["master_tracks"](text, BASE, "en", **k)["video"].rsplit("/", 1)[1]
        every = master(("low", 800000, avc, "640x360"), ("uhd", 25000000, hevc, "3840x2160"), ("hd", 5000000, avc, "1920x1080"), ("h265", 6000000, hevc, "1920x1080"))
        self.assertEqual(taken(every), "hd.m3u8")                                    # 1080p, in what every device plays
        self.assertEqual(taken(every, wanted=mx["WANTED_TOP"]), "uhd.m3u8")
        self.assertEqual(taken(master(("low", 800000, avc, "640x360"), ("qhd", 9000000, avc, "2560x1440"))), "qhd.m3u8")
        self.assertEqual(taken(master(("sound", 9000000, "mp4a.40.2", None), ("low", 800000, avc, "640x360"))), "low.m3u8")
        self.assertEqual(taken(master(("a", 1, avc, None), ("b", 2, avc, None))), "b.m3u8")          # no size said: the heaviest

    def test_a_sound_without_a_playlist_of_its_own(self):
        # RFC 8216 4.3.4.2.1: no URI, it is in the video
        t = movix()["master_tracks"](MASTER.replace(',URI="stream-1.m3u8"', ""), BASE, "en")
        self.assertEqual((t["fr"], t["vo"][1], t["default"]), ((None, "fre"), "eng", (None, "fre")))
        one = movix()["master_tracks"]('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="x",LANGUAGE="eng"\n'
                                       '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO="a"\nv.m3u8\n', BASE, "hi")
        self.assertEqual((one["alone"], one["fr"], one["vo"]), ((None, "eng"), None, None))

    def test_finer_or_not(self):
        finer = movix()["finer_picture"]
        size = lambda w, h: {"width": w, "height": h}
        self.assertTrue(finer(size(1920, 1080), size(640, 360)))
        self.assertTrue(finer(size(640, 360), {}))                                    # a file nobody can read
        for new, old in ((size(1920, 1080), size(1920, 800)), (size(1280, 720), size(1920, 1080)), ({}, size(640, 360)), ({}, {})):
            self.assertFalse(finer(new, old))


def video(size="1920x1080", *sounds, bits=3.0, codec="h264", minutes=90, name="x"):
    """What a stream is, as _read says it: its size, its sounds apart (ISO 639-2; none: one in the video), bits for a pixel each second."""
    w, h = map(int, size.split("x")) if size else (None, None)
    tracks = {lang: (f"https://cdn.example/{name}-{lang}.m3u8", lang) for lang in sounds}
    first = next(iter(tracks.values()), (None, "und"))
    return {"video": f"https://cdn.example/{name}.m3u8", "width": w, "height": h, "codec": codec, "bandwidth": int(bits * w * h) if size else 0,
            "fr": tracks.get("fre"), "vo": next((t for l, t in tracks.items() if l != "fre"), None),
            "alone": first if len(tracks) < 2 else None, "default": first}, "#EXTM3U", "https://cdn.example/", minutes and minutes * 60


class SignedStreams(unittest.TestCase):
    """vidzy, January 2027: the page gives one address with its signature, its player puts it on everything that address names."""
    HOST = "https://u14.vid.example/hls/x/"

    def read(self, pages, signed=True):
        asked, probed = [], self.probed = [], []

        class Cli(NoNetwork):
            refused = staticmethod(lambda url, headers: signed)
            probe_picture = staticmethod(lambda url, *a: probed.append(url) or {**video("1920x800")[0], "duration": 10.0, "audio": ["eng"]})

        def fetch(url, headers=None, **kw):
            asked.append(url)
            return types.SimpleNamespace(status_code=200 if url in pages else 403, url=url, text=pages.get(url, "403 Forbidden"))
        self.mx = mx = movix(nexus_cli=Cli, _vodix_fetch=fetch)
        return mx["_read"](mx["Stream"](self.HOST + "master.m3u8?s=a&e=2"), None, mx["WANTED"], fetch)[1:], asked

    def test_the_signature_is_passed_on(self):
        master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x800,CODECS=\"avc1.640028,mp4a.40.2\"\nv_hd/index.m3u8\n"
        media = "#EXTM3U\n#EXTINF:10,\nseg0.ts\n#EXTINF:5.5,\nseg1.ts\n"
        signed = self.HOST + "v_hd/index.m3u8?s=a&e=2"
        (t, text, base, seconds), _ = self.read({self.HOST + "master.m3u8?s=a&e=2": master, signed: media})
        self.assertEqual((t["video"], t["width"], seconds), (signed, 1920, 15.5))
        # Its subtitles too
        self.assertIn(signed, text)
        # A host that wants none is given none
        (t, *_, seconds), asked = self.read({self.HOST + "master.m3u8?s=a&e=2": master, self.HOST + "v_hd/index.m3u8": media}, signed=False)
        self.assertEqual((t["video"], t["probe"], seconds, len(asked)), (self.HOST + "v_hd/index.m3u8", self.HOST + "v_hd/index.m3u8", 15.5, 2))

    def test_what_ffprobe_is_given(self):
        # It passes no signature on: one piece, signed, says the picture and the language of the sound
        master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\nv_hd/index.m3u8\n"
        media = "#EXTM3U\n#EXTINF:10,\nseg0.ts\n" + "#EXTINF:10,\nseg1.ts\n" * 600
        pages = {self.HOST + "master.m3u8?s=a&e=2": master, self.HOST + "v_hd/index.m3u8?s=a&e=2": media}
        (t, _, _, seconds), _ = self.read(pages)
        piece = self.HOST + "v_hd/seg0.ts?s=a&e=2"
        self.assertEqual((self.probed, t["width"], seconds), ([piece], 1920, 6010.0))
        # « Lecteur ? » in English, a VF asked: not that one
        title = self.mx["Title"]("p", "f.mp4", "VF", "en", (155, None, None), "x", runtime=100)
        self.assertIs(title.read_page("https://vid.example/e/1", self.HOST + "master.m3u8?s=a&e=2", {}, "The Dark Knight", listed=False), False)
        self.assertEqual(self.probed[1:], [piece, piece])
        # Its first address is the playlist of its pieces
        (t, *_), _ = self.read({self.HOST + "master.m3u8?s=a&e=2": media})
        self.assertEqual((self.probed, t["width"]), ([self.HOST + "seg0.ts?s=a&e=2"], 1920))


class RefusedFromAPage(unittest.TestCase):
    """purstream's host, January 2027: 403 to a request that says which page it comes from, 200 to one that does not."""
    HOST = "https://free.example/tv/1418/S07/E05/"
    MASTER = ('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Français",DEFAULT=YES,LANGUAGE="fr",URI="audio_fr/playlist.m3u8"\n'
              '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",URI="audio_en/playlist.m3u8"\n'
              '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Français",LANGUAGE="fre",FORCED=NO,URI="subs_fre.vtt"\n'
              '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",AUDIO="a",SUBTITLES="s"\n720p/playlist.m3u8\n')
    PAGES = {"master.m3u8": MASTER, "720p/playlist.m3u8": "#EXTM3U\n" + "#EXTINF:10,\ns.ts\n" * 120,
             "subs_fre.vtt": "WEBVTT\n\n" + "\n\n".join(f"00:{i:02d}:01.000 --> 00:{i:02d}:02.000\nLigne {i}" for i in range(20))}

    def setUp(self):
        self.asked = []
        self.mx = movix(_stream_ok=lambda url: True)

    def fetch(self, url, headers=None, **kw):
        named = bool({"Referer", "Origin"} & set(headers or self.mx["VODIX_HEADERS"]))
        self.asked.append((url[len(self.HOST):], "named" if named else "plain"))
        text = self.PAGES.get(url[len(self.HOST):])
        code = 403 if named else 200 if text else 404
        return types.SimpleNamespace(status_code=code, url=url, text=text or "", content=(text or "").encode())

    def read(self, name="master.m3u8"):
        return self.mx["_read"](self.mx["Stream"](self.HOST + name, "MULTI"), "en", self.mx["WANTED"], self.fetch)

    def test_asked_again_without_naming_the_page(self):
        stream, t, text, base, seconds = self.read()
        self.assertEqual((t["height"], t["fr"], t["vo"], seconds),
                         (720, (self.HOST + "audio_fr/playlist.m3u8", "fre"), (self.HOST + "audio_en/playlist.m3u8", "eng"), 1200.0))
        self.assertEqual(self.asked, [("master.m3u8", "named"), ("master.m3u8", "plain"), ("720p/playlist.m3u8", "plain")])
        # What it was read with is what it is downloaded with (its pieces, its sounds, its subtitles)
        self.assertEqual(stream.headers, {"User-Agent": self.mx["UA"]})
        self.assertIn("Ligne 7", self.mx["_own_subtitles"]("fr", stream, text, base, self.mx["_asker"](stream, self.fetch)))
        # The next episode: asked so at once
        self.asked.clear()
        self.assertTrue(self.read())
        self.assertEqual(self.asked[0], ("master.m3u8", "plain"))

    def test_a_refusal_is_one(self):
        self.PAGES = {}
        self.assertIsNone(self.read())
        self.assertEqual(self.asked, [("master.m3u8", "named"), ("master.m3u8", "plain")])
        self.assertEqual(self.mx["_PLAIN_HOSTS"], set())

    def test_the_best_picture_is_downloaded_plainly(self):
        saved = []

        def save(url, out, item, headers, **k):
            saved.append((url, headers, k["more_inputs"]))
            with open(out, "w") as f:
                return f.write("x") > 0
        self.mx["_save"] = save
        with tempfile.TemporaryDirectory() as d:
            title = self.mx["Title"](os.path.join(d, "p"), os.path.join(d, "f.mp4"), "VF", "en", (1418, 7, 5), "S07E05", runtime=20, fetch=self.fetch)
            asyncio.run(title.look_at({self.HOST + "master.m3u8": "MULTI"}))
            self.assertTrue(asyncio.run(title.take()))
        self.assertEqual(saved, [(self.HOST + "720p/playlist.m3u8", {"User-Agent": self.mx["UA"]}, [self.HOST + "audio_fr/playlist.m3u8"])])


class OneTitle(unittest.TestCase):
    """The best picture of all that movix has of a title, 1080p when nothing else is asked, and never another language than
    the one asked (owner, December 2026: a VF for a VOSTFR)."""
    PUR, VODIX = "https://pur.example/movies/7", "https://vodix.top/m/index.m3u8"
    UQ, VZ, VOE = "https://uqload.vc/e/1", "https://vidzy.org/e/2", "https://voe.sx/e/3"
    NO_SUBS = "VO sur movix, mais sans sous-titres français"

    def setUp(self):
        self.names = {}

    def title(self, lang="VF", players=None, streams=(), labels=None, has=None, pages=None, fails=(), subs="Salut", vo=None, ref=(7, None, None),
              both=False, original="en", out=True, free=10 ** 13, mx=None, **how):
        """download_title: (what was opened or read, in order, the address taken, why not).
        players: title_players' answer; streams: purstream's; labels: Vodix's; has: {address of a stream, or of a player: what _read says of it,
        a list for a page that plays several videos one after the other}; pages: {player: its page's title}; fails: videos that stop on the way."""
        looked, taken, self.saved = [], [], []
        has, pages = has or {}, pages or {}
        by_video = {}

        with tempfile.TemporaryDirectory() as d:
            part = os.path.join(d, ".part-film.mp4")

            def read(stream, *_):
                if stream.url not in by_video:
                    looked.append(stream.url)
                got = by_video.get(stream.url) or has.get(stream.url)
                return got and (stream, {**got[0], "video": stream.url + "#v"}, *got[1:])

            async def open_players(urls, read_page, stop, patience):
                for i, url in enumerate(urls):
                    if stop():
                        return urls[i:]
                    looked.append(url)
                    videos = has.get(url) or []
                    for k, one in enumerate(videos if isinstance(videos, list) else [videos]):
                        by_video[f"{url}#{k}"] = one
                        if await read_page(url, f"{url}#{k}", {"referer": url}, pages.get(url, "")) is not None:
                            break
                return []

            async def watch(url, original=None, wanted=None):
                looked.append(url)
                return [self.mx["Stream"](self.VODIX, l.upper()) for l in labels or {} if self.VODIX in has]

            def save(url, out, *a, **k):
                self.saved.append(url)
                taken.append(url.split("#")[0])
                if url.split("#")[0] in fails:
                    return False
                with open(out, "w") as f:
                    f.write(url)
                return True

            async def subtitles(code, *a):
                return subs

            async def take_vo(part, final, asked, ref, original, item, runtime, **how):
                looked.append("lecteurs VO")
                self.vo_beat = how.get("beat")
                return save("vo", part) and None if vo else "Aucun lecteur VO : réessaie plus tard"
            every = {"VF": [], "VOSTFR": [], "MULTI": [], "?": []}
            self.mx = mx or movix(nexus_cli=NoNetwork, step=lambda *a: None)
            self.mx.update(title_players=lambda *r: {**every, **(players or {}), "streams": list(streams)}, vodix_labels=lambda *r: labels or {},
                           _read=read, open_players=open_players, vodix_streams=watch, take_vo=take_vo, _find_subtitles=subtitles, _save=save,
                           run_ffmpeg=lambda url, headers, out, **k: save(url, out))
            with mock.patch.object(shutil, "disk_usage", return_value=types.SimpleNamespace(free=free)):
                why = asyncio.run(self.mx["download_title"](part, os.path.join(d, "film.mp4"), lang, ref, original, "Film", both=both, runtime=90, out=out, **how))
            self.subtitles = sorted(n for n in os.listdir(d) if n.endswith(".srt"))
            there = os.path.exists(part)
            self.assertEqual(there, bool(taken) and taken[-1] not in fails and why != fusion.OTHER_CUT)
        return looked, taken[-1] if there else None, why

    def test_1080p_where_a_360p_answered_first(self):
        # The Big Bang Theory: uqload, the first one listed, was taken without a look at the others
        has = {self.UQ: video("640x360"), self.VZ: video("1920x1080"), self.PUR: video("1920x1080", "fre", "eng")}
        players = {"VF": [self.UQ, self.VOE], "?": [self.VZ]}
        pulse = [("MULTI", self.PUR, "1080p")]
        self.assertEqual(self.title(players=players, streams=pulse, has=has), ([self.PUR], self.PUR, None))     # no page opened
        # purstream refuses: the players, the likeliest first; the one that says nothing is French when its page says so
        del has[self.PUR]
        self.assertEqual(self.title(players=players, streams=pulse, has=has, pages={self.VZ: "vf 15117836"}), ([self.PUR, self.VZ], self.VZ, None))
        # Nothing says it: the others are looked at too, and a 360p that says it is not preferred to it
        self.assertEqual(self.title(players=players, streams=pulse, has=has), ([self.PUR, self.VZ, self.VOE, self.UQ], self.VZ, None))
        # …but a decent one is
        has[self.UQ] = video("1280x720")
        self.assertEqual(self.title(players=players, has=has)[1], self.UQ)

    def test_what_there_is_when_nothing_is_fine(self):
        has = {self.UQ: video("640x360"), self.VZ: video("864x488"), self.VOE: video(None)}
        self.assertEqual(self.title(players={"VF": [self.UQ, self.VZ, self.VOE]}, has=has), ([self.VZ, self.VOE, self.UQ], self.VZ, None))
        # A 1080p that weighs nothing is no 1080p
        has = {self.UQ: video("1280x720"), self.VZ: video("1920x1080", bits=0.2)}
        self.assertEqual(self.title(players={"VF": [self.UQ, self.VZ]}, has=has)[1], self.UQ)

    def test_vodix_when_it_says_it_has_better(self):
        page = "https://movix.ninja/watch/movie/7"
        pulse, both = [("MULTI", self.PUR, "1440p")], video("1920x1080", "fre", "eng")
        has = {self.PUR: video("2560x1440", "fre", "eng"), self.VODIX: both, self.VZ: video("1920x1080")}
        self.assertEqual(self.title(streams=pulse, labels={"MULTI": ["1080p", "4K"]}, has=has), ([self.PUR, page, self.VODIX], self.VODIX, None))
        self.assertEqual(self.title(streams=pulse, labels={"MULTI": ["4K"]}, has=has), ([self.PUR], self.PUR, None))
        self.assertEqual(self.title(streams=pulse, labels={"VO": ["1080p"]}, has=has), ([self.PUR], self.PUR, None))      # no VF there
        # It does not say its picture: looked at before the players, which are for when it gives nothing
        self.assertEqual(self.title(players={"VF": [self.VZ]}, labels={"MULTI": [None]}, has=has), ([page, self.VODIX], self.VODIX, None))
        del has[self.VODIX]
        self.assertEqual(self.title(players={"VF": [self.VZ]}, labels={"MULTI": ["1080p"]}, has=has), ([page, self.VZ], self.VZ, None))

    def test_4k_when_it_is_asked_or_when_the_rest_is_poor(self):
        page, labels = "https://movix.ninja/watch/movie/7", {"MULTI": ["4K"]}
        uhd = {self.VODIX: video("3840x2160", "fre", "eng", codec="hevc", bits=1.5)}
        pulse, hd = [("MULTI", self.PUR, "1080p")], {self.PUR: video("1920x1080", "fre", "eng")}
        self.assertEqual(self.title(streams=pulse, labels=labels, has={**uhd, **hd}, top=True), ([self.PUR, page, self.VODIX], self.VODIX, None))
        self.assertEqual(self.title(streams=pulse, labels={"MULTI": ["1080p"]}, has={**uhd, **hd}, top=True)[0], [self.PUR])       # nothing better said
        self.assertEqual(self.title(streams=pulse, labels=labels, has={**uhd, **hd})[0], [self.PUR])
        # 1080p asked, movix's players have a 720p: taken; only a 360p: the 4K
        asked = {"players": {"VF": [self.UQ]}, "labels": labels}
        self.assertEqual(self.title(has={**uhd, self.UQ: video("1280x720")}, **asked), ([self.UQ], self.UQ, None))
        self.assertEqual(self.title(has={**uhd, self.UQ: video("640x360")}, **asked), ([self.UQ, page, self.VODIX], self.VODIX, None))

    def test_a_player_s_page_plays_something_else(self):
        # An advert first, then the title; another film (too long); a page that plays nothing
        has = {self.VZ: [video(minutes=0.5), video("1280x720", name="y")], self.VOE: video(minutes=170), self.UQ: video("640x360")}
        looked, taken, why = self.title(players={"VF": [self.UQ, self.VZ, self.VOE]}, has=has)
        self.assertEqual((looked, taken, why), ([self.VZ, self.VOE, self.UQ], self.VZ, None))
        del has[self.VZ]
        self.assertEqual(self.title(players={"VF": [self.UQ, self.VOE]}, has=has)[1], self.UQ)
        # Too long, or of a length nobody knows: when there is nothing else
        self.assertEqual(self.title(players={"VF": [self.VOE]}, has=has)[1], self.VOE)
        self.assertEqual(self.title(players={"VF": [self.VZ, self.UQ]}, has={self.VZ: video(minutes=None), self.UQ: video("640x360")})[1], self.UQ)

    def test_never_another_language(self):
        vf, vostfr = "VF", "VOSTFR"
        one = lambda lang, says, sounds=(), listed="?": self.title(lang, players={listed: [self.VZ]}, has={self.VZ: video("1920x1080", *sounds)}, pages={self.VZ: says})[1]
        self.assertEqual(one(vf, "vf 15117836"), self.VZ)
        self.assertEqual(one(vf, "Sonic.3.2024.MULTi.TRUEFRENCH.1080p", ("fre", "eng")), self.VZ)
        self.assertEqual(one(vf, "The French Dispatch"), self.VZ)                       # says nothing: a French site's, as before
        for says, sounds in (("vostfr 15119052", ()), ("Film VOST 1080p", ()), ("", ("eng",))):
            self.assertIsNone(one(vf, says, sounds))
        self.assertIsNone(one(vf, "vostfr 1", listed=vf))                               # listed in the wrong place
        self.assertEqual(one(vostfr, "vostfr 15119052", listed=vostfr), self.VZ)
        self.assertEqual(self.subtitles, [])                                            # written on the picture
        for says in ("vf 15117836", "Film TRUEFRENCH", "vff 12"):
            self.assertIsNone(one(vostfr, says, listed=vostfr))
        looked, taken, why = self.title(vostfr, players={vf: [self.UQ], "?": [self.VZ]}, has={self.UQ: video(), self.VZ: video()}, original="fr")
        self.assertEqual((looked, taken), ([], None))

    def test_the_sound_inside_says_its_language(self):
        for language, taken in (("fre", self.VZ), ("fra", self.VZ), (None, self.VZ), ("eng", None)):
            cli = type("Cli", (NoNetwork,), {"probe_picture": staticmethod(lambda *a, said=language, **k: {"audio": [said]})})
            mx = movix(nexus_cli=cli, step=lambda *a: None)
            self.assertEqual(self.title(players={"?": [self.VZ]}, has={self.VZ: video()}, mx=mx)[1], taken)

    def test_several_sounds_none_of_them_the_one_asked(self):
        # Which one it plays by itself is not known to be French: when there is nothing else
        has = {self.VZ: video("1920x1080", "eng", "spa"), self.UQ: video("640x360")}
        has[self.VZ][0].update(vo=None, alone=None)
        self.assertEqual(self.title(players={"VF": [self.VZ, self.UQ]}, has=has)[1], self.UQ)

    def test_the_next_best_when_one_stops_on_the_way(self):
        has = {self.PUR: video("1920x1080", "fre", "eng"), self.VZ: video("1920x1080"), self.UQ: video("640x360")}
        args = {"players": {"VF": [self.UQ, self.VZ]}, "streams": [("MULTI", self.PUR, "1080p")], "has": has}
        self.assertEqual(self.title(fails=[self.PUR], **args), ([self.PUR, self.VZ], self.VZ, None))
        self.assertEqual(self.title(fails=[self.PUR, self.VZ], **args), ([self.PUR, self.VZ, self.UQ], self.UQ, None))
        self.assertEqual(self.title(fails=[self.PUR, self.VZ, self.UQ], **args)[1:], (None, None))      # « Aucune source en VF n'a fonctionné »

    def test_a_disk_too_small_is_said(self):
        # 1080p: 4.2 GB for 90 minutes at 3 bits a pixel, 720p 1.9, 360p 0.5
        has = {self.VZ: video("1920x1080"), self.VOE: video("1280x720"), self.UQ: video("640x360")}
        args = {"players": {"VF": [self.UQ, self.VZ, self.VOE]}, "has": has}
        self.assertEqual(self.title(free=3 * 10 ** 9, **args)[1:], (self.VOE, None))
        self.assertEqual(self.title(free=1.5 * 10 ** 9, **args)[1:], (None, "Pas assez de place sur le disque : cette vidéo prend environ 1,9 Go"))

    def test_the_next_episode_is_taken_from_the_same_place(self):
        # One that gave a 720p once all the others were looked at: nobody else is for the next one
        args = {"players": {"VF": [self.UQ, self.VZ, self.VOE]}, "has": {self.VZ: video("864x488"), self.VOE: video("1280x720"), self.UQ: video("640x360")}}
        self.assertEqual(self.title(ref=(7, 1, 1), **args)[:2], ([self.VZ, self.VOE, self.UQ], self.VOE))
        again = {"mx": self.mx, **args}
        self.assertEqual(self.title(ref=(7, 1, 2), **again)[:2], ([self.VOE], self.VOE))
        args["has"][self.VOE] = video("864x488")                       # not as good this time
        self.assertEqual(self.title(ref=(7, 1, 3), **again)[:2], ([self.VOE, self.VZ, self.UQ], self.VOE))
        self.assertEqual(self.title(ref=(7, 2, 1), **again)[0], [self.VOE, self.VZ, self.UQ])         # another season: all looked at

    def test_a_film_with_both_sounds(self):
        has = {self.PUR: video("1920x1080", "fre", "eng"), "https://p/vf": video("1920x1080", "fre")}
        pulse = [("MULTI", "https://p/vf", "1080p"), ("MULTI", self.PUR, "1080p")]
        self.assertEqual(self.title(streams=pulse, has=has, both=True)[1], self.PUR)
        self.assertEqual(self.subtitles, ["film.fr.srt"])

    def test_vostfr_never_a_vf_nor_an_untold_player(self):
        players = {"VF": [self.UQ], "VOSTFR": [self.VZ], "?": [self.VOE]}
        has = {self.VZ: video(), self.PUR: video("1920x1080", "fre", "eng"), self.VODIX: video("1920x1080", "fre", "eng"), self.UQ: video(), self.VOE: video()}
        args = {"players": players, "has": has, "streams": [("MULTI", self.PUR, "1080p")], "labels": {"VO": ["1080p"]}, "ref": (7, 2, 3)}
        self.assertEqual(self.title("VOSTFR", **args), ([self.PUR], self.PUR, None))
        self.assertEqual(self.subtitles, ["film.fr.default.srt"])
        # No subtitles for its VO: Vodix may have some, else a player's with them on its picture
        page = "https://movix.ninja/watch/tv/7/s/2/e/3"
        self.assertEqual(self.title("VOSTFR", subs=None, **args), ([self.PUR, page, self.VODIX, self.VZ], self.VZ, None))
        del has[self.VZ]
        self.assertEqual(self.title("VOSTFR", subs=None, **args), ([self.PUR, page, self.VODIX, self.VZ], None, self.NO_SUBS))
        # The page of movix is not opened for what Vodix does not have
        self.assertEqual(self.title("VOSTFR", subs=None, **{**args, "labels": {"VF": ["1080p"]}})[0], [self.PUR, self.VZ])
        self.assertEqual(self.title("VOSTA", subs=None, **{**args, "labels": {"VF": ["1080p"]}})[0], [self.PUR])

    def test_the_vo_players_for_what_no_french_source_has(self):
        nothing, later = "Pas encore disponible sur movix", "Aucun lecteur VO : réessaie plus tard"
        args = {"lang": "VOSTFR", "ref": (101352, 1, 1), "original": "hi"}                      # Panchayat
        self.assertEqual(self.title(**args), (["lecteurs VO"], None, later))
        self.assertEqual(self.title(vo=True, **args), (["lecteurs VO"], "vo", None))
        # Its French sound is there: said
        for players in ({"VF": [self.UQ]}, {"?": [self.VZ]}):
            self.assertEqual(self.title(players=players, **args)[2], f"{later}, ou prends-le en VF")
            self.assertIsNone(self.title(players=players, vo=True, **args)[2])
        # Not for a French title, nor for an episode to come
        self.assertEqual(self.title(**{**args, "original": "fr"}), ([], None, nothing))
        self.assertEqual(self.title(out=False, **args), ([], None, nothing))
        self.assertEqual(self.title(ref=(101352, 1, 1))[2], nothing)

    def test_the_vo_players_instead_of_a_poor_picture(self):
        args = {"lang": "VOSTFR", "players": {"VOSTFR": [self.UQ]}}
        self.assertEqual(self.title(has={self.UQ: video("640x360")}, vo=True, **args), ([self.UQ, "lecteurs VO"], "vo", None))
        self.assertEqual((self.vo_beat["width"], self.vo_beat["height"]), (640, 360))       # only for a finer one
        self.assertEqual(self.title(has={self.UQ: video("640x360")}, **args), ([self.UQ, "lecteurs VO"], self.UQ, None))
        self.assertEqual(self.title(has={self.UQ: video("1280x720")}, vo=True, **args), ([self.UQ], self.UQ, None))

    def test_why_there_is_no_vf(self):
        self.assertEqual(self.title(), ([], None, "Pas encore disponible sur movix"))
        self.assertEqual(self.title(players={"VOSTFR": [self.VZ]})[2], "Pas de VF sur movix pour ce titre")
        self.assertEqual(self.title(labels={"VO": ["1080p"]})[2], "Pas de VF sur movix pour ce titre")
        self.assertIsNone(self.title(players={"VF": [self.VZ]})[2])                      # tried: « Aucune source en VF n'a fonctionné »

    def test_only_a_finer_picture_than_the_file_to_replace(self):
        file = lambda size, both=False: {"beat": {**video(size)[0], "both": both}}
        has = {self.PUR: video("1920x1080", "fre", "eng"), self.VZ: video("1280x720"), self.UQ: video("640x360")}
        args = {"players": {"VF": [self.VZ, self.UQ]}, "has": has}
        pulse = {"streams": [("MULTI", self.PUR, "1080p")]}
        better = "Rien de mieux sur movix"
        self.assertEqual(self.title(**args, **pulse, **file("640x360")), ([self.PUR], self.PUR, None))
        self.assertEqual(self.title(**args, **file("640x360"))[1:], (self.VZ, None))
        self.assertEqual(self.title(**args, **file("1280x720")), ([self.VZ, self.UQ], None, better))
        self.assertEqual(self.title(**args, **pulse, **file("1920x1080"))[1:], (None, better))
        self.assertEqual(self.title(**args, **{"beat": {"both": False}})[1], self.VZ)                 # a file nobody can read
        # A 4K there is not replaced by the 1080p asked; a film with both sounds keeps them
        self.assertEqual(self.title(**args, **pulse, **file("3840x2160"))[1:], (None, better))
        self.assertEqual(self.title(**args, **file("640x360", both=True))[1:], (None, better))
        self.assertEqual(self.title(both=True, **args, **pulse, **file("640x360", both=True))[1], self.PUR)
        # Something finer, which stops on the way: not « nothing better »
        self.assertEqual(self.title(fails=[self.VZ], **args, **file("640x360"))[1:], (None, None))

    def sound(self, lang="VOSTFR", cuts=(), there="1920x1080", **args):
        """Only its sound, for a file there: (what was opened or read, where it was taken, why not). cuts: the sources of another cut."""
        with tempfile.NamedTemporaryFile(suffix=".mp4") as file:
            self.mx = movix(nexus_cli=NoNetwork, step=lambda *a: None)
            saved = lambda: [u for u in self.saved if any(u.startswith(c) for c in cuts)]
            self.mx.update(offset=lambda base, alone: (None, fusion.OTHER_CUT) if saved() and self.saved[-1] in saved() else (-2.0, None),
                           put_together=lambda base, alone, late, part, tracks, *a, **k: self.write(part, tracks), rightly_made=lambda *a: True)
            info = {**video(there)[0], "duration": 5400.0, "subs": [], "texts": []}
            return self.title(lang, mx=self.mx, into=self.mx["Into"](file.name, info, ["fre" if lang != "VF" else "eng"]), **args)

    def write(self, part, tracks):
        self.tracks = tracks
        with open(part, "w") as f:
            f.write("both")
        return {}

    def test_only_its_sound(self):
        page, of = "https://movix.ninja/watch/movie/7", "https://cdn.example/{}.m3u8".format
        pulse = {"streams": [("MULTI", self.PUR, "1080p")]}
        both = {self.PUR: video("1920x1080", "fre", "eng", name="pur")}
        self.assertEqual(self.sound(has=both, **pulse), ([self.PUR], of("pur-eng"), None))
        self.assertEqual((self.tracks, self.subtitles), ([(0, 0, "fre"), (1, 0, "eng")], ["film.fr.srt"]))
        self.assertEqual(self.sound("VF", has=both, **pulse), ([self.PUR], of("pur-fre"), None))
        self.assertEqual((self.tracks, self.subtitles), ([(0, 0, "eng"), (1, 0, "fre")], []))
        # Vodix, whose sounds are by themselves too, before the players: theirs is in the whole video
        has = {self.VODIX: video("3840x2160", "fre", "eng", name="vodix"), self.VZ: video("1280x720"), self.UQ: video("1920x1080")}
        args = {"has": has, "players": {"VF": [self.VZ, self.UQ]}}
        self.assertEqual(self.sound("VF", labels={"MULTI": ["4K"]}, **args), ([page, self.VODIX], of("vodix-fre"), None))
        # …the lightest of them that is heard well
        self.assertEqual(self.sound("VF", **args), ([self.VZ], self.VZ, None))

    def test_the_sound_of_a_vostfr_player(self):
        # Its subtitles are on its picture: with some in a file, its sound is as good as another
        args = {"players": {"VOSTFR": [self.VZ]}, "has": {self.VZ: video()}}
        self.assertEqual((self.sound(**args), self.subtitles), (([self.VZ], self.VZ, None), ["film.fr.srt"]))
        self.assertEqual(self.sound(subs=None, **args)[1:], (None, self.NO_SUBS))
        # Nobody has it: the VO players
        self.assertEqual(self.sound(), (["lecteurs VO"], None, "Aucun lecteur VO : réessaie plus tard"))
        self.assertEqual(self.sound(vo=True), (["lecteurs VO"], "vo", None))

    def test_a_sound_of_another_cut(self):
        has = {self.PUR: video("1920x1080", "fre", "eng", name="pur"), self.VODIX: video("1920x1080", "fre", "eng", name="vodix"), self.VZ: video(), self.UQ: video()}
        args = {"has": has, "streams": [("MULTI", self.PUR, "1080p")], "labels": {"MULTI": ["1080p"]}, "players": {"VF": [self.VZ, self.UQ]}}
        cut = "https://cdn.example/{}-".format
        self.assertEqual(self.sound("VF", cuts=[cut("pur")], **args)[1:], (cut("vodix") + "fre.m3u8", None))
        # Two that say so: it is the file there that is cut in its own way
        looked, taken, why = self.sound("VF", cuts=[cut("pur"), cut("vodix")], **args)
        self.assertEqual((taken, why, self.VZ in looked), (None, fusion.OTHER_CUT, False))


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
        import http.server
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
        api = movix(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test")["PageApi"](site)
        self.addCleanup(api.close)
        status, text = api.get(api_base + "/fstream/movie/603")
        if status is None and api.page is None:
            self.skipTest("no Chromium for Playwright here")
        self.assertEqual(status, 200)
        self.assertIn('"vostfr"', text)
        with ThreadPoolExecutor(max_workers=4) as pool:              # json_details asks several sources at once
            self.assertEqual(list(pool.map(lambda i: api.get(f"{api_base}/wiflix/movie/{i}")[0], range(6))), [200] * 6)
        self.assertEqual(api.get(api_base + "/missing/tv/1")[0], 404)


# The Dark Knight on Vodix (owner's server, December 2026), shortened
MASTER = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFF [DTS-HD MA 5.1]",LANGUAGE="fre",DEFAULT=YES,AUTOSELECT=YES,URI="stream-1.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VO Anglaise [DTS-HD MA 5.1]",LANGUAGE="eng",DEFAULT=NO,AUTOSELECT=NO,URI="stream-2.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=30362644,AVERAGE-BANDWIDTH=6536271,CODECS="hvc1.2.4.L150.90,mp4a.40.2",RESOLUTION=3840x2160,VIDEO-RANGE=PQ,AUDIO="group_audio"
stream-0.m3u8
"""
HOME = "https://vodix.top/media/9ph/e1f/tok/"
BASE = HOME + "index.m3u8?v=0"
SRT = "1\n00:00:01,000 --> 00:00:02,000\nSalut\n"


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


class Subtitles(unittest.TestCase):
    """The VO's subtitles from subs.wing.st, the ones movix's site lays over its players."""

    @staticmethod
    def srt(n, last_end, enc="utf-8"):
        step = last_end / n
        t = lambda x: f"{int(x) // 3600:02d}:{int(x) // 60 % 60:02d}:{int(x) % 60:02d},000"
        cues = [f"{i + 1}\r\n{t(i * step)} --> {t((i + 1) * step)}\r\nRéplique {i + 1}\r\n" for i in range(n)]
        return "\r\n".join(cues).encode(enc)

    @staticmethod
    def entry(name, lang="fr", host="https://subs.wing.st/sub/"):
        return {"url": f"{host}{name}", "language": lang, "type": "srt"}

    @staticmethod
    def site(files):
        asked = []

        def fetch(url, **kw):
            asked.append((url, kw.get("params")))
            if url == "https://subs.wing.st/subtitles":
                return Res(json.dumps({"total": len(files), "subtitles": [f for f, _ in files]}))
            body = next((b for f, b in files if f["url"] == url), None)
            return Res(body or b"not found", 200 if body else 404)
        return fetch, asked

    def test_the_file_of_the_same_cut(self):
        fetch, asked = self.site([
            (self.entry("en", "en"), self.srt(40, 7600)),
            (self.entry("short"), self.srt(40, 4000)),             # another cut (or another film)
            (self.entry("long"), self.srt(40, 8300)),              # ends after the video: a longer cut
            (self.entry("other-host", host="https://evil.example/"), self.srt(40, 7500)),
            (self.entry("broken"), b"<html>oops</html>"),
            (self.entry("good"), self.srt(40, 7500, "cp1252")),    # Windows-1252, the right one
        ])
        mx = movix()
        text = mx["site_subtitles"]("fr", 603, duration=8160, fetch=fetch)
        self.assertIn("Réplique 40", text)
        self.assertIn("02:05:00,000", text)                     # the one ending at 7500 s
        self.assertEqual(asked[0][1], {"type": "movie", "tmdb": 603})
        self.assertNotIn("https://evil.example/other-host", [u for u, _ in asked])
        self.assertNotIn("https://subs.wing.st/sub/en", [u for u, _ in asked])
        self.assertIn("02:06:40,000", mx["site_subtitles"]("en", 603, duration=8160, fetch=fetch))     # 7600 s: the English one

    def test_never_those_of_another_film(self):
        # « Leo » (164 min), December 2026: subs.wing.st's first ones are the other « Leo »'s (107 min)
        leo, others = 161.4 * 60, [(self.entry(f"other{i}"), self.srt(40, 102 * 60)) for i in range(10)]
        mx = movix()
        found = lambda files, duration=leo: mx["site_subtitles"]("fr", 949229, duration=duration, fetch=self.site(files)[0])
        self.assertIn("02:39:00,000", found([*others, (self.entry("leo"), self.srt(40, 159 * 60))]))
        self.assertIsNone(found(others))
        self.assertIsNone(found([(self.entry("disc-1"), self.srt(40, 80 * 60))]))
        self.assertIsNone(found([(self.entry("longer-cut"), self.srt(40, 190 * 60))]))
        self.assertIsNotNone(found(others, None))                                  # a video whose length is unknown
        # A long end without a word (WandaVision: 0.72 of the episode)
        self.assertIsNotNone(found([(self.entry("s1e1"), self.srt(40, 21.4 * 60))], 29.7 * 60))

    def test_an_episode_and_what_there_is(self):
        mx = movix()
        fetch, asked = self.site([(self.entry("a", "en"), b""), (self.entry("b", "de"), b""), (self.entry("c", "fr", "https://evil.example/"), b"")])
        self.assertEqual(mx["subtitle_langs"](101352, 1, 1, fetch), {"en"})
        self.assertEqual(asked[0][1], {"type": "tv", "tmdb": 101352, "season": 1, "episode": 1})
        self.assertIsNone(mx["site_subtitles"]("fr", 101352, 1, 1, fetch=fetch))
        self.assertEqual(mx["subtitle_langs"](1, fetch=lambda *a, **k: Res("<html>", 502)), set())

    def test_file_names(self):
        f = movix()["subtitles_file"]
        self.assertEqual(f("/media/films/VOSTFR/matrix_1999.mp4"), "/media/films/VOSTFR/matrix_1999.fr.default.srt")
        self.assertEqual(f("/media/films/VOSTA/matrix_1999.mp4", "en"), "/media/films/VOSTA/matrix_1999.en.default.srt")

    def test_only_one_shown_by_itself(self):
        with tempfile.TemporaryDirectory() as d:
            film = os.path.join(d, "Film.mp4")
            write = movix()["write_subtitles"]
            write(film, "fr", "fr")
            write(film, "en", "en")
            self.assertEqual(sorted(os.listdir(d)), ["Film.en.default.srt", "Film.fr.srt"])
            write(film, "fr", "fr", shown=False)
            self.assertEqual(sorted(os.listdir(d)), ["Film.en.default.srt", "Film.fr.srt"])


class TheSoundAsked(unittest.TestCase):
    """Vodix's streams have several sounds side by side and subtitles as text: the sound asked, its subtitles in a file."""

    def test_the_original_audio_track(self):
        tracks = movix()["master_tracks"]
        t = tracks(MASTER, BASE, "en")
        self.assertEqual(t["video"], "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8")
        self.assertEqual(t["vo"], ("https://vodix.top/media/9ph/e1f/tok/stream-2.m3u8", "eng"))
        self.assertEqual(t["fr"], ("https://vodix.top/media/9ph/e1f/tok/stream-1.m3u8", "fre"))
        self.assertIsNone(t["alone"])
        self.assertEqual((t["width"], t["height"], t["codec"], t["bandwidth"]), (3840, 2160, "hevc", 6536271))     # the average, not the peak
        self.assertEqual(tracks(MASTER, BASE)["vo"], t["vo"])                      # language unknown: « VO … »
        self.assertIsNone(tracks(MASTER, BASE, "ja")["vo"])                         # an English dub is no VO
        self.assertIsNone(tracks(MASTER, BASE, "fr")["vo"])                         # French film
        self.assertIsNone(tracks(MASTER.replace('LANGUAGE="eng"', 'LANGUAGE="fr"'), BASE, "en")["vo"])
        jp = MASTER.replace('NAME="VO Anglaise [DTS-HD MA 5.1]",LANGUAGE="eng"', 'NAME="Japonais",LANGUAGE="ja"')
        self.assertEqual(tracks(jp, BASE, "ja")["vo"][1], "jpn")
        self.assertIsNone(tracks("<html>refused</html>", BASE, "en"))
        alone = tracks("#EXTM3U\n#EXTINF:6,\na.ts\n", BASE, "en")                   # segments: one video, its sound inside
        self.assertEqual((alone["video"], alone["alone"], alone["fr"], alone["vo"]), (BASE, (None, "und"), None, None))
        quebec = MASTER.replace('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFF',
                                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFQ",LANGUAGE="fre",URI="q.m3u8"\n'
                                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="VFF')
        self.assertTrue(tracks(quebec, BASE, "en")["fr"][0].endswith("stream-1.m3u8"))   # France's dub first

    def test_an_indian_film_in_hindi(self):
        # Kalki, Baahubali: Telugu films whose stream has the Hindi sound (refused before: « pas de VO »)
        tracks = movix()["master_tracks"]
        hindi = MASTER.replace('NAME="VO Anglaise [DTS-HD MA 5.1]",LANGUAGE="eng"', 'NAME="Hindi [AAC 5.1]",LANGUAGE="hin"')
        self.assertEqual(tracks(hindi, BASE, "te")["vo"][1], "hin")
        self.assertEqual(tracks(hindi, BASE, "hi")["vo"][1], "hin")
        self.assertIsNone(tracks(hindi, BASE, "en")["vo"])                          # …and a dub everywhere else
        both = hindi.replace("#EXT-X-STREAM-INF", '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="Telugu",LANGUAGE="tel",URI="t.m3u8"\n#EXT-X-STREAM-INF')
        self.assertEqual(tracks(both, BASE, "te")["vo"], ("https://vodix.top/media/9ph/e1f/tok/t.m3u8", "tel"))
        self.assertIsNone(tracks(MASTER, BASE, "te")["vo"])                         # an English dub is no VO of theirs

    def test_an_only_sound_is_what_the_label_says(self):
        mx = movix()
        one = lambda lang: mx["master_tracks"]("\n".join(l for l in MASTER.replace('"eng"', f'"{lang}"').splitlines() if "VFF" not in l), BASE, "hi")
        self.assertEqual(mx["_asked_sound"](one("eng"), "VF", "VF")[1], "fre")       # K3G: its VF is tagged « eng »
        self.assertIsNone(mx["_asked_sound"](one("eng"), "VF", "VOSTFR"))
        self.assertEqual(mx["_asked_sound"](one("und"), "VOSTFR", "VOSTFR")[1], "und")
        self.assertIsNone(mx["_asked_sound"](one("hin"), "VOSTFR", "VF"))
        self.assertIsNone(mx["_asked_sound"](one("hin"), "MULTI", "VF"))             # nothing says it is French
        inside = mx["master_tracks"]('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nv.m3u8\n', BASE, "hi")
        self.assertEqual(mx["_asked_sound"](inside, "VO", "VOSTA"), (None, "und"))

    def test_webvtt_to_subrip(self):
        to_srt = movix()["vtt_to_srt"]
        srt = to_srt("\ufeff" + vtt(12))
        self.assertTrue(srt.startswith("1\n00:00:00,500 --> 00:00:00,900\nRéplique 1 & <i>moi</i>\n"))
        self.assertIn("12\n00:00:11,500 --> 00:00:11,900\nRéplique 12", srt)
        self.assertNotIn("NOTE", srt)
        self.assertNotIn("line:", srt)
        self.assertIsNone(to_srt(vtt(3)))                 # a few lines: not a film's subtitles
        self.assertIn("01:02:03,004 --> 01:02:05,000", to_srt("WEBVTT\n\n" + "\n\n".join(
            "01:02:03.004 --> 01:02:05.000\nx" for _ in range(10))))

    def test_vodix_text_subtitles(self):
        mx = movix()
        files = {
            HOME + "subtitles.json": json.dumps([
                {"label": "VFF Forced", "language": "fre", "format": "bitmap", "url": "sub-0.json", "forced": True, "default": True},
                {"label": "VFF Full", "language": "fre", "format": "bitmap", "url": "sub-1.json", "forced": False},
                {"label": "VFF Forced (texte)", "language": "fre", "format": "text", "url": "sub-4.vtt", "forced": True},
                {"label": "Ailleurs", "language": "fre", "format": "text", "url": "http://127.0.0.1/x.vtt"},
                {"label": "VFF Full (texte)", "language": "fre", "format": "text", "url": "sub-2.vtt", "forced": False},
                {"label": "VO Anglaise", "language": "eng", "format": "text", "url": "sub-3.vtt", "forced": False}]),
            HOME + "sub-2.vtt": vtt(40), HOME + "sub-3.vtt": vtt(40, "Line")}
        asked = []

        def fetch(url, **kw):
            asked.append(url)
            return Res(files[url]) if url in files else Res("no", 404)
        self.assertIn("40\n00:00:39,500 --> 00:00:39,900\nRéplique 40", mx["vodix_subtitles"]("fr", BASE, fetch))
        self.assertEqual(asked, [HOME + "subtitles.json", HOME + "sub-2.vtt"])
        self.assertIn("Line 40", mx["vodix_subtitles"]("en", BASE, fetch))
        self.assertIsNone(mx["vodix_subtitles"]("fr", "https://vodix.top/media/other/index.m3u8", fetch))

    FRENCH = json.dumps([{"label": "VFF Full (texte)", "language": "fre", "format": "text", "url": "sub-2.vtt"},
                         {"label": "Anglais", "language": "eng", "format": "text", "url": "sub-3.vtt"}])

    def take(self, lang, files, original="en", streams=((None, "MULTI"),), site=None, both=False, works=lambda url: True, vidlink=None,
             runtime=None, probed=None):
        """take_streams on `files`: (why not, what ffmpeg was asked, the subtitles next to the video, what subs.wing.st was asked)."""
        calls, wing = [], []

        class Cli(NoNetwork):
            probe_picture = staticmethod(lambda url, headers: probed and {**video("1280x720")[0], "duration": probed, "audio": [None]})

            @staticmethod
            def ffmpeg_download(url, part, item, headers, more_inputs=(), output_args=(), fmt="mp4"):
                calls.append((url, list(more_inputs), list(output_args), headers, item))
                if works(url):
                    with open(part, "wb") as f:
                        f.write(b"film")
                return works(url)

        def plain(url, headers, out, **how):
            calls.append((url, "plain", headers.get("referer")))
            with open(out, "wb") as f:
                f.write(b"film")
        async def player_subtitles(code, ref, duration):
            wing.append(("vidlink", code, ref, duration))
            return vidlink
        mx = movix(nexus_cli=Cli, run_ffmpeg=plain, step=lambda *a: None, site_subtitles=lambda *a, **k: wing.append((a, k)) or site,
                   player_subtitles=player_subtitles)

        def fetch(url, headers=None):
            self.seen.append((url, headers["Referer"]))
            return Res(files[url], url=url) if url in files else Res("no", 404, url)
        self.seen = []
        with tempfile.TemporaryDirectory() as d:
            part, final = os.path.join(d, ".part-tdk.mp4"), os.path.join(d, "tdk.mp4")
            why = asyncio.run(mx["take_streams"]([(u or BASE, *more) for u, *more in streams], part, final, lang, original,
                                                 (155, None, None), "The Dark Knight (2008)", fetch, both=both, runtime=runtime))
            written = {}
            for n in sorted(os.listdir(d)):
                with open(os.path.join(d, n), encoding="utf-8") as f:
                    written[n] = f.read()
        self.assertEqual(why is None and bool(calls), ".part-tdk.mp4" in written)
        written.pop(".part-tdk.mp4", None)
        return why, calls, written, wing

    def test_vostfr_the_vo_and_its_subtitles(self):
        why, calls, written, wing = self.take("VOSTFR", {BASE: MASTER, HOME + "subtitles.json": self.FRENCH, HOME + "sub-2.vtt": vtt(30)})
        self.assertIsNone(why)
        (url, more, args, headers, item), = calls
        self.assertEqual((url, more), (HOME + "stream-0.m3u8", [HOME + "stream-2.m3u8"]))       # English, not the VFF
        self.assertEqual(args, ["-map", "0:v:0", "-map", "1:a:0", "-metadata:s:a:0", "language=eng", "-disposition:a:0", "default"])
        self.assertIn("Referer: https://movix.ninja/\r\n", headers)
        self.assertEqual(item, "The Dark Knight (2008)")
        self.assertEqual(list(written), ["tdk.fr.default.srt"])
        self.assertIn("Réplique 30", written["tdk.fr.default.srt"])
        self.assertEqual(wing, [])

    def test_vosta_the_english_ones(self):
        files = {BASE: MASTER, HOME + "subtitles.json": self.FRENCH, HOME + "sub-3.vtt": vtt(30, "Line")}
        why, calls, written, _ = self.take("VOSTA", files)
        self.assertEqual((why, calls[0][1]), (None, [HOME + "stream-2.m3u8"]))
        self.assertIn("Line 30", written["tdk.en.default.srt"])

    def test_vf_the_french_sound(self):
        why, calls, written, _ = self.take("VF", {BASE: MASTER})
        self.assertEqual((why, calls[0][1], written), (None, [HOME + "stream-1.m3u8"], {}))
        self.assertIn("language=fre", calls[0][2])
        # The VO of a film without a French sound is never taken for it
        vo_only = MASTER.replace('NAME="VFF [DTS-HD MA 5.1]",LANGUAGE="fre"', 'NAME="Commentaires",LANGUAGE="eng"')
        self.assertEqual(self.take("VF", {BASE: vo_only}), (None, [], {}, []))

    def test_subs_wing_st_when_vodix_has_no_text(self):
        files = {BASE: MASTER, HOME + "stream-0.m3u8": "#EXTM3U\n#EXTINF:6.0,\na\n#EXTINF:4.5,\nb\n"}
        why, calls, written, wing = self.take("VOSTFR", files, site="1\n00:00:01,000 --> 00:00:02,000\nSalut\n")
        self.assertIsNone(why)
        self.assertEqual(wing, [(("fr", 155, None, None), {"duration": 10.5})])
        self.assertIn("Salut", written["tdk.fr.default.srt"])

    def test_purstream_s_own_subtitles(self):
        # Inception, December 2026: ffmpeg takes the sounds, never these: lost before (another file's were searched for)
        sub = '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="{}",FORCED={},LANGUAGE="{}",URI="{}"\n'
        master = MASTER.replace("#EXT-X-STREAM-INF", "".join(sub.format(*x) for x in (
            ("English", "NO", "eng", "subs_eng.vtt"), ("Français (Forced)", "YES", "fre", "subs_fre_forced.vtt"), ("Français", "NO", "fre", "subs_fre.vtt"))) + "#EXT-X-STREAM-INF")
        files = {BASE: master, HOME + "subs_fre.vtt": vtt(30), HOME + "subs_eng.vtt": vtt(30, "Line"), HOME + "subs_fre_forced.vtt": vtt(12, "Panneau")}
        why, calls, written, wing = self.take("VOSTFR", files)
        self.assertEqual((why, list(written), wing), (None, ["tdk.fr.default.srt"], []))
        self.assertIn("Réplique 30", written["tdk.fr.default.srt"])
        self.assertIn("Line 30", self.take("VOSTA", files)[2]["tdk.en.default.srt"])
        listed = master.replace('URI="subs_fre.vtt"', 'URI="fr/index.m3u8"')              # a playlist of one file
        files = {BASE: listed, HOME + "fr/index.m3u8": "#EXTM3U\n#EXTINF:3000,\nfr.vtt\n", HOME + "fr/fr.vtt": vtt(30)}
        self.assertIn("Réplique 30", self.take("VOSTFR", files)[2]["tdk.fr.default.srt"])

    def test_vidlink_s_when_nobody_else_has_them(self):
        files = {BASE: MASTER, HOME + "stream-0.m3u8": "#EXTM3U\n#EXTINF:6.0,\na\n"}
        why, _, written, wing = self.take("VOSTFR", files, vidlink="1\n00:00:01,000 --> 00:00:02,000\nBonjour\n")
        self.assertEqual((why, wing[1:]), (None, [("vidlink", "fr", (155, None, None), 6.0)]))
        self.assertIn("Bonjour", written["tdk.fr.default.srt"])

    VIDY = "https://moon.example/vd/abc/index-s1080p-v1-a1.m3u8?s=1"
    PLAYER = {"User-Agent": "Nexus-test", "Referer": "https://www.vidy.st/", "Origin": "https://www.vidy.st"}

    def player(self, lang="VOSTFR", url=VIDY, minutes=30, runtime=34, text=None, **kw):
        """A VO player's stream, its subtitles from subs.wing.st."""
        files = {url: text or "#EXTM3U\n" + "#EXTINF:60,\nseg.ts\n" * minutes + "#EXT-X-ENDLIST\n"}
        return self.take(lang, files, original="hi", streams=[(url, "VO (lecteur)", self.PLAYER)], site="1\n00:00:01,000 --> 00:00:02,000\nSalut\n",
                         runtime=runtime, **kw)

    def test_what_a_vo_player_plays(self):
        why, calls, written, wing = self.player()
        self.assertEqual((why, calls, list(written)), (None, [(self.VIDY, "plain", "https://www.vidy.st/")], ["tdk.fr.default.srt"]))
        self.assertEqual(set(self.seen), {(self.VIDY, "https://www.vidy.st/")})        # its page's headers; not asked as Vodix's
        self.assertEqual(wing[0][1], {"duration": 1800.0})
        # An advert, a trailer: too short for the title
        self.assertEqual(self.player(minutes=1)[:3], (None, [], {}))
        self.assertEqual(self.player(minutes=1, runtime=0)[1], [])
        self.assertEqual(len(self.player(minutes=3, runtime=0)[1]), 1)                 # length unknown to TMDB
        self.assertEqual(self.player(minutes=40, runtime=90)[1], [])
        self.assertEqual(self.player(minutes=107, runtime=164)[1], [])                 # another film of that name (« Leo »)
        self.assertEqual(self.player(minutes=164, runtime=107)[1], [])
        for minutes, runtime in ((224, 200), (196, 147), (208, 148)):                  # long versions: Pushpa 2, Apocalypse Now, Das Boot
            self.assertEqual(len(self.player(minutes=minutes, runtime=runtime)[1]), 1)
        self.assertEqual(self.player(lang="VF")[1], [])                                # never taken for a French one

    def test_a_vo_player_s_file_or_master(self):
        mp4 = "https://files.example/p.mp4?sign=1"
        self.assertEqual(self.player(url=mp4, probed=2000)[1], [(mp4, "plain", "https://www.vidy.st/")])
        self.assertEqual(self.player(url=mp4, probed=None)[1], [])                      # refused, or gone
        sound = '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="{0}",LANGUAGE="{1}",URI="{1}.m3u8"\n'
        master = lambda *langs: "#EXTM3U\n" + "".join(sound.format(n, l) for n, l in langs) + '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\n' + self.VIDY + "\n"
        url = "https://moon.example/vd/master.m3u8"
        _, calls, _, _ = self.player(url=url, text=master(("English", "eng"), ("Hindi", "hin")), runtime=None)
        self.assertEqual(calls[0][1], ["https://moon.example/vd/hin.m3u8"])
        self.assertIn("Referer: https://www.vidy.st/\r\n", calls[0][3])
        self.assertEqual(self.player(url=url, text=master(("English", "eng")), runtime=None)[1], [])      # a dub is no VO

    def test_a_film_keeps_both_sounds(self):
        files = {BASE: MASTER, HOME + "subtitles.json": self.FRENCH, HOME + "sub-2.vtt": vtt(30)}
        _, calls, written, _ = self.take("VOSTFR", files, both=True)
        self.assertEqual(calls[0][1], [HOME + "stream-2.m3u8", HOME + "stream-1.m3u8"])
        self.assertEqual(calls[0][2], ["-map", "0:v:0",
                                       "-map", "1:a:0", "-metadata:s:a:0", "language=eng", "-disposition:a:0", "default",
                                       "-map", "2:a:0", "-metadata:s:a:1", "language=fre", "-disposition:a:1", "0"])
        self.assertEqual(list(written), ["tdk.fr.srt"])                          # shown with the original sound only
        _, calls, written, _ = self.take("VF", files, both=True)
        self.assertEqual(calls[0][1], [HOME + "stream-1.m3u8", HOME + "stream-2.m3u8"])      # French first
        self.assertEqual(list(written), ["tdk.fr.srt"])

    def test_a_sound_inside_the_video(self):
        files = {BASE: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nv.m3u8\n", HOME + "subtitles.json": self.FRENCH, HOME + "sub-2.vtt": vtt(30)}
        why, calls, written, _ = self.take("VOSTFR", files, original="hi", streams=[(None, "VOSTFR")])
        self.assertEqual((why, calls), (None, [(HOME + "v.m3u8", "plain", "https://movix.ninja/")]))
        self.assertEqual(list(written), ["tdk.fr.default.srt"])

    def test_the_next_stream_when_one_fails(self):
        other = "https://p.example/x/master.m3u8"
        files = {BASE: MASTER, other: MASTER, HOME + "subtitles.json": self.FRENCH, HOME + "sub-2.vtt": vtt(30)}
        streams = [(None, "MULTI"), (other, "MULTI")]
        why, calls, written, _ = self.take("VF", files, streams=streams, works=lambda url: "p.example" in url)
        self.assertEqual((why, [c[0] for c in calls]), (None, [HOME + "stream-0.m3u8", "https://p.example/x/stream-0.m3u8"]))

    def test_why_nothing(self):
        self.assertEqual(self.take("VOSTFR", {}), (None, [], {}, []))
        why, calls, written, _ = self.take("VOSTFR", {BASE: MASTER})             # VO, no French subtitles anywhere
        self.assertEqual((why, calls, written), ("VO sur movix, mais sans sous-titres français", [], {}))
        self.assertEqual(self.take("VOSTA", {BASE: MASTER})[0], "VO sur movix, mais sans sous-titres anglais")


@unittest.skipIf(async_playwright is None, "playwright missing")
class VodixThroughThePage(unittest.TestCase):
    """movix's page asks Vodix for the stream (after its own calculation): Nexus reads the answer, and its playlists there (their
    host refuses them to anybody else, January 2027: « Lien de lecture expiré »)."""
    TEXTS = {"index.m3u8": MASTER, "stream-0.m3u8": "#EXTM3U\n#EXTINF:6,\na.mp4\n", "stream-1.m3u8": "#EXTM3U\n#EXTINF:6,\nfr.mp4\n",
             "stream-2.m3u8": "#EXTM3U\n#EXTINF:6,\nvo.mp4\n", "subtitles.json": json.dumps([
                 {"language": "fre", "format": "text", "url": "sub-2.vtt"}, {"language": "fre", "format": "text", "url": "forced.vtt", "forced": True},
                 {"language": "ger", "format": "text", "url": "sub-5.vtt"}]), "sub-2.vtt": vtt(30)}

    def serve(self, vodix_sources):
        import http.server
        import threading
        asked, texts = self.asked, self.TEXTS

        class Site(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def reply(self, body, ctype="application/json", status=200):
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.end_headers()
                self.wfile.write(body.encode())

            def do_GET(self):
                if self.path.startswith("/media/"):
                    name = self.path.split("?")[0].rsplit("/", 1)[1]
                    asked.append(name)
                    inside = "/watch/" in (self.headers.get("Referer") or "") and self.headers.get("Sec-Fetch-Site") == "same-origin"
                    self.reply(texts.get(name, "") if inside else "Lien de lecture expiré", "text/plain; charset=utf-8", 200 if inside and name in texts else 403)
                elif self.path.startswith("/watch/"):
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
        self.asked = []
        site = self.serve(sources)
        sc = self.mx = movix(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", _stream_ok=lambda u: u.startswith(site))
        t = time.monotonic()
        try:
            found = asyncio.run(sc["vodix_streams"](site + "/watch/movie/155", wait_s=20, original="en"))
        except Exception as e:
            if "Executable doesn't exist" in str(e) or "playwright install" in str(e):
                self.skipTest("no Chromium for Playwright here")
            raise
        return site, found, time.monotonic() - t

    def test_the_stream_the_page_asked_for(self):
        site, (stream,), _ = self.run_page([{"code": "9ph3232nlwxl", "quality": "2160p", "language": "MULTi"}])
        folder = site + "/media/9ph3232nlwxl/e1f/tok/"
        self.assertEqual(stream[:2], (folder + "index.m3u8?v=0", "MULTI"))
        # What is needed of it, read by the page: its picture's playlist, both sounds, the full text subtitles a VO can be given
        self.assertEqual({u[len(folder):]: t for u, t in stream.texts.items()}, {("index.m3u8?v=0" if n == "index.m3u8" else n): t for n, t in self.TEXTS.items()})
        self.assertEqual(sorted(self.asked), sorted(self.TEXTS))
        # …then never asked again
        refused = lambda url, **k: self.fail(url)
        _, t, text, base, seconds = self.mx["_read"](stream, "en", self.mx["WANTED"], refused)
        self.assertEqual((t["video"], t["vo"][1], t["width"], seconds), (folder + "stream-0.m3u8", "eng", 3840, 6.0))
        self.assertIn("Réplique 30", self.mx["_own_subtitles"]("fr", stream, text, base, self.mx["_asker"](stream, refused)) or "")

    def test_nothing_on_vodix_is_known_at_once(self):
        _, found, took = self.run_page([])
        self.assertEqual(found, [])
        self.assertLess(took, 12)


class VoPlayers(unittest.TestCase):
    """The VO players of movix's page (Vidy, Vidlink, Videasy), for the titles no French source has."""
    REF = (101352, 1, 1)

    def vo(self, lang="VOSTFR", there=("fr", "en"), vidlink=None, plays=("Vidlink",), why=None, times=1):
        """take_vo: (its answers, the players opened)."""
        opened = []
        with tempfile.TemporaryDirectory() as d:
            part = os.path.join(d, ".part-e.mp4")

            async def streams(url, is_it):
                opened.append(url)
                self.is_it = is_it
                return [(url, "VO (lecteur)", {})]

            async def take(found, part, final, asked, original, ref, item, runtime):
                if any(name.lower() in url for url, *_ in found for name in plays):
                    with open(part, "w") as f:
                        f.write("film")
                return why

            async def captions(ref):
                return vidlink or {}
            mx = movix(vo_streams=streams, take_streams=take, subtitle_langs=lambda *r: set(there), _vidlink_for=captions, step=lambda *a: None)
            answers = []
            for _ in range(times):
                with mock.patch.object(nexus_cli, "emit") as said:
                    answers.append(asyncio.run(mx["take_vo"](part, os.path.join(d, "e.mp4"), lang, self.REF, "hi", "S01E01", 34)))
                if os.path.exists(part):
                    os.remove(part)
        self.said = [c.kwargs.get("note") for c in said.call_args_list]
        return answers, opened

    def test_the_next_player_when_one_has_nothing(self):
        answers, opened = self.vo()
        self.assertEqual((answers, opened), ([None], ["https://www.vidy.st/fr/tv/101352/1/1?color=DC2626", "https://vidlink.pro/tv/101352/1/1"]))
        self.assertEqual(self.said, ["Recherche d’un lecteur VO…"])
        answers, opened = self.vo(plays=("vidy",))
        self.assertEqual((answers, len(opened)), ([None], 1))
        # A picture no finer than the one in hand: the next one, and it is said when none has better
        better = "Rien de mieux sur movix"
        answers, opened = self.vo(plays=(), why=better)
        self.assertEqual((answers, len(opened)), ([better], 3))
        # None of them: why, and a player that gave nothing three times is not opened again
        answers, opened = self.vo(plays=(), times=4)
        self.assertEqual(answers[0], "Aucun lecteur VO de movix n'a pu donner ce titre (Vidy, Vidlink, Videasy) : réessaie plus tard")
        self.assertEqual(len(opened), 9)

    def test_the_length_of_the_title(self):
        """What the page plays is judged there: another film of that name, the page's next server is asked."""
        self.REF = (949229, None, None)
        self.vo()                                                                   # (runtime 34, told by `vo`)
        lasts = {"https://m/leo.m3u8": 34 * 60, "https://m/other.m3u8": 22 * 60, "https://m/advert.mp4": 30, "https://m/gone.m3u8": None}

        def judged():
            told = self.is_it.func.__globals__
            told["_stream_seconds"] = lambda stream: lasts[stream.url]
            return [self.is_it(told["Stream"](url)) for url in lasts]
        self.assertEqual(judged(), [True, False, False, False])
        # TMDB gives an episode its series' usual length
        self.REF = (101352, 1, 1)
        self.vo()
        self.assertEqual(judged(), [True, True, False, False])

    def test_how_long_a_stream_lasts(self):
        home, page = "https://m.example/vd/", {"Referer": "https://www.vidy.st/"}
        files = {home + "master.m3u8": "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n", home + "v.m3u8": "#EXTM3U\n" + "#EXTINF:60,\ns.ts\n" * 164}
        asked = []

        def fetch(url, headers=None, timeout=30):
            asked.append((url, headers, timeout))
            if "gone" in url:
                raise OSError("timed out")
            return types.SimpleNamespace(status_code=200 if url in files else 403, text=files.get(url, ""), url=url)
        mx = movix(_vodix_fetch=fetch)
        lasts = lambda name: mx["_stream_seconds"](mx["Stream"](home + name, "", page))
        self.assertEqual([lasts(x) for x in ("master.m3u8", "v.m3u8", "refused.m3u8", "gone.m3u8")], [164 * 60, 164 * 60, None, None])
        self.assertTrue(all((headers, timeout) == (page, 10) for _, headers, timeout in asked))       # its page's headers
        with mock.patch.object(nexus_cli, "probe_duration", return_value=30.0) as probe:
            self.assertEqual(lasts("advert.mp4?s=1"), 30.0)
        probe.assert_called_once_with(home + "advert.mp4?s=1", "Referer: https://www.vidy.st/\r\n")

    def test_no_player_opened_without_subtitles(self):
        self.assertEqual(self.vo(there=("en",)), (["Pas de sous-titres français pour ce titre : prends-le en VOSTA (sous-titres anglais)"], []))
        self.assertEqual(self.vo(there=()), (["Pas de sous-titres français pour ce titre"], []))
        self.assertEqual(self.vo("VOSTA", there=("fr",)), (["Pas de sous-titres anglais pour ce titre"], []))
        self.assertEqual(self.vo(there=("en",), vidlink={"fr": ["https://c/1.srt"]})[0], [None])      # Vidlink's own
        # A stream whose subtitles do not answer: said, the other players would have the same
        answers, opened = self.vo(plays=(), why="VO sur movix, mais sans sous-titres français")
        self.assertEqual((answers, len(opened)), (["VO sur movix, mais sans sous-titres français"], 1))

    def test_vidlink_s_subtitles(self):
        srt = lambda n, end: "\n\n".join(f"{i}\n00:{end - n + i:02d}:01,000 --> 00:{end - n + i:02d}:02,000\nLigne {i}" for i in range(1, n + 1))
        files = {"https://c/short.srt": srt(12, 20), "https://c/good.srt": srt(12, 33), "https://c/gone.srt": "<html>404</html>"}
        answer = {"stream": {"captions": [{"url": "https://c/ar.srt", "language": "اَلْعَرَبِيَّةُ", "type": "srt"},
                                          *({"url": u, "language": "Français", "type": "srt"} for u in files),
                                          {"url": "https://c/en.srt", "language": "English", "type": "srt"},
                                          {"url": "http://127.0.0.1/x.srt", "language": "French", "type": "srt"}, {"url": None, "language": "French"}]}}
        mx = movix(_stream_ok=lambda u: u.startswith("https://"))
        self.assertEqual(mx["_captions"](answer), {"fr": list(files), "en": ["https://c/en.srt"]})
        self.assertEqual([mx["_captions"](x) for x in (None, {}, {"stream": None}, {"stream": {"captions": None}})], [{}] * 4)

        async def captions(ref):
            return mx["_captions"](answer)
        mx["_vidlink_for"] = captions
        found = lambda code, duration: asyncio.run(mx["player_subtitles"](code, self.REF, duration, lambda u: Res(files.get(u, "no"), 200 if u in files else 404)))
        self.assertIn("00:33:02,000", found("fr", 34 * 60))                         # the one made for a video of 34 minutes
        self.assertIn("00:20:02,000", found("fr", 20 * 60))
        self.assertIsNone(found("en", 34 * 60))                                     # it does not answer


class TmdbCopy(unittest.TestCase):
    """What a VO player's page asks its copy of TMDB, asked to TMDB."""

    def test_only_what_tells_of_a_title(self):
        match = movix()["TMDB_COPY"].match
        self.assertEqual(match("https://db.example/3/movie/587412?append_to_response=credits&language=fr-FR").groups(),
                         ("movie/587412", "append_to_response=credits&language=fr-FR"))
        self.assertEqual(match("https://db.example/3/tv/101352/season/2/episode/1").groups(), ("tv/101352/season/2/episode/1", None))
        self.assertTrue(match("https://db.example/3/tv/101352/season/2"))
        for other in ("https://api.themoviedb.org/3/movie/1", "https://db.example/3/account/1", "https://db.example/3/movie/1/../../x",
                      "https://db.example/x/3/movie/1", "http://db.example/3/movie/1", "https://db.example/3/movie/abc"):
            self.assertIsNone(match(other), other)

    def test_the_key_stays_here(self):
        calls, said = [], []
        mx = movix(TMDB_KEY="the-key", print=lambda *a, **k: said.append(" ".join(map(str, a))))

        def get(url, params=None, timeout=None):
            calls.append((url, params))
            if len(calls) > 2:
                raise OSError(f"{url}?api_key=the-key")
            return types.SimpleNamespace(status_code=200 if len(calls) == 1 else 504, json=lambda: {"id": 7})
        mx["SESSION"] = types.SimpleNamespace(get=get)
        answers = [mx["_tmdb_answer"]("movie/7", q) for q in ("language=fr-FR&append_to_response=images&api_key=theirs&x=1", None, "")]
        self.assertEqual(answers, [{"id": 7}, None, None])
        self.assertEqual(calls[0], ("https://api.themoviedb.org/3/movie/7", {"language": "fr-FR", "append_to_response": "images", "api_key": "the-key"}))
        self.assertEqual(said, ["TMDB movie/7 : OSError"])


@unittest.skipIf(async_playwright is None, "playwright missing")
class VoPlayersPages(unittest.TestCase):
    """The players' pages in a real Chromium: what they ask for is seen, with its headers; what they have not got too."""

    def setUp(self):
        import http.server
        import threading
        test = self
        self.asked, self.silent = [], threading.Event()
        self.addCleanup(self.silent.set)

        class Site(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                test.asked.append(self.path)
                if self.path.startswith("/reno/"):       # a server that says nothing
                    test.silent.wait(60)
                    return
                page = {"/movie/1": "fetch('/api/b/movie/tok?multiLang=0').then(r => r.json()).then(d => fetch(d.stream.playlist))",
                        "/movie/2": "fetch('/api/b/movie/none')",
                        "/movie/3": "window.open('/advert'); setTimeout(() => fetch('/vd/x/index.m3u8?s=1'), 2500); fetch('/pub.mp4')"
                                    "; fetch('/vd/x/init-s1080p-v1-a1.mp4')",
                        "/movie/4": "fetch('https://copy.example/3/movie/4?append_to_response=credits,external_ids&language=fr-FR')"
                                    ".then(r => r.json()).then(d => fetch('/vd/' + d.original_title + '/index.m3u8'))",
                        "/movie/5": "(async () => { for (const s of ['miami', 'boise', 'reno']) await fetch(`/${s}/sources?t=5`); })()"
                                    "; document.onclick = e => { window.tapped ||= e.isTrusted; }",
                        "/movie/6": "fetch('/miami/sources?t=6')",
                        "/movie/7": "fetch('/miami/sources?t=7').then(() => fetch('/res/other.m3u8'))",
                        # Its own search ends just after the pick, and undoes it
                        "/movie/8": "window.undone = 1; (async () => { for (const s of ['miami', 'boise']) await fetch(`/${s}/sources?t=8`); })()",
                        "/tv/9/1/1": "fetch('/api/b/tv/tok/1/1?multiLang=0')"}.get(self.path.split("?")[0])
                # Vidy's menu: a dub's server, one more with the original sound, then the one that had the title
                menu = ("""<button onclick="fetch('/res/dub.m3u8')"><span></span>Paris</button>"""
                        """<button onclick="fetch('/oakland/sources?t=5')"><img title="Oakland" src="/flags/us.svg">Oakland</button>"""
                        """<button onclick="fetch('/phoenix/sources?t=5').then(() => window.tapped || window.undone-- > 0 || fetch('/res/a1.m3u8?s=1'))">"""
                        """<img title="Phoenix" src="/flags/us.svg">Phoenix</button>""") if re.match("/movie/[5-8]", self.path) else ""
                if page:
                    status, kind, body = 200, "text/html", f"<html><body>{menu}<script>{page}</script></body></html>"
                elif self.path.startswith("/api/b/movie/tok"):
                    status, kind, body = 200, "application/json", json.dumps({"stream": {"playlist": "/hls/1/local.m3u8?h=1", "captions": [
                        {"url": "https://c/fr.srt", "language": "Français", "type": "srt"}]}})
                elif self.path.startswith("/api/b/tv/tok/"):
                    s, e = self.path.split("?")[0].split("/")[-2:]
                    found = {"stream": {"captions": [{"url": f"https://c/{s}x{e}.srt", "language": "French"}]}} if e != "2" else {}
                    status, kind, body = 200, "application/json", json.dumps(found)
                elif self.path.startswith("/api/b/movie/none"):
                    status, kind, body = 200, "application/json", ""
                else:
                    status, kind, body = 200, "text/plain", "#EXTM3U"
                self.send_response(status)
                self.send_header("Content-Type", kind)
                self.end_headers()
                self.wfile.write(body.encode())
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.site = f"http://127.0.0.1:{srv.server_port}"
        patch = mock.patch.object(nexus_cli, "ALLOW_PRIVATE", True)
        patch.start()
        self.addCleanup(patch.stop)
        self.mx = movix(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", _stream_ok=lambda u: True, VIDLINK=self.site)

    def run_page(self, coro):
        t = time.monotonic()
        try:
            return asyncio.run(coro), time.monotonic() - t
        except Exception as e:
            if "Executable doesn't exist" in str(e) or "playwright install" in str(e):
                self.skipTest("no Chromium for Playwright here")
            raise

    def test_the_stream_a_page_asks_for(self):
        found, _ = self.run_page(self.mx["vo_streams"](self.site + "/movie/1", wait_s=15))
        self.assertEqual([(s.url, s.label) for s in found], [(self.site + "/hls/1/local.m3u8?h=1", "VO (lecteur)")])
        self.assertEqual((found[0].headers["Referer"], found[0].headers["Origin"]), (self.site + "/", self.site))
        found, _ = self.run_page(self.mx["vo_streams"](self.site + "/movie/3", wait_s=15))
        self.assertEqual([s.url for s in found], [self.site + "/vd/x/index.m3u8?s=1", self.site + "/pub.mp4"])       # the playlist first

    def test_a_titles_facts_from_tmdb_itself(self):
        """The page's own copy of TMDB answers 504 for minutes at a time (it is not even reached here)."""
        asked = []
        mx = movix(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", _stream_ok=lambda u: True,
                   _tmdb_answer=lambda path, query: asked.append((path, query)) or {"original_title": "kgf"})
        found, took = self.run_page(mx["vo_streams"](self.site + "/movie/4", wait_s=15))
        self.assertEqual([s.url for s in found], [self.site + "/vd/kgf/index.m3u8"])
        self.assertEqual(asked, [("movie/4", "append_to_response=credits,external_ids&language=fr-FR")])
        self.assertLess(took, 12)
        # TMDB does not answer: its copy is asked, as the page would
        mx["_player_page"].__globals__["_tmdb_answer"] = lambda path, query: None
        self.assertEqual(self.run_page(mx["vo_streams"](self.site + "/movie/4", wait_s=2))[0], [])

    def test_a_server_that_says_nothing_holds_no_other_back(self):
        """Vidy waits for ever for one of its servers: the others are picked in its menu (Stree 2, December 2026), which a tap
        on the page undoes (Mirzapur)."""
        mx = movix(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", _stream_ok=lambda u: True, SERVER_S=1, TAP_S=1)
        found, took = self.run_page(mx["vo_streams"](self.site + "/movie/5", wait_s=30))
        self.assertEqual([s.url for s in found], [self.site + "/res/a1.m3u8?s=1"])
        self.assertLess(took, 15)
        self.assertEqual([p for p in self.asked if "/sources" in p], [f"/{s}/sources?t=5" for s in ("miami", "boise", "reno", "phoenix")])
        # Its first server alone was asked: it may still answer, nothing is picked in its place
        self.asked.clear()
        self.assertEqual(self.run_page(mx["vo_streams"](self.site + "/movie/6", wait_s=3))[0], [])
        self.assertEqual([p for p in self.asked if "/sources" in p], ["/miami/sources?t=6"])

    def test_another_film_of_that_name(self):
        """« Leo » (164 min), December 2026: Vidy's first server played the other one (107 min), the next one the right one."""
        mx = movix(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", _stream_ok=lambda u: True, SERVER_S=1)
        judged = []

        def is_it(stream):
            judged.append((urlparse(stream.url).path, stream.headers["Referer"]))
            return "other" not in stream.url
        found, took = self.run_page(mx["vo_streams"](self.site + "/movie/7", wait_s=30, is_it=is_it))
        self.assertEqual([s.url for s in found], [self.site + "/res/a1.m3u8?s=1"])
        self.assertEqual(judged, [("/res/other.m3u8", self.site + "/"), ("/res/a1.m3u8", self.site + "/")])
        self.assertLess(took, 15)
        # Every server has the other one: nothing, and the page is left once its menu is done
        found, took = self.run_page(mx["vo_streams"](self.site + "/movie/7", wait_s=30, is_it=lambda s: False))
        self.assertEqual(found, [])
        self.assertLess(took, 20)

    def test_a_server_picked_twice(self):
        mx = movix(UA="Mozilla/5.0 (X11; Linux x86_64) Nexus-test", _stream_ok=lambda u: True, SERVER_S=1)
        found, _ = self.run_page(mx["vo_streams"](self.site + "/movie/8", wait_s=30))
        self.assertEqual([s.url for s in found], [self.site + "/res/a1.m3u8?s=1"])
        self.assertEqual([p.split("/")[1] for p in self.asked if "/sources" in p], ["miami", "boise", "phoenix", "phoenix"])

    def test_nothing_is_known_at_once(self):
        found, took = self.run_page(self.mx["vo_streams"](self.site + "/movie/2", wait_s=30))
        self.assertEqual(found, [])
        self.assertLess(took, 12)

    def test_the_subtitles_of_a_series_from_one_page(self):
        refs = [(9, 1, 1), (9, 1, 2), (9, 2, 3)]
        found, _ = self.run_page(self.mx["vidlink_captions"](refs))
        self.assertEqual(found, {(9, 1, 1): {"fr": ["https://c/1x1.srt"]}, (9, 2, 3): {"fr": ["https://c/2x3.srt"]}})
        self.assertEqual(sum(p.startswith("/tv/") for p in self.asked), 1)
        self.assertEqual(self.mx["more_subtitles"]([(9, 1, 1)]), {(9, 1, 1): {"fr"}})
        self.assertEqual(self.mx["more_subtitles"]([]), {})


@unittest.skipIf(async_playwright is None, "playwright missing")
class DeadPlayers(unittest.TestCase):
    """A film's players are often gone (seven of nine, December 2026): each cost a minute."""

    def setUp(self):
        import http.server
        import threading
        asked = self.asked = []

        class Site(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                late = (200, "<p>Loading</p><script>setTimeout(() => fetch('/v/master.m3u8'), 3800)</script>")
                look = "<h1>Checking your browser</h1><script>document.onclick = () => fetch('/clicked');%s</script>"
                if self.path == "/checked" and "in=1" in (self.headers["Cookie"] or ""):
                    self.path = "/late"
                status, body = {"/deleted": (200, "<h1>File is no longer available as it expired or has been deleted.</h1>"),
                                "/vidzy": (200, "<p>Cette vidéo est momentanément indisponible.</p>"), "/voe": (404, "404 - Not found"),
                                "/late": late, "/refused": (403, look % ""), "/clicked": (200, "clicked"),
                                "/never": (200, "<p>Loading</p>"), "/advert": (200, "<title>vf 15117836</title><p>Loading</p><script>fetch('/v/advert.mp4');"
                                                                                    "setTimeout(() => fetch('/v/title.m3u8'), 1000)</script>"),
                                "/checked": (503, look % "setTimeout(() => { document.cookie = 'in=1'; location.reload(); }, 1500)"),
                                }.get(self.path, (200, "#EXTM3U"))
                asked.append(self.path)
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.end_headers()
                self.wfile.write(body.encode())
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.site = f"http://127.0.0.1:{srv.server_port}"
        patch = mock.patch.object(nexus_cli, "ALLOW_PRIVATE", True)
        patch.start()
        self.addCleanup(patch.stop)

    def opened(self, *paths, read=None, stop=lambda: False, **names):
        """Players opened at the same time: what they gave ({page: the videos its player asked for}), the pages left, how long it took."""
        gave, full = {}, lambda p: p if "//" in p else self.site + p

        async def first(page, url, headers, title):
            gave.setdefault(page[len(self.site):], []).append(url[len(self.site):])
            return read(page[len(self.site):], url[len(self.site):], title) if read else True
        mx = movix(_public=lambda u: True, **{"PAGES": len(paths), **names})
        t = time.monotonic()
        try:
            left = asyncio.run(mx["open_players"]([full(p) for p in paths], first, stop))
        except Exception as e:
            if "Executable doesn't exist" in str(e) or "playwright install" in str(e):
                self.skipTest("no Chromium for Playwright here")
            raise
        return gave, [u[len(self.site):] for u in left], time.monotonic() - t

    def test_given_up_at_once(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            closed = f"http://127.0.0.1:{s.getsockname()[1]}/e/1"
        gave, left, seconds = self.opened("/deleted", "/vidzy", "/voe", closed, "/late", "/refused", "/checked")
        self.assertEqual((gave, left), ({"/late": ["/v/master.m3u8"], "/checked": ["/v/master.m3u8"]}, []))
        self.assertLess(seconds, 25)                             # (63 s for each one before)
        self.assertNotIn("/clicked", self.asked)                 # a site's check is never clicked

    def test_until_one_has_it(self):
        # An advert is no title: the same page goes on to the next video; what follows is not opened, what is open is closed
        said, done = [], []

        def read(page, url, title):
            said.append((page, url, title))
            return done.append(url) or True if "title" in url else None
        gave, left, seconds = self.opened("/advert", "/never", "/late", "/late", read=read, stop=lambda: bool(done), PAGES=2)
        self.assertEqual(said, [("/advert", "/v/advert.mp4", "vf 15117836"), ("/advert", "/v/title.m3u8", "vf 15117836")])
        self.assertEqual(left, ["/late", "/late"])
        self.assertLess(seconds, 15)
        # Another language: the page is left at once, the next one opened
        gave, left, seconds = self.opened("/advert", "/late", read=lambda page, url, title: page == "/late", PAGES=1)
        self.assertEqual((gave, left), ({"/advert": ["/v/advert.mp4"], "/late": ["/v/master.m3u8"]}, []))

    def test_a_host_that_says_nothing_is_left_out(self):
        mx = movix(SILENT=2)
        for _ in range(2):
            mx["_heard"]("dead.example", False)
        mx["_heard"]("alive.example", False)
        mx["async_playwright"] = lambda: self.fail("a page was opened")
        self.assertEqual(asyncio.run(mx["open_players"](["https://dead.example/1"], None, lambda: False)), [])
        self.assertEqual(asyncio.run(mx["open_players"](["https://dead.example/1", "https://alive.example/1"], None, lambda: True)), ["https://alive.example/1"])

    def test_what_a_player_says_of_a_gone_video(self):
        gone = nexus_cli.PLAYER_GONE
        for text in ("File Not Found", "File is no longer available as it expired or has been deleted.", "This video has been removed",
                     "Cette vidéo est momentanément indisponible", "Vidéo introuvable", "Le fichier a été supprimé", "Cette page n'existe plus",
                     "Vidéo en cours de transfert..."):
            self.assertTrue(gone.search(text), text)
        for text in ("Loading player…", "Cliquez pour lancer la vidéo", "Votre navigateur ne lit pas les vidéos", "Publicité"):
            self.assertIsNone(gone.search(text), text)


class RunByNexus:
    """What Nexus reads of the script."""

    def lines(self, work):
        out, old = io.StringIO(), nexus_cli._OUT
        nexus_cli._OUT = out
        try:
            res = work()
        finally:
            nexus_cli._OUT = old
        return [json.loads(l) for l in out.getvalue().splitlines()], res

    def names(self, **env):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d, True)
        media = {"title": "Panchayat", "year": 2020, "poster_url": None, "description": None, "original_language": "hi"}
        return movix(_media=lambda *a: dict(media), FILMS_DIR=self.d, SERIES_DIR=self.d,
                     **{"title_players": lambda *r: {"VF": [], "VOSTFR": [], "MULTI": [], "?": []},
                        "vodix_labels": lambda *r: {}, "subtitle_langs": lambda *r: set(), "more_subtitles": lambda refs: {},
                        "_api": Answers(), **env})


class NexusMode(RunByNexus, unittest.TestCase):
    """A title's page: which languages movix has it in."""

    def film(self, **env):
        mx = self.names(**env)
        lines, _ = self.lines(lambda: mx["json_details"]("movix:movie:7"))
        return [(l["lang"], l["available"], l["downloaded"]) for l in lines[0]["langs"]]

    def test_the_languages_of_a_film(self):
        # Nobody answers: what was offered before
        self.assertEqual(self.film(), [("VF", True, False), ("VOSTFR", True, False)])
        # RRR: Vodix's VO and French subtitles; a VF of players that do not say so
        self.assertEqual(self.film(title_players=lambda *r: {"VF": [], "VOSTFR": [], "MULTI": [], "?": ["https://a/1"]},
                                   vodix_labels=lambda *r: {"VO": ["1080p"]}, subtitle_langs=lambda *r: {"fr", "en"}),
                         [("VF", True, False), ("VOSTFR", True, False)])
        # English subtitles only: the VOSTA stands for the VOSTFR there is not
        self.assertEqual(self.film(subtitle_langs=lambda *r: {"en"}), [("VF", False, False), ("VOSTFR", False, False), ("VOSTA", True, False)])
        # …but Vidlink's player has a French one; not asked when a VOSTFR is known
        asked = []
        more = lambda refs: asked.append(refs) or {refs[0]: {"fr", "en"}}
        self.assertEqual(self.film(subtitle_langs=lambda *r: {"en"}, more_subtitles=more), [("VF", False, False), ("VOSTFR", True, False)])
        self.film(vodix_labels=lambda *r: {"VO": ["1080p"]}, more_subtitles=more)
        self.film(subtitle_langs=lambda *r: {"fr"}, more_subtitles=more)
        self.assertEqual(asked, [[(7, None, None)]])

    def test_more_than_1080p_is_offered(self):
        # Oppenheimer: 4K on Vodix; « 1080p » otherwise, nothing to choose
        for labels, more in (({"MULTI": ["4K"]}, "4K"), ({"MULTI": ["1080p"]}, None)):
            mx = self.names(vodix_labels=lambda *r: labels)
            (media, *_), _ = self.lines(lambda: mx["json_details"]("movix:movie:7"))
            self.assertEqual([l["more"] for l in media["langs"]], [more, more])

    def test_more_than_1080p_for_a_season(self):
        # Its first episode is asked; the first and the last season, the others only when one of them has more
        seasons, asked = [{"num": n, "name": f"Saison {n}", "count": 2} for n in range(5)], []
        episodes = lambda _, s: [{"num": n, "title": f"E{n:02d} - Un titre", "air_date": "2099-01-01" if (s, n) == (4, 1) else "2020-04-03"} for n in (1, 2)]

        def more_of(*finest):
            del asked[:]
            mx = self.names(get_seasons=lambda _: seasons, get_episodes=episodes,
                            finer_episode=lambda id_, s, e: asked.append((s, e)) or ({"VF": "4K"} if s in finest else {}))
            (media, *_), _ = self.lines(lambda: mx["json_details"]("movix:tv:101352"))
            return [s["id"] for s in media["seasons"] if s["more"] == {"VF": "4K"}]
        self.assertEqual((more_of(2), sorted(asked)), ([], [(1, 1), (4, 2)]))
        self.assertEqual((more_of(1, 3), sorted(asked)), ([1, 3], [(1, 1), (2, 1), (3, 1), (4, 2)]))

    SEASONS = [{"num": 1, "name": "Saison 1", "count": 2}, {"num": 2, "name": "Saison 2", "count": 2}]

    def series(self, **env):
        aired = lambda _, s: [{"num": n, "title": f"E{n:02d} - Le puits {n}", "air_date": "2020-04-03" if (s, n) != (2, 2) else "2099-01-01"} for n in (1, 2)]
        mx = self.names(get_seasons=lambda _: self.SEASONS, get_episodes=aired, **env)
        lines, _ = self.lines(lambda: mx["json_details"]("movix:tv:101352"))
        d = lines[0]
        return d["langs"], [[(e["n"], e["langs"], e["available"]) for e in s["episodes"]] for s in d["seasons"]]

    def test_a_series_with_english_subtitles_only(self):
        asked = []
        langs, seasons = self.series(subtitle_langs=lambda *r: asked.append(r) or ({"fr", "en"} if r[1:] == (2, 1) else {"en"}))
        self.assertEqual(langs, ["VOSTFR", "VOSTA"])
        self.assertEqual(seasons, [[(1, ["VOSTA"], True), (2, ["VOSTA"], True)], [(1, ["VOSTFR"], True), (2, None, False)]])
        self.assertEqual(sorted(asked), [(101352, 1, 1), (101352, 1, 2), (101352, 2, 1)])      # not the one to come

    def test_french_subtitles_only_vidlink_has(self):
        # Panchayat, December 2026: a few episodes asked, what they have is taken for their season's
        asked = []

        def more(refs):
            asked.extend(refs)
            return {(101352, s, e): {"fr", "en"} if s in (1, 3) and (s, e) != (1, 2) else {"en"} for _, s, e in refs}
        subs = {(s, e): {"en"} for s in (1, 2, 3) for e in range(1, 9)} | {(2, 1): {"fr", "en"}}
        langs = self.names(more_subtitles=more)["_more_french"](101352, subs)
        self.assertEqual(asked, [(101352, *x) for x in ((1, 1), (2, 2), (3, 1), (1, 2), (2, 3), (3, 2), (1, 3), (2, 4), (3, 3))])
        self.assertEqual(sorted(x for x, l in langs.items() if "fr" in l),
                         [(1, 1), (1, 3), (1, 4), (1, 5), (1, 6), (1, 7), (1, 8), (2, 1)] + [(3, e) for e in range(1, 9)])
        self.assertEqual(self.names()["_more_french"](101352, subs), subs)                   # it does not answer
        nobody = []
        self.names(more_subtitles=lambda refs: nobody.extend(refs) or {})["_more_french"](1, {(1, 1): {"fr"}})
        self.assertEqual(nobody, [])

    def test_a_season_no_list_knows_is_sampled(self):
        asked = []

        def players(*r):
            asked.append(r)
            return {"VF": [], "VOSTFR": [], "MULTI": [], "?": ["https://voe.sx/1"] if r[1] == 1 else []}
        lists = Answers(fstream={"success": True, "episodes": {"1": {"languages": {"VOSTFR": [{"url": "https://uqload.vc/1"}]}}}})
        langs, seasons = self.series(title_players=players)
        # (season 2: nothing found of its first episode, both offered as before)
        self.assertEqual((langs, seasons[0], sorted(asked)), (["VF", "VOSTFR"], [(1, ["VF"], True), (2, ["VF"], True)], [(101352, 1, 1), (101352, 2, 1)]))
        langs, seasons = self.series(title_players=players, _api=lists)      # both seasons have a list: nothing sampled
        self.assertEqual((langs, seasons[0], len(asked)), (["VOSTFR"], [(1, ["VOSTFR"], True), (2, None, True)], 2))


NOT_THERE, NO_BETTER, NO_SUBS = "Pas encore disponible sur movix", "Rien de mieux sur movix", "VO sur movix, mais sans sous-titres français"


def film(*audio, height=1080, subs=(), cut="a", **more):
    """A made-up video: its file holds this."""
    return {"audio": list(audio), "subs": list(subs), "height": height, "cut": cut, **more}


class Downloads(RunByNexus, unittest.TestCase):
    """A run of the script: every language movix has of a film or an episode, in one file, with the best picture (owner, January 2027: « ça
    télécharge tout, pas besoin de choisir, mais si le site n'a qu'une version, ça me le dit »). Made-up videos: what is said of them in JSON."""
    VF, VOSTFR, VOSTA = ("Panchayat/%s/Saison_1/E01_-_Gram_Panchayat_Phulera.mp4" % l for l in ("VF", "VOSTFR", "VOSTA"))

    def read(self, path):
        try:
            with open(os.path.join(self.d, path), encoding="utf-8") as f:
                seen = json.load(f)
        except (OSError, ValueError):
            return None
        tracks = lambda kind, langs: [fusion.Track(kind, l) for l in langs]
        return {"duration": 1200.0, "codec": "h264", "width": seen["height"] * 16 // 9, "bits": 8, "bandwidth": seen["height"] ** 2 * 5, **seen,
                "sounds": tracks("aac", seen["audio"]), "texts": tracks("subrip", seen["subs"])}

    def write(self, path, video):
        path = os.path.join(self.d, path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(video if isinstance(video, str) else json.dumps(video))

    def title(self, has, part, final, lang, top, clean, into, beat):
        """What download_title does with the videos movix has (`has`)."""
        vf, why, wanted = lang == "VF", NOT_THERE, [2160, 1440, 1080, 720, 480, 360] if top else [1080, 1440, 720, 2160, 480, 360]
        for x in sorted(has, key=lambda x: (wanted.index(x["height"]), len(x["audio"]))):
            sounds = sorted(x["audio"], key=lambda l: (l == "fre") != vf)
            if (sounds[0] == "fre") != vf or (clean and x.get("burned")):
                continue
            if beat and ((beat.get("both") and len(sounds) < 2) or not (
                    x["height"] >= beat["height"] if beat.get("as_good") else wanted.index(x["height"]) < wanted.index(beat["height"]))):
                why = NO_BETTER
                continue
            code = {"VOSTFR": "fr", "VOSTA": "en"}.get(lang)
            if code and not (x.get("burned") and not into) and code not in x.get("files", ("fr",)):
                why = NO_SUBS.replace("français", {"fr": "français", "en": "anglais"}[code])
                continue
            if into and x["cut"] != into.info["cut"]:
                return fusion.OTHER_CUT
            self.write(part, {**{k: into.info[k] for k in ("subs", "height", "cut")}, "audio": [*into.sounds, sounds[0]]} if into else {**x, "audio": sounds})
            if (code or (len(sounds) > 1 and "fr" in x.get("files", ("fr",)))) and not (x.get("burned") and not into):
                self.write(f"{os.path.splitext(final)[0]}.{code or 'fr'}{'' if into or len(sounds) > 1 else '.default'}.srt", SRT)
            return None
        return why

    def download(self, id_="movix:tv:7", lang="ALL", has=(), there=None, others=None, replace=None, original="hi", site_subtitles=None, **args):
        """Runs json_download: (what was looked for, the lines given to Nexus, the library's files, the code it ends with)."""
        looked = []

        async def one(part, final, asked, ref, original, item, both=False, runtime=None, out=True, top=False, clean=False, into=None, beat=None, fmt="mp4"):
            looked.append(asked + (" son" if into else " mieux" if beat else ""))
            self.ref, self.how = ref, {"both": both, "runtime": runtime, "out": out, "top": top, "fmt": fmt, "item": item}
            return has if isinstance(has, str) else self.title(has, part, final, asked, top, clean, into, beat)

        def offset(base, other, tracks=(0, 0)):
            a, b = self.read(base), self.read(other)
            return (0.0, None) if a["cut"] == b["cut"] else (None, fusion.OTHER_CUT)

        def put_together(base, other, late, part, tracks, item, info, theirs=(), fmt="mp4"):
            self.write(part, {**{k: info[k] for k in ("height", "cut")}, "audio": [l for _, _, l in tracks], "subs": [*info["subs"], *(t.lang for _, t in theirs)]})
            return {}

        def picture(path, *_):
            seen = self.read(path)
            return seen and {k: seen[k] for k in ("width", "height", "codec", "bandwidth", "duration", "audio")}
        with mock.patch.multiple(fusion, probe_film=self.read, offset=offset, put_together=put_together, rightly_made=lambda *a: True), \
                mock.patch.object(nexus_cli, "probe_picture", picture):
            mx = self.names(download_title=one, title_players=lambda *r: {"VF": [], "VOSTFR": [x for x in has if not isinstance(has, str) and x.get("burned")],
                                                                         "MULTI": [], "?": []},
                            site_subtitles=lambda code, *a, **k: site_subtitles, get_episodes=lambda _, s: [
                                {"num": 1, "title": "E01 - Gram Panchayat Phulera", "air_date": "2020-04-03", "runtime": 34},
                                {"num": 2, "title": "E02 - Épisode 2", "air_date": "2099-01-01"}])
            media = mx["_media"]
            mx["_media"] = lambda *a: {**media(), "original_language": original}

            async def nobody_s(*_):
                return None
            mx["player_subtitles"] = nobody_s
            for path, video in (there or {}).items():                # the files of the library
                self.write(path, video)
            at = lambda p: p if os.path.isabs(p) else os.path.join(self.d, p)
            replace = {k: [at(p) for p in ([v] if isinstance(v, str) else v)] for k, v in (replace or {}).items()}
            others = {("film" if "movie" in id_ else "1"): [[at(p), said] for p, said in (others or {}).items()]}
            args = types.SimpleNamespace(**{"download": id_, "lang": lang, "dest": self.d, "season": None, "episodes": "1", "folder": None, "quality": "1080p",
                                            "replace": replace and json.dumps(replace), "others": json.dumps(others), **args})
            lines, code = self.lines(lambda: asyncio.run(mx["json_download"](args)))
        files = {os.path.relpath(os.path.join(r, f), self.d): self.read(os.path.join(r, f)) for r, _, fs in os.walk(self.d) for f in fs}
        return looked, [l for l in lines if l["type"] not in ("progress", "item_start", "done")], files, code

    def told(self, line, *keys):
        line = {**line, "path": line.get("path") and os.path.relpath(line["path"], self.d)}
        return tuple(line.get(k) for k in keys)

    SRT = VF.replace(".mp4", ".fr.srt")

    def test_every_language_at_once(self):
        # purstream's « MULTI »: 25 series of 26 (January 2027)
        looked, (line,), files, code = self.download(has=[film("fre", "eng"), film("fre", height=720)])
        self.assertEqual((looked, sorted(files), code), (["VF"], [self.SRT, self.VF], 0))
        self.assertEqual(self.told(line, "type", "path", "quality", "langs", "joined", "missing"), ("item_done", self.VF, "1080p", ["VF", "VOSTFR"], None, None))
        # …and there is nothing left to take
        looked, (line,), files, code = self.download(has=[film("fre", "eng")], there={self.VF: film("fre", "eng"), self.SRT: SRT})
        self.assertEqual((looked, self.told(line, "type", "reason", "langs"), code), ([], ("item_skipped", "exists", ["VF", "VOSTFR"]), 0))

    def test_only_one_version_is_said(self):
        for has, lang, missing, path in (([film("fre")], "VF", "VOSTFR", self.VF), ([film("eng")], "VOSTFR", "VF", self.VOSTFR)):
            looked, (line,), files, code = self.download(has=has)
            self.assertEqual(self.told(line, "type", "path", "langs", "missing", "why"), ("item_done", path, [lang], [missing], NOT_THERE))
            self.assertEqual(code, 0)
            # The next time, nothing new: it is said again
            _, (line,), _, code = self.download(has=has, there={path: has[0], path.replace(".mp4", ".fr.default.srt"): SRT} if lang != "VF" else {path: has[0]})
            self.assertEqual(self.told(line, "type", "reason", "missing", "why"), ("item_skipped", "exists", [missing], NOT_THERE))
        # A French series has one, that is all there is to have
        _, (line,), _, _ = self.download(has=[film("fre")], original="fr")
        self.assertEqual(self.told(line, "langs", "missing"), (["VF"], None))
        # Without French subtitles, the English ones
        looked, (line,), files, _ = self.download(has=[film("eng", files=("en",))])
        self.assertEqual(self.told(line, "langs", "missing"), (["VOSTA"], ["VF"]))
        looked, (line,), files, _ = self.download(has=[film("fre"), film("eng", files=())])
        self.assertEqual(self.told(line, "langs", "missing", "why"), (["VF"], ["VOSTFR"], NO_SUBS))

    def test_two_sources_one_file(self):
        # The VF and the VO each in its own video, of one cut: the VF's picture, the other's sound
        looked, (line,), files, _ = self.download(has=[film("fre"), film("eng", height=720)])
        self.assertEqual((looked, sorted(files), files[self.VF]["audio"], files[self.VF]["height"]), (["VF", "VOSTFR son"], [self.SRT, self.VF], ["fre", "eng"], 1080))
        self.assertEqual(self.told(line, "type", "langs", "joined", "missing"), ("item_done", ["VF", "VOSTFR"], True, None))
        # The VO's picture is the finest: it takes the place of the VF's, which gives its sound
        looked, (line,), files, _ = self.download(has=[film("fre", height=480), film("eng")])
        self.assertEqual((looked, sorted(files)), (["VF", "VOSTFR mieux"], [self.SRT, self.VF]))
        self.assertEqual((sorted(files[self.VF]["audio"]), files[self.VF]["height"]), (["eng", "fre"], 1080))
        self.assertEqual(self.told(line, "path", "langs", "quality"), (self.VF, ["VF", "VOSTFR"], "1080p"))

    def test_what_cannot_be_made_one(self):
        # Another cut, with no stream of both: a file for each, and why
        looked, (line,), files, _ = self.download(has=[film("fre"), film("eng", cut="b")])
        self.assertEqual(([x for x in sorted(files) if x.endswith("mp4")], looked), ([self.VF, self.VOSTFR], ["VF", "VOSTFR son", "VOSTFR mieux", "VOSTFR"]))
        self.assertEqual(self.told(line, "langs", "apart", "missing"), (["VF", "VOSTFR"], fusion.OTHER_CUT, None))
        # A VOSTFR whose subtitles are on the picture, and nowhere else
        looked, (line,), files, _ = self.download(has=[film("fre"), film("eng", burned=True, files=())])
        self.assertEqual((sorted(files), looked), ([self.VF, self.VOSTFR], ["VF", "VOSTFR son", "VOSTFR"]))
        self.assertEqual(self.told(line, "langs", "apart"), (["VF", "VOSTFR"], fusion.WRITTEN_ON_IT))
        # (with them in a file: its sound joins the VF)
        looked, (line,), files, _ = self.download(has=[film("fre"), film("eng", burned=True)])
        self.assertEqual((sorted(files), files[self.VF]["audio"]), ([self.SRT, self.VF], ["fre", "eng"]))

    LIB = "Panchayat [tmdbid-7]/Season 01/Panchayat S01E01.mkv"

    def test_the_other_version_later(self):
        # « si je télécharge que une version et une prochaine fois une autre bah ça les fusionne »
        ask = {"there": {self.LIB: film("fre")}, "others": {self.LIB: "VF"}, "folder": "Panchayat [tmdbid-7]"}
        looked, (line,), files, code = self.download(has=[film("fre", "eng")], **ask)
        self.assertEqual((looked, files[self.LIB]["audio"], self.LIB.replace(".mkv", ".fr.srt") in files, code), (["VOSTFR son"], ["fre", "eng"], True, 0))
        self.assertEqual(self.told(line, "type", "path", "joined", "langs"), ("item_done", self.LIB, True, ["VF", "VOSTFR"]))
        # Of a poorer picture: the whole again with both, in its place
        looked, (line,), files, _ = self.download(has=[film("fre", "eng")], **{**ask, "there": {self.LIB: film("fre", height=360)}})
        name = self.LIB.replace(".mkv", ".mp4")
        self.assertEqual((looked, sorted(files), files[name]["height"]), (["VOSTFR mieux"], [self.LIB.replace(".mkv", ".fr.srt"), name], 1080))
        # The VF comes after a VOSTFR whose subtitles are on its picture: the VF's picture, and its sound if they are in a file too
        ask = {"there": {self.VOSTFR: film("eng", height=720)}, "others": {self.VOSTFR: "VOSTFR"}}
        looked, (line,), files, _ = self.download(has=[film("fre", height=480)], site_subtitles=SRT, **ask)
        self.assertEqual((looked, {k: (v or {}).get("audio") for k, v in files.items()}), (["VF"], {self.VOSTFR: ["fre", "eng"], self.VOSTFR.replace(".mp4", ".fr.srt"): None}))
        self.assertEqual(files[self.VOSTFR]["height"], 480)
        looked, (line,), files, _ = self.download(has=[film("fre", height=480)], **ask)
        self.assertEqual((sorted(files), self.told(line, "langs", "apart")), ([self.VF, self.VOSTFR], (["VF", "VOSTFR"], fusion.WRITTEN_ON_IT)))

    def test_two_files_there_become_one(self):
        there = {self.VF: film("fre", height=720), self.VOSTFR: film("eng"), self.VOSTFR.replace(".mp4", ".fr.default.srt"): SRT}
        looked, (line,), files, code = self.download(there=there, others={self.VF: "VF", self.VOSTFR: "VOSTFR"})
        self.assertEqual((looked, sorted(files), files[self.VOSTFR]["audio"]), ([], [self.VOSTFR.replace(".mp4", ".fr.srt"), self.VOSTFR], ["eng", "fre"]))
        self.assertEqual(self.told(line, "type", "path", "joined", "langs", "quality"), ("item_done", self.VOSTFR, True, ["VF", "VOSTFR"], "1080p"))
        # A film in 4K, and again in 1080p with the same sounds: somebody wanted both
        two = {"VF/Panchayat_2020.mp4": film("fre", "eng", height=2160), "Panchayat (2020) [tmdbid-7]/Panchayat (2020).mp4": film("fre", "eng")}
        looked, (line,), files, _ = self.download("movix:movie:7", there={**two, "VF/Panchayat_2020.fr.srt": SRT})
        self.assertEqual((looked, line["type"], len(files)), ([], "item_skipped", 3))

    def test_a_better_picture(self):
        # « The Big Bang Theory » in 360p: the same file, so the same episode in Nexus
        ask = {"there": {self.LIB: film("fre", height=360)}, "others": {self.LIB: "VF"}, "replace": {"1": self.LIB}}
        looked, (line,), files, code = self.download(has=[film("fre", "eng"), film("fre", "eng", height=2160)], **ask)
        self.assertEqual((looked, files[self.LIB]["height"], files[self.LIB]["audio"], code, self.how["fmt"]), (["VF mieux"], 1080, ["fre", "eng"], 0, "matroska"))
        self.assertEqual(self.told(line, "type", "path", "langs"), ("item_done", self.LIB, ["VF", "VOSTFR"]))
        # « 4K »: when it was asked only
        _, _, files, _ = self.download(has=[film("fre", "eng"), film("fre", "eng", height=2160)], quality="max", **ask)
        self.assertEqual((files[self.LIB]["height"], self.how["top"]), (2160, True))
        # A language is never lost: the finer picture has the VF only, its VO comes from the file there
        both = {**ask, "there": {self.LIB: film("fre", "eng", height=360), self.LIB.replace(".mkv", ".fr.srt"): SRT}}
        looked, (line,), files, _ = self.download(has=[film("fre")], **both)
        name = self.LIB.replace(".mkv", ".mp4")
        self.assertEqual((looked, sorted(files), files[name]["audio"], files[name]["height"]),
                         (["VF mieux", "VF mieux"], [self.LIB.replace(".mkv", ".fr.srt"), name], ["fre", "eng"], 1080))
        # …and is of another cut: the file there stays as it is
        _, (line,), files, _ = self.download(has=[film("fre", cut="b")], **both)
        self.assertEqual((sorted(files), files[self.LIB]["height"], self.told(line, "type", "reason")), (sorted(both["there"]), 360, ("item_skipped", "best")))
        # In the picture asked already, or nothing finer: not looked for, or said
        _, (line,), _, code = self.download(has=[film("fre", "eng", height=360)], **both)
        self.assertEqual((self.told(line, "type", "reason"), code), (("item_skipped", "best"), 0))
        fine = {**both, "there": {**both["there"], self.LIB: film("fre", "eng")}}
        looked, (line,), _, _ = self.download(has=[film("fre", "eng", height=2160)], **fine)
        self.assertEqual((looked, line["reason"]), ([], "best"))
        looked, _, files, _ = self.download(has=[film("fre", "eng", height=2160)], quality="max", **fine)
        self.assertEqual((looked, files[self.LIB]["height"]), (["VF mieux"], 2160))
        # Nothing works: the file stays, and it is an error
        _, (line,), files, code = self.download(has="Aucun lecteur", **ask)
        self.assertEqual((files[self.LIB]["height"], line["type"], code), (360, "error", 2))

    def test_what_another_account_has_is_not_replaced(self):
        # A « user » replaces the file it downloaded (the VF): the VOSTFR beside it is somebody else's. They may become one, its picture stays
        there = {self.VF: film("fre", height=360), self.VOSTFR: film("eng", height=480), self.VOSTFR.replace(".mp4", ".fr.default.srt"): SRT}
        looked, (line,), files, _ = self.download(has=[film("fre", "eng")], there=there, others={self.VF: "VF", self.VOSTFR: "VOSTFR"}, replace={"1": self.VF})
        self.assertEqual((looked, files[self.VOSTFR]["height"], sorted(files[self.VOSTFR]["audio"])), ([], 480, ["eng", "fre"]))
        looked, _, files, _ = self.download(has=[film("fre", "eng")], there=there, others={self.VF: "VF", self.VOSTFR: "VOSTFR"}, replace={"1": [self.VF, self.VOSTFR]})
        self.assertEqual((looked, files[self.VOSTFR]["height"]), (["VF mieux"], 1080))

    def test_an_interrupted_join_goes_on(self):
        # Nexus was stopped once the finer picture was there, before the two were made one
        new = os.path.join(os.path.dirname(self.VOSTFR), ".nouveau-" + os.path.basename(self.VOSTFR))
        looked, _, files, _ = self.download(there={self.VF: film("fre", height=360), new: film("eng"), new.replace(".mp4", ".fr.default.srt"): SRT}, others={self.VF: "VF"})
        self.assertEqual((looked, sorted(files), files[self.VF]["height"], sorted(files[self.VF]["audio"])), ([], [self.SRT, self.VF], 1080, ["eng", "fre"]))

    def test_a_film_and_an_episode(self):
        looked, (line,), files, code = self.download("movix:movie:7", "VOSTA", [film("hin", files=("en",))])
        self.assertEqual((looked, sorted(files), code), (["VOSTA"], ["VOSTA/Panchayat_2020.en.default.srt", "VOSTA/Panchayat_2020.mp4"], 0))
        self.assertEqual((self.ref, self.how), ((7, None, None), {"both": True, "runtime": None, "out": True, "top": False, "fmt": "mp4", "item": "Panchayat (2020)"}))
        self.assertEqual(self.told(line, "type", "langs", "missing"), ("item_done", ["VOSTA"], None))
        looked, _, files, code = self.download("movix:tv:101352", "vosta", [film("hin", files=("en",))], season="1")
        self.assertEqual((looked, self.VOSTA in files, self.ref, self.how["runtime"], self.how["item"], code), (["VOSTA"], True, (101352, 1, 1), 34, "S01E01", 0))

    def test_only_files_of_the_library(self):
        mx = self.names()
        read = lambda text: mx["_files_asked"](text, self.d, "Fichiers")
        for text in ("[1]", "{", '{"1": 3}', '{"1": [["/etc/x.mp4", "VF"]]}', '{"x": []}', '{"film": "/etc/passwd"}', json.dumps({"1": [[f"{self.d}/a.mp4", 3]]}),
                     json.dumps({"1": [[f"{self.d}/a.mp4", "VF", True, 1]]}), json.dumps({"1": f"{self.d}/../x.mp4"}), json.dumps({"film": f"{self.d}/a.txt"})):
            with self.assertRaises(SystemExit, msg=text):
                self.lines(lambda: read(text))
        self.write("a.mp4", "x")
        asked = json.dumps({"1": [[f"{self.d}/a.mp4", None]], "2": f"{self.d}/a.mp4", "3": [f"{self.d}/gone.mp4"]})
        self.assertEqual((read(asked), read(None)), ({1: [(f"{self.d}/a.mp4", None)], 2: [(f"{self.d}/a.mp4", None)], 3: []}, {}))

    def test_why_not_is_said(self):
        _, lines, files, code = self.download(season="1", episodes="1,2")
        self.assertEqual([(l["type"], l["message"]) for l in lines], [("error", NOT_THERE), ("error", f"{NOT_THERE} (sortie le 2099-01-01)")])
        self.assertEqual((files, code), ({}, 2))
        # The VO's reason says more than « Pas de VF », and the choices it speaks of were tried
        _, (line,), _, _ = self.download(has="Pas de sous-titres français pour ce titre : prends-le en VOSTA (sous-titres anglais)")
        self.assertEqual(line["message"], "Pas de sous-titres français pour ce titre")
        with self.assertRaises(SystemExit):
            self.download("movix:movie:7", "VO")


class OneFilePerFilm(unittest.TestCase):
    """A film asked in VF when its VOSTFR is there (or the other way round): one file with both sounds."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(self.d, ignore_errors=True))

    def touch(self, rel, body=b"x"):
        p = os.path.join(self.d, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f:
            f.write(body)
        return p

    def test_the_film_files_there(self):
        sc = movix()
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
        sc = movix()
        holds = lambda path, info: "".join(k[0] if k == "vo" else k + " " for k, v in sc["film_versions"](path, info).items() if v)
        vo = self.touch("Film (2008) [tmdbid-1]/Film (2008).mp4")
        self.assertEqual(sc["film_versions"](vo, {"audio": ["eng"]}), {"VF": False, "VOSTFR": False, "VOSTA": False, "vo": True})   # no subtitles
        self.touch("Film (2008) [tmdbid-1]/Film (2008).fr.default.srt")
        self.touch("Film (2008) [tmdbid-1]/Film (2008).fr.forced.srt")
        self.assertEqual(holds(vo, {"audio": ["eng"]}), "VOSTFR v")
        self.assertEqual(holds(vo, {"audio": ["fre", "eng"]}), "VF VOSTFR v")
        self.assertEqual(sc["sidecars"](vo, "fr"), [os.path.join(self.d, "Film (2008) [tmdbid-1]", "Film (2008).fr.default.srt")])
        self.assertEqual(sc["sidecars"](vo, "en"), [])
        # Subtitles inside the file, English ones next to it
        self.assertEqual(holds(self.touch("a/Film (2008).mkv"), {"audio": ["hin"], "subs": ["fre"]}), "VOSTFR v")
        vosta = self.touch("b/Film (2008).mp4")
        self.touch("b/Film (2008).en.default.srt")
        self.assertEqual(holds(vosta, {"audio": ["hin"]}), "VOSTA v")
        # No language in the file: its name, the language the download asked, else French
        self.assertEqual(holds(self.touch("VOSTFR/film_2008.mp4"), {"audio": [None]}), "VOSTFR v")
        self.assertEqual(holds(self.touch("VF/film_2008.mp4"), {"audio": [None]}), "VF ")
        self.assertEqual(holds(self.touch("x/Film (2008).mp4"), {"audio": []}), "VF ")
        for lang, expected in (("VOSTFR", "VOSTFR v"), ("VOSTA", "v"), ("VF", "VF ")):
            hinted = self.touch(f"y{lang}/Film (2008).mp4")
            with open(os.path.join(self.d, f"y{lang}", ".Film (2008).mp4.nexus.json"), "w") as f:
                json.dump({"tmdb_id": 1, "lang": lang}, f)
            self.assertEqual(holds(hinted, {"audio": [None]}), expected)     # (a VOSTA's subtitles are always a file)
        self.assertEqual(holds(self.touch("z/Film.2008.MULTi.mkv"), {"audio": [None, None]}), "VF v")
        self.assertEqual(sc["plain_subtitles"]("/f/Film (2008).fr.default.srt"), "/f/Film (2008).fr.srt")
        self.assertEqual(sc["iso3"]("fra"), "fre")
        self.assertEqual(sc["iso3"]("en"), "eng")
        self.assertIsNone(sc["iso3"]("und"))


@unittest.skipUnless(test_fusion.TOOLS, "ffmpeg and numpy are needed")
class FromMovixToTheLibrary(test_fusion.Studio, RunByNexus, unittest.TestCase):
    """A whole run on videos made here: a local server is purstream's host."""

    def stream(self, *sounds, size="1280x720"):
        """purstream's answer for an episode: a stream with these sounds apart, [(name, start…)]."""
        at = os.path.join(self.made, f"hls-{abs(hash((sounds, size)))}")
        if not os.path.isdir(at):
            whole = self.film("whole.mkv", *sounds, size=size)
            os.makedirs(at)
            hls = lambda name, what: ("-map", f"0:{what}", "-c", "copy", "-hls_time", "8", "-hls_playlist_type", "vod", f"{name}.m3u8")
            langs = ["fre" if x[0] == "fr" else "eng" for x in sounds]
            subprocess.run(["ffmpeg", "-v", "error", "-i", whole, *hls("v", "v"), *(x for i, l in enumerate(langs) for x in hls(l, f"a:{i}"))], cwd=at, check=True)
            with open(os.path.join(at, "master.m3u8"), "w", encoding="utf-8") as f:
                f.write("#EXTM3U\n" + "".join(f'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="{l}",LANGUAGE="{l}",URI="{l}.m3u8"\n' for l in langs) +
                        f'#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION={size},CODECS="avc1.64001f,mp4a.40.2",AUDIO="a"\nv.m3u8\n')
            os.remove(whole)
        name = "MULTI 1080p" if len(sounds) > 1 else "VF 1080p" if sounds[0][0] == "fr" else "VOSTFR 1080p"
        return {"name": name, "url": f"{self.base}/{os.path.basename(at)}/master.m3u8"}

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        quiet = type("Quiet", (http.server.SimpleHTTPRequestHandler,), {"log_message": lambda *a: None})
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(quiet, directory=cls.made))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.server.shutdown)
        nexus_cli.ALLOW_PRIVATE = True
        cls.addClassCleanup(setattr, nexus_cli, "ALLOW_PRIVATE", False)

    def run_it(self, *sources, others=(), fine=False, **args):
        """The episode asked, `sources` being what purstream has: (the lines given to Nexus, the library). fine: the file there is in 1080p."""
        def fetch(url, headers=None, **_):
            with urllib.request.urlopen(url) as r:
                return Res(r.read().decode(), url=url)

        async def nobody_s(*_):
            return None
        mx = self.names(_api=Answers(purstream={"sources": list(sources)}), _vodix_fetch=fetch, _ALLOW_PRIVATE=True, step=lambda *a: None, player_subtitles=nobody_s,
                        site_subtitles=lambda *a, **k: test_fusion.srt((11.5, 13, "Réplique")), get_episodes=lambda *_: [{"num": 1, "title": "E01 - Pilote", "runtime": 1}],
                        **({"fine_already": lambda *a: True} if fine else {}))
        args = types.SimpleNamespace(**{"download": "movix:tv:7", "lang": None, "dest": self.d, "season": "1", "episodes": "1", "folder": None, "quality": "1080p",
                                        "replace": None, "others": json.dumps({"1": [[p, said] for p, said in others]}), **args})
        with mock.patch("builtins.print"):
            lines, _ = self.lines(lambda: asyncio.run(mx["json_download"](args)))
        return [l for l in lines if l["type"] not in ("progress", "item_start", "done")], self.library()

    def names(self, **env):
        return movix(_media=lambda *a: {"title": "Panchayat", "year": 2020, "original_language": "en"}, FILMS_DIR=self.d, SERIES_DIR=self.d, **env)

    def test_the_vo_joins_the_vf_there(self):
        # The stream's video starts with the two seconds of a logo that the file there has not
        there = self.film("Panchayat/Season 01/Panchayat S01E01.mp4", ("fr",))
        (line,), files = self.run_it(self.stream(("fr", -2), ("vo", -2)), others=[(there, "VF")], fine=True)
        self.assertEqual((line["type"], line["path"], line["langs"], line["joined"], line["apart"]), ("item_done", there, ["VF", "VOSTFR"], True, None))
        self.assertEqual(files, ["Panchayat/Season 01/Panchayat S01E01.fr.srt", "Panchayat/Season 01/Panchayat S01E01.mp4"])
        seen = fusion.probe_film(there)
        self.assertEqual((seen["audio"], seen["width"]), (["fre", "eng"], 320))             # its picture stays
        self.in_time(there)
        with open(there.replace(".mp4", ".fr.srt"), encoding="utf-8") as f:
            self.assertRegex(f.read(), r"00:00:09,[45]\d\d --> 00:00:(10,9|11,0)\d+\nRéplique")          # on its clock too

    def test_nothing_there(self):
        (line,), files = self.run_it(self.stream(("fr", -2), ("vo", -2)))
        self.assertEqual((line["type"], line["langs"], files), ("item_done", ["VF", "VOSTFR"], ["Panchayat/VF/Saison_1/E01_-_Pilote.fr.srt", "Panchayat/VF/Saison_1/E01_-_Pilote.mp4"]))
        self.assertEqual(fusion.probe_film(line["path"])["audio"], ["fre", "eng"])
        self.in_time(line["path"])

    def test_two_videos_make_one(self):
        # A poor VOSTFR there, its subtitles on its picture; movix has the VF in a fine one, which starts three seconds later
        there = self.film("Panchayat/VOSTFR/Saison_1/e1.mp4", ("vo",))
        (line,), files = self.run_it(self.stream(("fr", -3)), others=[(there, "VOSTFR")])
        self.assertEqual((line["type"], line["path"], line["langs"], line["joined"]), ("item_done", there, ["VF", "VOSTFR"], True))
        self.assertEqual(files, ["Panchayat/VOSTFR/Saison_1/e1.fr.srt", "Panchayat/VOSTFR/Saison_1/e1.mp4"])
        seen = fusion.probe_film(there)
        self.assertEqual((seen["audio"], seen["width"]), (["fre", "eng"], 1280))
        self.in_time(there)


class StreamAddresses(unittest.TestCase):
    def test_never_the_server_network(self):
        ok = movix()["_stream_ok"]
        self.assertTrue(ok("https://vodix.top/media/x/index.m3u8"))
        for bad in ("http://vodix.top/x.m3u8", "https://127.0.0.1/x.m3u8", "https://192.168.1.2/x.m3u8",
                    "https://localhost/x.m3u8", "https://nas.local/x.m3u8", "https://intranet/x.m3u8"):
            self.assertFalse(ok(bad), bad)


if __name__ == "__main__":
    unittest.main()
