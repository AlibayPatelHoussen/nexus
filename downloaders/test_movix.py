"""movix.py (no network): run with python3 -m unittest discover downloaders"""
import asyncio
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import types
import unittest
from unittest import mock
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nexus_cli  # noqa: E402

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
    same_video = staticmethod(lambda *a: 0.0)                     # what looks the same is
    same_film = staticmethod(lambda *a: 0.0)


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
        looked, taken = [], []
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
            self.assertEqual(os.path.exists(part), bool(taken) and taken[-1] not in fails)
        return looked, taken[-1] if taken and taken[-1] not in fails else None, why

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


class NexusMode(unittest.TestCase):
    """What Nexus reads of the script: a title's page (which languages), then its download."""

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

    env = {}

    def download(self, id_, lang, title, there=(), replace={}, others={}, goes=True, **args):
        asked = []

        async def one(part, final, asked_lang, ref, original, item, both=False, runtime=None, out=True, **how):
            asked.append((asked_lang, ref, original, item, both, runtime, out))
            self.how = how
            if title is not None:
                return title
            with open(part, "wb") as f:
                f.write(b"better")
        mx = self.names(download_title=one, get_episodes=lambda _, s: [
            {"num": 1, "title": "E01 - Gram Panchayat Phulera", "air_date": "2020-04-03", "runtime": 34},
            {"num": 2, "title": "E02 - Épisode 2", "air_date": "2099-01-01"}], **self.env)
        for path in there:                                       # the files of the library
            os.makedirs(os.path.dirname(os.path.join(self.d, path)), exist_ok=True)
            with open(os.path.join(self.d, path), "wb") as f:
                f.write(b"old")
        replace = {k: p if os.path.isabs(p) else os.path.join(self.d, p) for k, p in replace.items()}
        others = {"1": [[os.path.join(self.d, p), said, goes] for p, said in others.items()]}
        args = types.SimpleNamespace(**{"download": id_, "lang": lang, "dest": self.d, "season": None, "episodes": None, "folder": None,
                                        "quality": "1080p", "replace": replace and json.dumps(replace), "others": json.dumps(others), **args})
        lines, code = self.lines(lambda: asyncio.run(mx["json_download"](args)))
        files = sorted(os.path.relpath(os.path.join(r, f), self.d) for r, _, fs in os.walk(self.d) for f in fs if not f.startswith("."))
        return asked, [l for l in lines if l["type"] != "progress"], files, code

    def test_a_film_and_an_episode(self):
        asked, lines, files, code = self.download("movix:movie:7", "VOSTA", None)
        self.assertEqual(asked, [("VOSTA", (7, None, None), "hi", "Panchayat (2020)", True, None, True)])
        self.assertEqual((files, code, lines[-1]["ok"]), (["VOSTA/Panchayat_2020.mp4"], 0, 1))
        asked, lines, files, code = self.download("movix:tv:101352", "vosta", None, season="1", episodes="1")
        self.assertEqual(asked, [("VOSTA", (101352, 1, 1), "hi", "S01E01", True, 34, True)])           # (its other sound too)
        self.assertEqual((files, code), (["Panchayat/VOSTA/Saison_1/E01_-_Gram_Panchayat_Phulera.mp4"], 0))

    def content(self, path):
        with open(os.path.join(self.d, path), "rb") as f:
            return f.read()

    def test_the_picture_asked(self):
        self.download("movix:movie:7", "VF", None)
        self.assertEqual(self.how, {"top": False})
        self.download("movix:movie:7", "VF", None, quality="max")
        self.assertEqual(self.how, {"top": True})

    def test_a_better_picture_in_place_of_an_episode(self):
        # « The Big Bang Theory » in 360p: the same file, so the same episode in Nexus (« vu » kept); the others are left alone
        old = ["Panchayat [tmdbid-7]/Season 01/Panchayat S01E01.mp4", "Panchayat [tmdbid-7]/Season 01/Panchayat S01E02.mp4"]
        args = {"season": "1", "episodes": "1", "there": old, "replace": {"1": old[0]}}
        asked, lines, files, code = self.download("movix:tv:7", "VF", None, **args)
        self.assertEqual((len(asked), files, code, self.content(old[0]), self.content(old[1])), (1, old, 0, b"better", b"old"))
        self.assertEqual(self.how, {"top": False, "beat": {"both": False}, "fmt": "mp4"})
        self.assertEqual([(l["type"], l.get("path")) for l in lines[:-1]], [("item_start", None), ("item_done", os.path.join(self.d, old[0]))])
        # Nothing better, or nothing that works: the file stays, and it is said
        _, lines, files, code = self.download("movix:tv:7", "VF", "Rien de mieux sur movix", **args)
        self.assertEqual((files, self.content(old[0]), code, lines[1]["type"], lines[1]["reason"]), (old, b"old", 0, "item_skipped", "best"))
        _, lines, files, code = self.download("movix:tv:7", "VF", "Aucun lecteur", **args)
        self.assertEqual((files, self.content(old[0]), code, lines[1]["type"]), (old, b"old", 2, "error"))
        # In 1080p already (the job was paused, then went on): not looked for again, unless more is asked
        for quality, height, looked in (("1080p", 1080, 0), ("max", 1080, 1), ("max", 2160, 0), ("1080p", 720, 1)):
            probed = lambda path, *a: {**video(f"{height * 16 // 9}x{height}")[0], "duration": 1200.0, "audio": ["fre"]}
            with mock.patch.object(nexus_cli, "probe_picture", probed):
                asked, lines, files, code = self.download("movix:tv:7", "VF", "Rien de mieux sur movix", quality=quality, **args)
            self.assertEqual((len(asked), lines[1]["reason"], lines[1]["path"], code), (looked, "best", os.path.join(self.d, old[0]), 0), (quality, height))

    def test_a_better_picture_in_place_of_a_film(self):
        film = "Panchayat (2020) [tmdbid-7]/Panchayat (2020).mkv"
        asked, lines, files, code = self.download("movix:movie:7", "VF", None, there=[film], replace={"film": film})
        self.assertEqual((files, self.content(film), self.how["fmt"], asked[0][4]), ([film], b"better", "matroska", True))
        # An .avi becomes an .mp4 of its name
        old = "VF/Panchayat_2020.avi"
        _, lines, files, _ = self.download("movix:movie:7", "VF", None, there=[old], replace={"film": old})
        self.assertEqual((files, self.how["fmt"]), (["VF/Panchayat_2020.mp4"], "mp4"))

    # One file per episode, whatever its languages (owner, January 2027: 1.4 GB for the VF and as much for the VOSTFR)

    VF, VOSTFR = "Panchayat [tmdbid-7]/VF/Saison_1/E01.mp4", "Panchayat [tmdbid-7]/VOSTFR/Saison_1/E01.mp4"
    SUBS = VF.replace(".mp4", ".fr.srt")

    def join(self, lang, there, answer, title="Rien de mieux sur movix", holds={}, after=("fre", "eng"), **args):
        """An episode asked in `lang` with the files `there`. answer: add_language's, a path or why not; holds: {path: the sounds of the
        file} (else what Nexus says of it), `after`: those of the file it was added to."""
        now = dict(holds)
        self.joined = []

        async def add(watch_url, existing, asked, original, ref, item, more=(), top=False, told=None, beside=None):
            short = lambda p: p and os.path.relpath(p, self.d)
            self.joined.append((short(existing), asked, told, beside and (short(beside[0]), beside[1])))
            self.more, self.watch = more, (watch_url, ref, top)
            if isinstance(answer, tuple):
                return answer
            now[answer] = after
            return os.path.join(self.d, answer), None
        stream = {"sources": [{"name": "MULTI 720p", "url": "https://pur.example/s/1/1"}, {"name": "VF 720p", "url": "https://pur.example/vf"}]}
        self.env = {"add_language": add, "probe_film": lambda path: {"audio": now.get(os.path.relpath(path, self.d), [None]), "subs": []},
                    "_api": lambda path, params=None: stream if "purstream" in path else None}
        try:
            return self.download("movix:tv:7", lang, title, season="1", episodes="1", there=there, **{"folder": "Panchayat [tmdbid-7]", **args})
        finally:
            self.env = {}

    def test_a_language_joins_the_file_there(self):
        asked, lines, files, code = self.join("VOSTFR", [self.VF], self.VF, others={self.VF: "VF"})
        self.assertEqual((asked, self.joined, files, code), ([], [(self.VF, "VOSTFR", "VF", None)], [self.VF], 0))
        self.assertEqual([(l["type"], l.get("joined")) for l in lines], [("item_start", None), ("item_done", True), ("done", None)])
        # purstream's stream with both sounds, then Vodix's page if it must be
        self.assertEqual([x[:2] for x in self.more], [("https://pur.example/s/1/1", "MULTI")])
        self.assertEqual(self.watch, ("https://movix.ninja/watch/tv/7/s/1/e/1", (7, 1, 1), False))
        # Nothing has both, with as good a picture: a file of its own; no room, a host that stopped: said
        asked, lines, files, code = self.join("VOSTFR", [self.VF], (None, None), title=None, others={self.VF: "VF"})
        self.assertEqual((len(asked), len(files), code), (1, 2, 0))
        asked, lines, files, code = self.join("VOSTA", [self.VF], (None, "Pas assez de place"), others={self.VF: "VF"})
        self.assertEqual((asked, lines[1]["type"], lines[1]["message"], code), ([], "error", "Pas assez de place", 2))

    def test_a_file_that_has_the_language_already(self):
        ask = {"others": {self.VF: "MULTi"}, "holds": {self.VF: ["fre", "eng"]}}
        self.join("VOSTFR", [self.VF], self.VF, **ask)
        self.assertEqual(len(self.joined), 1)                                    # its VO, not its subtitles
        _, lines, _, code = self.join("VOSTFR", [self.VF, self.SUBS], self.VF, **ask)
        self.assertEqual((self.joined, code, lines[0]["type"], lines[0]["reason"], os.path.relpath(lines[0]["path"], self.d)),
                         ([], 0, "item_skipped", "exists", self.VF))

    def test_what_the_script_has_just_made(self):
        # The library does not know it yet
        made = "Panchayat/VF/Saison_1/E01_-_Gram_Panchayat_Phulera.mp4"
        self.join("VOSTFR", [made], made, folder=None)
        self.assertEqual(self.joined, [(made, "VOSTFR", "VF", None)])

    def test_two_files_become_one(self):
        both = [self.VF, self.SUBS, self.VOSTFR, self.VOSTFR.replace(".mp4", ".fr.default.srt")]
        ask = {"replace": {"1": self.VF}, "others": {self.VOSTFR: "VOSTFR"}}
        asked, lines, files, code = self.join("VF", both, self.VF, **ask)
        self.assertEqual((asked, self.joined, code), ([], [(self.VF, "VOSTFR", "VF", (self.VOSTFR, "VOSTFR"))], 0))
        self.assertEqual([(l["type"], l.get("joined")) for l in lines[1:2]], [("item_done", True)])
        self.assertEqual(files, [self.SUBS, self.VF])
        self.assertFalse(os.path.exists(os.path.join(self.d, "Panchayat [tmdbid-7]/VOSTFR")))                 # nor its empty folders
        # What the new one holds is read before the other goes: without its VO, both stay
        asked, lines, files, _ = self.join("VF", both, self.VF, after=["fre"], **ask)
        self.assertEqual((files, lines[1]["type"], lines[1]["reason"]), (sorted(both), "item_skipped", "best"))
        # Nothing to make one of: as before, the VF alone is looked for in a better picture
        asked, lines, files, _ = self.join("VF", both, (None, None), title=None, **ask)
        self.assertEqual((len(asked), files, self.content(self.VF), self.content(self.VOSTFR)), (1, sorted(both), b"better", b"old"))
        # The finest stays, with the language of the other
        finer = lambda path, *a: {**video("1920x1080" if "VOSTFR" in str(path) else "640x360")[0], "duration": 1200.0, "audio": [None]}
        with mock.patch.object(nexus_cli, "probe_picture", finer):
            _, _, files, _ = self.join("VF", both, self.VOSTFR, **ask)
        self.assertEqual(self.joined, [(self.VOSTFR, "VF", "VOSTFR", (self.VF, "VF"))])
        self.assertEqual(files, sorted(both[2:]))

    def test_a_file_the_other_makes_needless(self):
        # The one there has both: the VOSTFR beside it goes, then a finer picture is looked for
        both = [self.VF, self.SUBS, self.VOSTFR]
        ask = {"replace": {"1": self.VF}, "others": {self.VOSTFR: "VOSTFR"}, "holds": {self.VF: ["fre", "eng"]}}
        asked, lines, files, code = self.join("VF", both, (None, None), **ask)
        self.assertEqual((self.joined, files, len(asked), code), ([], [self.SUBS, self.VF], 1, 0))
        self.assertEqual((lines[1]["type"], lines[1]["joined"], self.how["beat"]["both"]), ("item_done", True, True))
        # Another account's file never goes
        asked, lines, files, code = self.join("VF", both, (None, None), goes=False, **ask)
        self.assertEqual((files, lines[1]["type"]), (sorted(both), "item_skipped"))

    def test_only_files_of_the_library_are_joined(self):
        mx = self.names()
        for text in ('[1]', '{', '{"1": 3}', '{"1": [["/etc/x.mp4", "VF", true]]}', '{"x": []}', json.dumps({"1": [[f"{self.d}/a.mp4", 3, True]]}),
                     json.dumps({"1": [[f"{self.d}/../x.mp4", "VF", True]]}), json.dumps({"1": [[f"{self.d}/a.txt", "VF", True]]})):
            with self.assertRaises(SystemExit, msg=text):
                self.lines(lambda: mx["_others"](text, self.d))
        gone = json.dumps({"1": [[f"{self.d}/gone.mp4", "VF", True]]})
        self.assertEqual((mx["_others"](gone, self.d), mx["_others"](None, self.d)), ({1: []}, {}))

    def test_only_files_of_the_library_are_replaced(self):
        outside = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, outside, True)
        for path in (os.path.join(outside, "x.mp4"), "../x.mp4", "VF/../../x.mp4", "VF/notes.txt"):
            with self.assertRaises(SystemExit, msg=path):
                self.download("movix:movie:7", "VF", None, replace={"film": path})
        for text in ("[1]", "{", '{"film": 3}', '{"x": "VF/a.mp4"}'):
            with self.assertRaises(SystemExit, msg=text):
                self.lines(lambda: movix()["_to_replace"](text, self.d))
        # Gone meanwhile: downloaded as usual
        asked, _, files, _ = self.download("movix:movie:7", "VF", None, replace={"film": "VF/gone.mp4"})
        self.assertEqual((files, self.how), (["VF/Panchayat_2020.mp4"], {"top": False}))

    def test_why_not_is_said(self):
        nothing = "Pas encore disponible sur movix"
        _, lines, files, code = self.download("movix:tv:101352", "VF", nothing, season="1", episodes="1,2")
        self.assertEqual([l["message"] for l in lines if l["type"] == "error"], [nothing, f"{nothing} (sortie le 2099-01-01)"])
        self.assertEqual((files, code), ([], 2))
        with self.assertRaises(SystemExit):
            self.download("movix:movie:7", "VO", None)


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
        self.assertEqual(sc["_iso3"]("fra"), "fre")
        self.assertEqual(sc["_iso3"]("en"), "eng")
        self.assertIsNone(sc["_iso3"]("und"))

    def flow(self, existing, info, lang, streams=(BASE,), files=None, subs_site=None, free=100 * 10 ** 9, same=True, labels=None, late=0.25, ref=(155, None, None),
             **args):
        calls, self.opened = [], 0
        formats = self.formats = []

        class Cli(NoNetwork):
            probe_picture = staticmethod(lambda path, *a: {k: info.get(k) for k in ("width", "height", "codec")} if info.get("width") else None)

            same_video = staticmethod(lambda path, url, sound, *a: late if same and url.endswith("stream-0.m3u8") else None)

            @staticmethod
            def ffmpeg_download(url, part, item, headers, more_inputs=(), output_args=(), fmt="mp4", late=None):
                calls.append((url, list(more_inputs), list(output_args)))
                self.late = late
                formats.append(fmt)
                with open(part, "wb") as f:
                    f.write(b"both")
                return True

        async def streams_of(url, original, wanted):
            self.wanted = wanted
            self.opened += 1
            return [(u, "MULTI") for u in streams]

        async def nobody_s(*_):
            return None
        wing = []
        files = files if files is not None else {
            BASE: MASTER, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8": "#EXTM3U\n" + "#EXTINF:6.0,\ns\n" * 1522,
            "https://vodix.top/media/9ph/e1f/tok/subtitles.json":
                json.dumps([{"label": "VFF Full (texte)", "language": "fre", "format": "text", "url": "sub-2.vtt"}]),
            "https://vodix.top/media/9ph/e1f/tok/sub-2.vtt": vtt(30)}
        labels = ({"MULTI": ["4K"]} if streams else {}) if labels is None else labels
        sc = movix(vodix_streams=streams_of, nexus_cli=Cli, probe_film=lambda p: info, step=lambda *a: None, vodix_labels=lambda *a: labels,
                   site_subtitles=lambda *a, **k: wing.append((a, k)) or subs_site, player_subtitles=nobody_s)
        fetch = lambda url, **kw: Res(files[url], url=url) if url in files else Res("no", 404, url)
        # (`free`: not the disk of this computer, MASTER's film weighs 7.5 GB)
        with mock.patch.object(shutil, "disk_usage", return_value=types.SimpleNamespace(free=free)):
            out = asyncio.run(sc["add_language"]("https://movix.ninja/watch/movie/155", existing, lang, "en",
                                                 ref, "The Dark Knight (2008)", fetch, **args))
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
                                       "-map", "0:a:0", "-metadata:s:a:1", "language=eng", "-disposition:a:1", "0", "-map", "0:s?"])
        self.assertEqual((len(calls), self.late), (2, 0.25))                                    # no video downloaded; the sound at its place
        with open(film, "rb") as f:
            self.assertEqual(f.read(), b"both")
        self.assertFalse(os.path.exists(subs))                                                  # not shown with the French sound
        self.assertTrue(os.path.exists(subs.replace(".fr.default.srt", ".fr.srt")))
        self.assertEqual([n for n in os.listdir(os.path.dirname(film)) if n.startswith(".")], [])

    def test_an_episode_goes_on_in_the_language_it_had(self):
        # The sound asked comes second: nothing changes for those who watch the series in the other one
        there = {"duration": 9133.0, "codec": "hevc", "width": 3840, "height": 2160, "audio": [None]}
        order = lambda args: [x[len("language="):] for x in args if x.startswith("language=")]
        vf = self.touch("Dark/VF/Saison_1/E01.mp4", b"vf")
        (path, why), calls, _ = self.flow(vf, there, "VOSTFR", ref=(1, 1, 1), told="VF")
        self.assertEqual((path, why, order(calls[1][2]), calls[1][2][-4:]), (vf, None, ["fre", "eng"], ["-disposition:a:1", "0", "-map", "0:s?"]))
        self.assertTrue(os.path.exists(vf.replace(".mp4", ".fr.srt")))
        # The whole again: the same. (Its only sound says « eng », the folder VF: a French dub all the same)
        (path, _), calls, _ = self.flow(vf, {**there, "audio": ["eng"], "height": 1600}, "VOSTFR", ref=(1, 1, 1), told="VF")
        self.assertEqual((path, len(calls), order(calls[0][2])), (vf, 1, ["fre", "eng"]))
        vo = self.touch("Dark/VOSTFR/Saison_1/E01.mp4", b"vo")
        (path, _), calls, _ = self.flow(vo, {**there, "height": 1600}, "VF", ref=(1, 1, 1), told="VOSTFR")
        self.assertEqual((path, order(calls[0][2])), (vo, ["eng", "fre"]))
        # Its subtitles were written on the picture: the ones of the new video are needed, else it is left as it is
        pages = {BASE: MASTER, HOME + "stream-0.m3u8": "#EXTM3U\n#EXTINF:9132,\ns\n"}
        self.assertEqual(self.flow(vo, {**there, "height": 1600}, "VF", ref=(1, 1, 1), told="VOSTFR", files=pages)[:2], ((None, None), []))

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

    def test_a_disk_without_room_leaves_the_film_there(self):
        film = self.touch("VF/the_dark_knight_2008.mp4", b"vf")
        other = {"duration": 9120.0, "codec": "h264", "width": 1920, "height": 800, "audio": [None]}
        (path, why), calls, _ = self.flow(film, other, "VOSTFR", free=7.5 * 10 ** 9)
        self.assertEqual((path, why), (None, "Pas assez de place sur le disque pour reprendre la vidéo avec les deux langues"))
        self.assertEqual(calls, [])
        with open(film, "rb") as f:
            self.assertEqual(f.read(), b"vf")

    def test_never_a_poorer_picture(self):
        # A 4K VF there (OxTorrent), its VOSTFR asked: what movix has in 1080p does not take its place (a file of its own then)
        film = self.touch("Film (2008) [tmdbid-155]/Film (2008).mkv", b"vf")
        uhd = {"duration": 7000.0, "codec": "hevc", "width": 3840, "height": 1600, "audio": ["fre"]}
        hd = MASTER.replace("RESOLUTION=3840x2160", "RESOLUTION=1920x1080")
        pages = {BASE: hd, HOME + "stream-0.m3u8": "#EXTM3U\n#EXTINF:6990,\ns\n", HOME + "subtitles.json": TheSoundAsked.FRENCH, HOME + "sub-2.vtt": vtt(30)}
        self.assertEqual(self.flow(film, uhd, "VOSTFR", files=pages)[:2], ((None, None), []))
        self.assertEqual(self.wanted[0], "4K")                          # …its 4K is asked for
        # Nor another cut: a file of two episodes, a longer version
        two = {**uhd, "width": 1280, "height": 720, "duration": 14000.0}
        self.assertEqual(self.flow(film, two, "VOSTFR", files=pages)[:2], ((None, None), []))

    def test_what_looks_the_same_may_not_be(self):
        # Two copies of a film, of one size and one length: the sound of one would slip on the other
        film = self.touch("VF/film_2008.mp4", b"vf")
        twin = {"duration": 9132.0, "codec": "hevc", "width": 3840, "height": 2160, "audio": ["fre"]}
        (path, why), calls, _ = self.flow(film, twin, "VOSTFR", same=False)
        self.assertEqual((path, why, calls[0][0], len(calls)), (film, None, HOME + "stream-0.m3u8", 1))         # the whole again
        # What is there is kept when it is finer
        finer = {**twin, "width": 3840, "height": 2160}
        pages = {BASE: MASTER.replace("RESOLUTION=3840x2160", "RESOLUTION=1280x720"), HOME + "stream-0.m3u8": "#EXTM3U\n#EXTINF:9132,\ns\n"}
        self.assertEqual(self.flow(film, finer, "VOSTFR", files=pages, same=False, subs_site=SRT)[:2], ((None, None), []))

    def test_the_finest_of_those_with_both_sounds(self):
        # purstream's stream does as well as Vodix's
        film, pulse = self.touch("VF/film_2008.mp4", b"vf"), "https://pur.example/movies/155"
        size = lambda wxh: MASTER.replace("RESOLUTION=3840x2160", f"RESOLUTION={wxh}")
        pages = {BASE: size("1280x720"), pulse: size("1920x1080"), **{h + "stream-0.m3u8": "#EXTM3U\n#EXTINF:6990,\ns\n" for h in (HOME, "https://pur.example/movies/")}}
        poor = {"duration": 7000.0, "codec": "h264", "width": 640, "height": 360, "audio": ["fre"]}
        ask = {"files": pages, "more": [(pulse, "MULTI")], "subs_site": SRT}
        (path, why), calls, _ = self.flow(film, poor, "VOSTFR", labels={"MULTI": ["720p"]}, **ask)
        self.assertEqual((path, why, calls[0][0], self.opened), (film, None, "https://pur.example/movies/stream-0.m3u8", 0))     # Vodix's page: for nothing
        # …unless it says it has better
        pages[pulse] = size("1280x720")
        pages[BASE] = size("1920x1080")
        (path, why), calls, _ = self.flow(film, poor, "VOSTFR", labels={"MULTI": ["1080p"]}, **ask)
        self.assertEqual((path, calls[0][0], self.opened, self.wanted[0]), (film, HOME + "stream-0.m3u8", 1, "1080p"))
        # The finest before the very video there: its picture gets better too
        pulse_there = {"duration": 6990.0, "codec": "hevc", "width": 1280, "height": 720, "audio": ["fre"]}
        (path, why), calls, _ = self.flow(film, pulse_there, "VOSTFR", labels={"MULTI": ["1080p"]}, **ask)
        self.assertEqual((path, calls[0][0], len(calls)), (film, HOME + "stream-0.m3u8", 1))

    def test_an_mkv_stays_an_mkv(self):
        # An OxTorrent VF (.mkv), VOSTFR asked: the film from Vodix keeps its name (same film in Nexus, progress kept)
        film = self.touch("Heat (1995) [tmdbid-949]/Heat (1995).mkv", b"vf")
        (path, why), calls, _ = self.flow(film, {"duration": 9100.0, "codec": "h264", "width": 1920, "height": 800, "audio": ["fre"]}, "VOSTFR")
        self.assertEqual(path, film)
        self.assertEqual(self.formats, ["matroska"])
        with open(film, "rb") as f:
            self.assertEqual(f.read(), b"both")
        avi = self.touch("VOSTFR/heat_1995.avi", b"vo")
        (path, why), calls, _ = self.flow(avi, {"duration": 9100.0, "codec": "mpeg4", "width": 1280, "height": 720, "audio": ["eng"]}, "VF")
        self.assertEqual(path, avi[:-4] + ".mp4")                     # HEVC does not go in an AVI
        self.assertEqual(self.formats, ["mp4"])
        self.assertFalse(os.path.exists(avi))

    def test_the_vo_there_only_its_subtitles_missing(self):
        film = self.touch("Film.2008.MULTi.mkv", b"multi")
        (path, why), calls, wing = self.flow(film, {"duration": 7000.0, "codec": "h264", "width": 1920, "height": 800,
                                                    "audio": ["fre", "eng"]}, "VOSTFR", subs_site=SRT)
        self.assertEqual((path, why), (film, None))
        self.assertEqual(calls, [])                                     # nothing downloaded
        self.assertEqual(wing, [(("fr", 155, None, None), {"duration": 7000.0})])
        self.assertTrue(os.path.exists(os.path.join(self.d, "Film.2008.MULTi.fr.srt")))

    def test_nothing_on_vodix(self):
        film = self.touch("VF/film_2008.mp4")
        self.assertEqual(self.flow(film, {"audio": [None]}, "VOSTFR", streams=())[0], (None, None))
        vo_only = MASTER.replace('NAME="VFF [DTS-HD MA 5.1]",LANGUAGE="fre"', 'NAME="Commentaires",LANGUAGE="eng"')
        (path, why), calls, _ = self.flow(film, {"audio": [None]}, "VOSTFR", files={BASE: vo_only})
        self.assertEqual((path, why, calls), (None, None, []))           # not both sounds: the film apart, as before

    def test_the_vosta_of_a_film_there(self):
        # In VOSTFR already: English subtitles beside the French ones, shown instead of them
        film = self.touch("VOSTFR/film_2008.mp4", b"vo")
        self.touch("VOSTFR/film_2008.fr.default.srt")
        info = {"duration": 7000.0, "codec": "h264", "width": 1920, "height": 800, "audio": ["hin"]}
        (path, why), calls, wing = self.flow(film, info, "VOSTA", subs_site="1\n00:00:01,000 --> 00:00:02,000\nHello\n")
        self.assertEqual((path, why, calls), (film, None, []))
        self.assertEqual(wing, [(("en", 155, None, None), {"duration": 7000.0})])
        self.assertEqual(sorted(os.listdir(os.path.dirname(film))), ["film_2008.en.default.srt", "film_2008.fr.srt", "film_2008.mp4"])
        (path, why), _, _ = self.flow(film, info, "VOSTA")
        self.assertEqual((path, why), (None, "La VO est là, mais pas de sous-titres anglais pour elle"))


@unittest.skipIf(not shutil.which("ffmpeg"), "ffmpeg missing")
class OneFilePerFilmWithFfmpeg(unittest.TestCase):
    """The French sound put in a real VO file (ffmpeg): same video, both sounds, French first."""

    def test_the_sound_joins_the_file(self):
        d = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(d, ignore_errors=True))
        film = os.path.join(d, "Film (2008).mp4")
        fre = os.path.join(d, "source-fre.m4a")
        run = lambda *a: subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *a], check=True)
        run("-f", "lavfi", "-i", "testsrc=size=320x180:rate=24", "-f", "lavfi", "-i", "sine=frequency=880", "-t", "4",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-metadata:s:a:0", "language=eng", film)
        run("-f", "lavfi", "-i", "sine=frequency=440", "-t", "4", "-c:a", "aac", fre)
        with open(os.path.join(d, "Film (2008).fr.default.srt"), "w") as f:
            f.write("1\n00:00:01,000 --> 00:00:02,000\nSalut\n")

        class Cli(NoNetwork):
            probe_picture = staticmethod(nexus_cli.probe_picture)

            @staticmethod
            def ffmpeg_download(url, part, item, headers=None, **how):
                # The sound from Vodix: a local file here; the rest is the real thing
                if url.startswith("https://"):
                    url, headers = fre, None
                return nexus_cli.ffmpeg_download(url, part, item, headers, **how)
        info = movix()["probe_film"](film)
        self.assertEqual((info["codec"], info["width"], info["audio"]), ("h264", 320, ["eng"]))
        master = MASTER.replace("RESOLUTION=3840x2160", "RESOLUTION=320x180").replace("hvc1.2.4.L150.90", "avc1.64000d")
        files = {BASE: master, "https://vodix.top/media/9ph/e1f/tok/stream-0.m3u8": "#EXTM3U\n#EXTINF:4.0,\ns\n"}

        async def streams_of(url, **_):
            return [(BASE, "MULTI")]
        sc = movix(vodix_streams=streams_of, nexus_cli=Cli, step=lambda *a: None)
        fetch = lambda url, **kw: Res(files[url], url=url) if url in files else Res("no", 404, url)
        path, why = asyncio.run(sc["add_language"]("https://movix.ninja/watch/movie/1", film, "VF", "en", (), "Film", fetch, more=[(BASE, "MULTI")]))
        self.assertEqual((path, why), (film, None))
        out = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type:stream_tags=language:stream_disposition=default",
                                         "-of", "json", film], capture_output=True, text=True).stdout)["streams"]
        self.assertEqual([(s["codec_type"], s.get("tags", {}).get("language"), s["disposition"]["default"]) for s in out],
                         [("video", "und", 1), ("audio", "fre", 1), ("audio", "eng", 0)])
        self.assertEqual(sc["film_versions"](film), {"VF": True, "VOSTFR": True, "VOSTA": False, "vo": True})
        self.assertEqual(sorted(os.listdir(d)), ["Film (2008).fr.srt", "Film (2008).mp4", "source-fre.m4a"])

    def episode(self, rate):
        """An episode there twice, a file for each language: (the folder, the VF, the VOSTFR), the second one's video at `rate` kb/s."""
        d = tempfile.mkdtemp()
        self.addCleanup(lambda: shutil.rmtree(d, ignore_errors=True))
        vf, vo = os.path.join(d, "VF/Saison_1/E01.mp4"), os.path.join(d, "VOSTFR/Saison_1/E01.mp4")
        for path, kbps, sound in ((vf, 300, 440), (vo, rate, 880)):
            os.makedirs(os.path.dirname(path))
            subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24,noise=alls=20:allf=t", "-f", "lavfi",
                            "-i", f"sine=frequency={sound}", "-t", "40", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", f"{kbps}k", "-g", "48",
                            "-pix_fmt", "yuv420p", "-c:a", "aac", path], check=True)
        for path, end in ((vf, ".fr.forced.srt"), (vo, ".fr.default.srt")):
            with open(path[:-4] + end, "w") as f:
                f.write(SRT)
        sc = movix(step=lambda *a: None, vodix_labels=lambda *a: {}, _api=lambda *a: None)
        files = [sc["There"](vf, "VF", True), sc["There"](vo, "VOSTFR", True)]
        out, old = io.StringIO(), nexus_cli._OUT
        nexus_cli._OUT = out
        try:
            answer = asyncio.run(sc["merge_files"]((1, 1, 1), files, "en", "S01E01", False, d))
        finally:
            nexus_cli._OUT = old
        return sc, answer, vf, sorted(os.path.relpath(os.path.join(r, f), d) for r, _, fs in os.walk(d) for f in fs), sorted(os.listdir(d))

    def test_two_files_of_one_video_become_one(self):
        sc, answer, vf, files, folders = self.episode(300)
        self.assertEqual(answer, (vf, True, None))
        self.assertEqual((files, folders), (["VF/Saison_1/E01.fr.forced.srt", "VF/Saison_1/E01.fr.srt", "VF/Saison_1/E01.mp4"], ["VF"]))
        self.assertEqual(sc["film_versions"](vf), {"VF": True, "VOSTFR": True, "VOSTA": False, "vo": True})
        info = sc["probe_film"](vf)
        self.assertEqual(info["audio"], ["fre", "eng"])
        self.assertAlmostEqual(info["duration"], 40, delta=0.2)

    def test_two_copies_stay_apart(self):
        # The same size, the same length, made by two sites: no stream has both here
        _, answer, _, files, folders = self.episode(280)
        self.assertEqual((answer, len(files), folders), ((None, False, None), 4, ["VF", "VOSTFR"]))


class StreamAddresses(unittest.TestCase):
    def test_never_the_server_network(self):
        ok = movix()["_stream_ok"]
        self.assertTrue(ok("https://vodix.top/media/x/index.m3u8"))
        for bad in ("http://vodix.top/x.m3u8", "https://127.0.0.1/x.m3u8", "https://192.168.1.2/x.m3u8",
                    "https://localhost/x.m3u8", "https://nas.local/x.m3u8", "https://intranet/x.m3u8"):
            self.assertFalse(ok(bad), bad)


if __name__ == "__main__":
    unittest.main()
