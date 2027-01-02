"""fusion.py (sounds and pictures made here, no network): run with python3 -m unittest discover downloaders"""
import contextlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fusion  # noqa: E402
import nexus_cli  # noqa: E402

np = fusion.np
TOOLS = bool(np and shutil.which("ffmpeg") and shutil.which("ffprobe"))
RATE, LENGTH = 16000, 64                 # the made-up episode: its seconds


def notes(seed, seconds, low, high, pauses=0.0):
    """Notes that start anywhere, six a second: music and noises, or (with pauses) somebody who talks."""
    rng, n = np.random.default_rng(seed), int(seconds * RATE)
    out = np.zeros(n + 2 * RATE, np.float32)
    starts = np.cumsum(rng.exponential(1 / 6, int(seconds * 6)))
    silent = rng.random(int(seconds // 2) * 2 + 99) < pauses
    for at in starts[starts < seconds - 1]:
        if not silent[int(at // 2)]:
            k = np.arange(int(rng.uniform(0.05, 0.5) * RATE))
            i = int(at * RATE)
            out[i:i + len(k)] += (np.sin(2 * np.pi * rng.uniform(low, high) * k / RATE) * np.exp(-k / RATE * 6) * rng.uniform(0.3, 2)).astype(np.float32)
    return out[:n]


def srt(*cues):
    def clock(s):
        return f"{int(s // 3600):02d}:{int(s // 60 % 60):02d}:{int(s % 60):02d},{round(s % 1 * 1000):03d}"
    return "\n".join(f"{i}\n{clock(a)} --> {clock(b)}\n{text}\n" for i, (a, b, text) in enumerate(cues, 1))


@contextlib.contextmanager
def quietly():
    """What the scripts say to people stays out of the tests' output. The JSON lines given to Nexus: what it yields."""
    said = []
    with mock.patch.object(nexus_cli, "emit", lambda kind, **fields: said.append({"type": kind, **fields})), \
            mock.patch("builtins.print"):
        yield said


class MovedSubtitles(unittest.TestCase):
    def test_their_clock(self):
        text = srt((1, 2.5, "Avant"), (10, 12, "Bonjour,\nça va ?"), (3599.5, 3601, "Fin"))
        late = fusion.moved_text(text, 2.25)
        self.assertIn("00:00:12,250 --> 00:00:14,250\nBonjour,\nça va ?", late)
        self.assertIn("01:00:01,750 --> 01:00:03,250", late)
        early = fusion.moved_text(text, -11)
        self.assertNotIn("Avant", early)                         # over before the film starts
        self.assertIn("00:00:00,000 --> 00:00:01,000\nBonjour", early)
        self.assertEqual(fusion.moved_text(text, 0), text)

    def test_the_other_kinds(self):
        vtt = "WEBVTT\n\nNOTE rien\n\n00:59.500 --> 01:01.000 align:start\nSalut\n"
        self.assertEqual(fusion.moved_text(vtt, 1.5), "WEBVTT\n\nNOTE rien\n\n01:01.000 --> 01:02.500 align:start\nSalut\n")
        ass = "[Events]\nFormat: Layer, Start, End\nDialogue: 0,0:00:01.00,0:00:02.00,Un\nDialogue: 0,0:00:09.50,0:00:12.00,Deux"
        self.assertEqual(fusion.moved_text(ass, -3.25), "[Events]\nFormat: Layer, Start, End\nDialogue: 0,0:00:06.25,0:00:08.75,Deux")


class Pictures(unittest.TestCase):
    def test_the_finest_first(self):
        def kept(*pictures):
            return min(range(len(pictures)), key=lambda i: fusion.finest_first(pictures[i]))
        full = {"width": 1920, "height": 1080, "codec": "h264", "bandwidth": 6e6}
        self.assertEqual(kept({**full, "width": 1280, "height": 720}, full), 1)
        self.assertEqual(kept(full, {**full, "bandwidth": 9e6}), 1)
        self.assertEqual(kept(full, {**full, "codec": "hevc", "bandwidth": 5e6}), 1)          # shows more with less
        self.assertEqual(kept(full, {**full, "codec": "av1", "bandwidth": 9e6}), 0)           # few devices play it
        self.assertEqual(kept(full, {**full, "bits": 10, "bandwidth": 9e6}), 0)
        self.assertEqual(kept({}, full), 1)


class Studio:
    """Videos of an episode made here, for the library in `self.d` (test_movix.py too)."""

    @classmethod
    def setUpClass(cls):
        cls.made = tempfile.mkdtemp()
        music = notes(1, LENGTH + 20, 90, 3800) * 0.5
        cls.sounds = {"fr": music + notes(2, LENGTH + 20, 150, 2500, 0.3), "vo": music + notes(3, LENGTH + 20, 150, 2500, 0.3),
                      "other": notes(4, LENGTH + 20, 90, 3800)}

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.made)

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.d)

    def sound(self, name, start=0.0, cut=None):
        """A sound from second `start` of the film (below 0: silence first); cut: (second, how many go)."""
        x = self.sounds[name]
        if cut:
            x = np.concatenate([x[:int(cut[0] * RATE)], x[int(sum(cut) * RATE):]])
        x = x[int(start * RATE):] if start >= 0 else np.concatenate([np.zeros(int(-start * RATE), np.float32), x])
        return (x[:LENGTH * RATE] / 16).astype(np.float32).tobytes()

    def film(self, path, *sounds, size="320x180", langs=(), subtitles=(), codec="aac"):
        """A video file in the library: made once for each kind, then copied."""
        ends = os.path.splitext(path)[1]
        key = os.path.join(self.made, f"{hash((sounds, size, langs, subtitles, codec))}{ends}")
        if not os.path.exists(key):
            args, maps = [], ["-map", "0:v"]
            for i, (name, *how) in enumerate(sounds, 1):
                raw = os.path.join(self.made, f"{hash((name, *how))}.raw")
                if not os.path.exists(raw):
                    with open(raw, "wb") as f:
                        f.write(self.sound(name, *how))
                args += ["-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", raw]
                maps += ["-map", f"{i}:a", *(["-metadata:s:a:%d" % (i - 1), f"language={langs[i - 1]}"] if langs else [])]
            for j, (lang, text) in enumerate(subtitles):
                file = os.path.join(self.made, f"{hash(text)}.srt")
                with open(file, "w", encoding="utf-8") as f:
                    f.write(text)
                args += ["-i", file]
                maps += ["-map", f"{len(sounds) + 1 + j}:s", f"-metadata:s:s:{j}", f"language={lang}"]
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s={size}:r=2:d={LENGTH}", *args, *maps, "-c:v", "libx264", "-preset",
                            "ultrafast", "-pix_fmt", "yuv420p", "-c:a", codec, "-c:s", "srt" if ends == ".mkv" else "mov_text", key], check=True)
        path = os.path.join(self.d, path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        shutil.copy(key, path)
        return path

    def beside(self, video, end, *cues):
        with open(os.path.splitext(video)[0] + end, "w", encoding="utf-8") as f:
            f.write(srt(*cues))

    def library(self):
        return sorted(os.path.relpath(os.path.join(at, n), self.d) for at, _, names in os.walk(self.d) for n in names)

    def in_time(self, path, tracks=(0, 1)):
        with quietly():
            late, why = fusion.offset(path, path, tracks)
        self.assertIsNone(why)
        self.assertAlmostEqual(late, 0, delta=0.04)


@unittest.skipUnless(TOOLS, "ffmpeg and numpy are needed")
class WithFfmpeg(Studio, unittest.TestCase):
    def fuse(self, *files, original="en"):
        with quietly() as said:
            made = fusion.fuse([fusion.Copy(*f) for f in files], self.d, "S01E01", original)
        self.said = [x.get("note") for x in said if x.get("note")]
        return made

    def test_where_a_sound_goes(self):
        vf = self.film("vf.mp4", ("fr",))
        with quietly():
            self.assertAlmostEqual(fusion.offset(vf, self.film("vo.mp4", ("vo",)))[0], 0, delta=0.02)
            self.assertAlmostEqual(fusion.offset(vf, self.film("late.mp4", ("vo", -7.3)))[0], -7.3, delta=0.02)
            self.assertAlmostEqual(fusion.offset(vf, self.film("early.mp4", ("vo", 4.6)))[0], 4.6, delta=0.02)
            self.assertEqual(fusion.offset(vf, self.film("cut.mp4", ("vo", 0, (30, 5))))[1], fusion.OTHER_CUT)
            self.assertEqual(fusion.offset(vf, self.film("other.mp4", ("other",)))[1], fusion.NOTHING_ALIKE)
            with mock.patch.object(fusion, "np", None):
                self.assertEqual(fusion.offset(vf, vf), (None, fusion.NO_NUMPY))

    def test_why_they_slip(self):
        def why(*delays):
            return fusion._why_apart({100 + 400 * i: (x, 9) for i, x in enumerate(delays)})
        self.assertEqual(why(0.1, 0.5, 0.9, 1.31, 1.7), fusion.OTHER_SPEED)
        self.assertEqual(why(0, 0, 20, 20, 20), fusion.OTHER_CUT)

    def test_a_vostfr_joins_the_vf(self):
        vf = self.film("VF/Saison_1/e1.mp4", ("fr",), size="1280x720")
        vo = self.film("VOSTFR/Saison_1/e1.mp4", ("vo", -3.2))
        self.beside(vo, ".fr.default.srt", (13.2, 15, "Réplique"))
        made = self.fuse((vf, "VF"), (vo, "VOSTFR"))
        self.assertEqual(made, fusion.Made(vf, (vo,)))
        self.assertEqual(self.library(), ["VF/Saison_1/e1.fr.srt", "VF/Saison_1/e1.mp4"])         # its folders are gone
        info = fusion.probe_film(vf)
        self.assertEqual((info["audio"], info["width"]), (["fre", "eng"], 1280))
        self.assertAlmostEqual(info["duration"], LENGTH, delta=0.3)
        self.in_time(vf)
        with open(os.path.splitext(vf)[0] + ".fr.srt", encoding="utf-8") as f:
            self.assertIn("00:00:10,000 --> 00:00:11,800\nRéplique", f.read().replace("09,99", "10,00"))
        self.assertEqual(self.said, ["Comparaison des deux sons…", "Réunion des deux fichiers…", "Vérification…"])

    def test_the_finest_picture_stays(self):
        vf = self.film("Film (2020)/Film (2020) - VF.mp4", ("fr", 2.5), langs=("fre",))
        vo = self.film("Film (2020)/Film (2020).mkv", ("vo",), size="1280x720", langs=("eng",), subtitles=(("fre", srt((5, 6, "Oui"))),))
        self.assertEqual(self.fuse((vf,), (vo,)), fusion.Made(vo, (vf,)))
        self.assertEqual(self.library(), ["Film (2020)/Film (2020).mkv"])
        info = fusion.probe_film(vo)
        self.assertEqual((info["audio"], info["subs"], info["width"]), (["eng", "fre"], ["fre"], 1280))
        self.in_time(vo)

    def test_text_inside_goes_beside_an_mp4(self):
        vf = self.film("Film.mp4", ("fr",), size="1280x720", langs=("fre",))
        vo = self.film("Film - VO.mkv", ("vo", -3), langs=("eng",), subtitles=(("fre", srt((13, 14, "Oui"))), ("eng", srt((13, 14, "Yes")))))
        self.assertEqual(self.fuse((vf,), (vo,)).path, vf)
        self.assertEqual(self.library(), ["Film.en.srt", "Film.fr.srt", "Film.mp4"])
        with open(os.path.join(self.d, "Film.fr.srt"), encoding="utf-8") as f:
            self.assertRegex(f.read(), r"00:00:(10,0|09,9)\d+ --> 00:00:1[01],\d+\nOui")

    def test_subtitles_on_the_picture(self):
        vf, vo = self.film("VF/e1.mp4", ("fr",)), self.film("VOSTFR/e1.mp4", ("vo",), size="1280x720")
        before = self.library()
        self.assertEqual(self.fuse((vf, "VF"), (vo, "VOSTFR")), fusion.Made(why=fusion.WRITTEN_ON_IT))
        self.assertEqual(self.library(), before)
        # The VF has the subtitles the VO lacks: only its sound is missing, never its picture
        self.beside(vf, ".fr.srt", (10, 11, "Oui"))
        self.assertEqual(self.fuse((vf, "VF"), (vo, "VOSTFR")), fusion.Made(vf, (vo,)))
        self.assertEqual(self.library(), ["VF/e1.fr.srt", "VF/e1.mp4"])
        self.assertEqual(fusion.probe_film(vf)["width"], 320)

    def test_what_is_not_the_same_film_stays(self):
        vf, other = self.film("Film - VF.mp4", ("fr",), langs=("fre",)), self.film("Film - VO.mp4", ("other",), langs=("eng",))
        self.assertEqual(self.fuse((vf,), (other,)), fusion.Made(why=fusion.NOTHING_ALIKE))
        cut = self.film("Film - VO.mp4", ("vo", 0, (30, 5)), langs=("eng",))
        self.assertEqual(self.fuse((vf,), (cut,)), fusion.Made(why=fusion.OTHER_CUT))
        self.assertEqual(self.library(), ["Film - VF.mp4", "Film - VO.mp4"])

    def test_one_that_brings_nothing_goes(self):
        both = self.film("Film.mp4", ("fr",), ("vo",), size="1280x720", langs=("fre", "eng"))
        vf = self.film("Film - VF.mp4", ("fr", -2), langs=("fre",))
        weight = os.path.getsize(both)
        self.assertEqual(self.fuse((both,), (vf,)), fusion.Made(both, (vf,)))
        self.assertEqual((self.library(), os.path.getsize(both)), (["Film.mp4"], weight))

    def test_nothing_goes_when_the_file_is_not_right(self):
        vf, vo = self.film("Film - VF.mp4", ("fr",), langs=("fre",)), self.film("Film - VO.mp4", ("vo",), langs=("eng",))
        with mock.patch.object(fusion, "offset", lambda *a: (1.0, None)):                # a second wrong
            self.assertEqual(self.fuse((vf,), (vo,)), fusion.Made(why=fusion.FAILED))
        with mock.patch.object(fusion, "room_for", lambda *a: False):
            self.assertIn("Pas assez de place", self.fuse((vf,), (vo,)).why)
        with mock.patch.object(nexus_cli, "ffmpeg_download", lambda *a, **k: False):
            self.assertEqual(self.fuse((vf,), (vo,)).why, fusion.FAILED)
        self.assertEqual(self.library(), ["Film - VF.mp4", "Film - VO.mp4"])

    def run_it(self, *args):
        r = subprocess.run([sys.executable, fusion.__file__, *args], capture_output=True, text=True, timeout=120)
        return r, [json.loads(x) for x in r.stdout.splitlines()] if "--json" in args else r.stdout

    def test_run_by_nexus(self):
        vf = self.film("Série/VF/e1.mp4", ("fr",), size="1280x720")
        vo = self.film("Série/VOSTFR/e1.mp4", ("vo", -3.2))
        self.beside(vo, ".fr.default.srt", (13.2, 15, "Réplique"))
        gone = os.path.join(self.d, "Série/VF/e2.mp4")
        groups = [["S01E01", [[vf, "VF"], [vo, "VOSTFR"]], "en"], ["S01E02", [[gone, "VF"], [vf, "VOSTFR"]]]]
        r, lines = self.run_it("--json", "--join", json.dumps(groups), "--dest", self.d)
        self.assertEqual(r.returncode, 0, r.stderr)
        lines = [x for x in lines if x["type"] != "progress"]
        self.assertEqual([x["type"] for x in lines], ["item_start", "item_done", "item_start", "item_skipped", "done"])
        self.assertEqual({k: lines[1][k] for k in ("name", "path", "quality", "langs", "gone", "joined")},
                         {"name": "S01E01", "path": vf, "quality": "720p", "langs": ["VF", "VOSTFR"], "gone": [vo], "joined": True})
        self.assertGreater(lines[1]["freed"], 10_000)
        self.assertEqual((lines[3]["reason"], lines[4]["ok"], lines[4]["skipped"]), ("apart", 1, 1))
        # Only files of the library
        for asked in ([["x", [[vf, "VF"], ["/etc/passwd.mp4", "VF"]]]], [["x", [[vf, "VF"]]]], "x", []):
            r, lines = self.run_it("--json", "--join", json.dumps(asked), "--dest", self.d)
            self.assertEqual((r.returncode, lines[0]["type"]), (1, "error"))

    def test_run_by_hand(self):
        vf, vo = self.film("VF/Film.mp4", ("fr",), size="1280x720"), self.film("VOSTFR/Film.mp4", ("vo", -3.2))
        self.beside(vo, ".fr.default.srt", (13.2, 15, "Réplique"))
        out = os.path.join(self.d, "Film.mp4")
        r, said = self.run_it(vf, vo, "-o", out, "--langue-vo", "ja")
        self.assertIn("Terminé", said, r.stderr)
        self.assertEqual(self.library(), ["Film.fr.srt", "Film.mp4", "VF/Film.mp4", "VOSTFR/Film.fr.default.srt", "VOSTFR/Film.mp4"])
        self.assertEqual(fusion.probe_film(out)["audio"], ["fre", "jpn"])
        os.remove(out)
        r, _ = self.run_it(vf, vo, "-o", out, "--supprimer")
        self.assertEqual((r.returncode, self.library()), (0, ["Film.fr.srt", "Film.mp4", "VOSTFR/Film.fr.default.srt"]))


if __name__ == "__main__":
    unittest.main()
