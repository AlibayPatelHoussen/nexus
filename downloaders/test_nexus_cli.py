"""Tests of the shared --json helpers (no network). Run: python3 -m unittest discover downloaders"""
import io
import json
import os
import random
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import nexus_cli  # noqa: E402


class Selection(unittest.TestCase):
    def test_ranges_and_lists(self):
        self.assertEqual(nexus_cli.parse_selection("1-3"), [1, 2, 3])
        self.assertEqual(nexus_cli.parse_selection("3,5-6"), [3, 5, 6])
        self.assertEqual(nexus_cli.parse_selection("5-3"), [3, 4, 5])

    def test_limited_to_available(self):
        self.assertEqual(nexus_cli.parse_selection("2-4", [1, 2, 3, 10]), [2, 3])
        self.assertEqual(nexus_cli.parse_selection("all", [3, 1, 2]), [1, 2, 3])
        self.assertEqual(nexus_cli.parse_selection(None, [1, 2]), [1, 2])

    def test_rejects_anything_else(self):
        for bad in ("1;rm -rf /", "$(id)", "1-", "abc"):
            with self.assertRaises(ValueError):
                nexus_cli.parse_selection(bad)


class Files(unittest.TestCase):
    def test_part_name_is_hidden_and_not_matched_by_episode_glob(self):
        with tempfile.TemporaryDirectory() as d:
            final = Path(d) / "ep001.mp4"
            part = nexus_cli.part_path(final)
            self.assertEqual(part.name, ".part-ep001.mp4")
            part.write_bytes(b"x")
            self.assertEqual(list(Path(d).glob("ep001.*")), [])
            self.assertTrue(nexus_cli.finish(part, final))
            self.assertTrue(final.exists() and not part.exists())

    def test_empty_part_is_not_kept(self):
        with tempfile.TemporaryDirectory() as d:
            final = Path(d) / "a.mp4"
            part = nexus_cli.part_path(final)
            part.write_bytes(b"")
            self.assertFalse(nexus_cli.finish(part, final))
            self.assertFalse(final.exists() or part.exists())


class Output(unittest.TestCase):
    def test_emit_writes_one_json_object_per_line(self):
        buf = io.StringIO()
        old = nexus_cli._OUT
        nexus_cli._OUT = buf
        try:
            nexus_cli.emit("progress", percent=42, speed="3.1 MB/s")
            nexus_cli.emit("done")
        finally:
            nexus_cli._OUT = old
        lines = [json.loads(line) for line in buf.getvalue().splitlines()]
        self.assertEqual(lines, [{"type": "progress", "percent": 42, "speed": "3.1 MB/s"}, {"type": "done"}])

    def test_human_units(self):
        self.assertEqual(nexus_cli.human_speed(3.1 * 1048576), "3.1 MB/s")
        self.assertEqual(nexus_cli.human_eta(125), "2m")
        self.assertEqual(nexus_cli.human_eta(3700), "1h01")


class SeriesFolder(unittest.TestCase):
    """One folder per series, whatever downloaded it (movix, OxTorrent, automatic downloads)."""
    OX = "Georgie & Mandy's First Marriage"
    MOVIX = "Georgie_&_Mandy's_First_Marriage"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, *parts, hint=None):
        f = self.root.joinpath(*parts)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
        if hint is not None:
            (self.root / parts[0] / ".nexus.json").write_text(json.dumps({"tmdb_id": hint}))
        return f

    def folder(self, title=OX, default=MOVIX, tmdb=258854):
        return nexus_cli.series_folder(self.root, title, default, tmdb)

    def test_new_series(self):
        self.assertEqual(self.folder(), self.root / self.MOVIX)

    def test_same_name_other_spelling(self):
        self.put(self.OX, "Season 1", "S01E01.mkv")
        self.assertEqual(self.folder(), self.root / self.OX)

    def test_second_folder_is_merged(self):
        self.put(self.OX, "S01", "S01E01.mkv", hint=258854)
        self.put(self.OX, "S01", "S01E02.mkv")
        self.put(self.MOVIX, "VF", "Saison_1", "Episode_3.mp4", hint=258854)
        self.assertEqual(self.folder(), self.root / self.OX)
        self.assertTrue((self.root / self.OX / "VF" / "Saison_1" / "Episode_3.mp4").exists())
        self.assertFalse((self.root / self.MOVIX).exists())
        self.assertEqual(self.folder(), self.root / self.OX)       # nothing left to merge

    def test_folder_renamed_for_jellyfin_wins(self):
        # Renamed by Nexus (« Titre (Année) [tmdbid-N] »): never merged into another folder
        jf = "Georgie & Mandy's First Marriage (2025) [tmdbid-258854]"
        self.put(jf, "Season 01", "Georgie & Mandy's First Marriage S01E01.mkv", hint=258854)
        self.put(self.MOVIX, "VF", "Saison_1", "Episode_2.mp4")
        self.put(self.MOVIX, "VF", "Saison_1", "Episode_3.mp4")
        self.assertEqual(self.folder(), self.root / jf)
        self.assertTrue((self.root / jf / "VF" / "Saison_1" / "Episode_3.mp4").exists())
        self.assertTrue((self.root / jf / "Season 01" / "Georgie & Mandy's First Marriage S01E01.mkv").exists())
        self.assertFalse((self.root / self.MOVIX).exists())
        # Found again by its name alone too
        (self.root / jf / ".nexus.json").unlink()
        self.assertEqual(self.folder(tmdb=None), self.root / jf)

    def test_french_title_changed(self):
        self.put("Georgie & Mandy : leur premier mariage", "VF", "Saison_1", "e1.mp4", hint=258854)
        self.assertEqual(self.folder(), self.root / "Georgie & Mandy : leur premier mariage")

    def test_other_series_with_the_same_name(self):
        self.put(self.OX, "S01E01.mkv", hint=1)
        self.assertEqual(self.folder(), self.root / self.MOVIX)

    def test_file_being_written_is_left_alone(self):
        self.put(self.OX, "S01E01.mkv", hint=258854)
        self.put(self.OX, "S01E02.mkv")
        part = self.put(self.MOVIX, "VF", "Saison_1", ".part-e3.mp4")
        self.assertEqual(self.folder(), self.root / self.OX)
        self.assertTrue(part.exists())

    def test_library_show_given_by_nexus(self):
        # Nexus found the show in the library (same TMDB series): that folder, as it is, nothing merged
        self.put("Mes séries Georgie", "S01E01.mkv")
        self.put(self.OX, "S01E02.mkv", hint=258854)
        self.assertEqual(nexus_cli.series_folder(self.root, self.OX, self.MOVIX, 258854, folder="Mes séries Georgie"),
                         self.root / "Mes séries Georgie")
        self.assertTrue((self.root / self.OX / "S01E02.mkv").exists())
        # Only a folder of dest, by its plain name: else found as before
        for bad in ("../x", "..", ".hidden", "-x", "Absent", "", None):
            self.assertIsNone(nexus_cli.library_folder(self.root, bad), bad)
            self.assertEqual(nexus_cli.series_folder(self.root, self.OX, self.MOVIX, 258854, folder=bad), self.root / self.OX)

    def test_torrent_release_folder(self):
        # The owner's server: a torrent folder at the root of /media/series, no .nexus.json
        rel = "Georgie.and.Mandys.First.Marriage.S02.MULTI.1080p.WEB.x264"
        for n in (1, 2, 3):
            self.put(rel, f"Georgie.and.Mandys.First.Marriage.S02E0{n}.mkv")
        self.put(self.MOVIX, "VF", "Saison_2", "Episode_22.mp4", hint=258854)
        self.assertEqual(self.folder(), self.root / self.MOVIX)          # named after the series: kept
        self.assertTrue((self.root / self.MOVIX / "Georgie.and.Mandys.First.Marriage.S02E01.mkv").exists())
        self.assertFalse((self.root / rel).exists())

    def test_release_title(self):
        rt = nexus_cli.release_title
        self.assertEqual(rt("Georgie.and.Mandys.First.Marriage.S02.MULTI.1080p"), "Georgie and Mandys First Marriage")
        self.assertEqual(rt("The.Office.US.Saison.3.FRENCH"), "The Office US")
        self.assertEqual(rt("Severance (2022)"), "Severance")
        self.assertEqual(rt("Georgie_&_Mandy's_First_Marriage"), "Georgie & Mandy's First Marriage")
        self.assertEqual(rt("1923"), "1923")

    def test_norm_title(self):
        self.assertEqual(nexus_cli.norm_title(self.OX), nexus_cli.norm_title(self.MOVIX))
        self.assertEqual(nexus_cli.norm_title("Élite"), nexus_cli.norm_title("elite"))


class Closeness(unittest.TestCase):
    """How close a site's result is to what was typed (scan-manga, films)."""

    def test_the_words_of_a_title(self):
        words = nexus_cli.words_of
        self.assertEqual(words("L'Île infernale"), ["l", "ile", "infernale"])
        self.assertEqual(words("Re:Zero kara Hajimeru…"), ["re", "zero", "kara", "hajimeru"])
        self.assertEqual((words("Rocky II"), words("rocky 2")), (["rocky", "2"], ["rocky", "2"]))
        self.assertEqual(words("X-Men, V pour Vendetta, moi"), ["x", "men", "v", "pour", "vendetta", "moi"])       # no number there
        self.assertEqual((words(None), words("進撃の巨人")), ([], []))

    def test_the_closest_first(self):
        close = nexus_cli.closeness
        self.assertEqual(close("one piece", ["One Piece"]), 4)
        self.assertEqual(close("rocky 2", ["Rocky II"]), 4)
        self.assertEqual(close("kon", ["K-ON!"]), 4)
        self.assertEqual(close("solo", ["Solo Leveling"]), 3)
        self.assertEqual(close("one punch man", ["One-Punch-Man : Remake"]), 3)
        self.assertEqual(close("dandadan", ["Dan Da Dan : couleur"]), 2)
        self.assertEqual(close("jujutsu kaizen", ["Jujutsu Kaisen"]), 1.5)                # typed nearly so
        self.assertEqual(sorted(["Solo Leveling: Ragnarok", "Solo Leveling", "Solo Max"], key=lambda t: -close("solo levelling", [t])),
                         ["Solo Leveling", "Solo Leveling: Ragnarok", "Solo Max"])        # the fewer other words, the closer
        self.assertEqual(close("la vie est belle", ["La Vie en rose"]), 1 / 3)            # « la » tells no title from another
        self.assertEqual((close("dan", ["Dandadan"]), close("dan", ["Blue Dancer"])), (2, 0))
        self.assertEqual(close("les gouttes de dieu", ["Les Dieux de la guerre"]), 0.5)
        self.assertEqual(close("berserk", ["Claymore", None, "Berserk"]), 4)              # the best of its names
        self.assertEqual(close("berserk", []), 0)
        self.assertEqual(close("進撃の巨人", ["L'Attaque des Titans"]), nexus_cli.CLOSE)     # the site's own order


class YtdlpErrors(unittest.TestCase):
    """The owner sees why a YouTube download failed, not just « impossible »."""

    def test_reasons(self):
        r = nexus_cli.ytdlp_reason
        self.assertIn("robot", r("ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you’re not a bot. Use --cookies-from-browser"))
        self.assertIn("robot", r("ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot"))
        self.assertEqual(r("ERROR: [youtube] dQw4w9WgXcQ: Private video. Sign in if you've been granted access"), "Vidéo privée")
        self.assertIn("mettre à jour", r("ERROR: [youtube] abc: nsig extraction failed: Some formats may be missing"))
        self.assertIn("trop ancien", r("ERROR: [youtube] abc: Requested format is not available"))
        self.assertEqual(r("ERROR: [youtube] dQw4w9WgXcQ: Something new"), "Something new")
        self.assertIsNone(r(None))

    def test_last_error_is_kept(self):
        with tempfile.TemporaryDirectory() as d:
            fake = Path(d) / "yt-dlp"
            fake.write_text("#!/bin/sh\necho 'WARNING: x' >&2\necho 'ERROR: [youtube] dQw4w9WgXcQ: Video unavailable' >&2\nexit 1\n")
            fake.chmod(0o755)
            old = os.environ["PATH"]
            os.environ["PATH"] = f"{d}:{old}"
            err = sys.stderr
            sys.stderr = io.StringIO()
            try:
                code, _ = nexus_cli.ytdlp_run(["https://youtu.be/dQw4w9WgXcQ"], "x")
            finally:
                os.environ["PATH"] = old
                logged, sys.stderr = sys.stderr.getvalue(), err
        self.assertEqual(code, 1)
        self.assertEqual(nexus_cli.ytdlp_reason(nexus_cli.last_ytdlp_error), "Vidéo indisponible ou supprimée")
        self.assertIn("WARNING: x", logged)   # still in the log

    def test_failure_without_error_line(self):
        with tempfile.TemporaryDirectory() as d:
            fake = Path(d) / "yt-dlp"
            fake.write_text("#!/bin/sh\ncase \"$*\" in *--help*) exit 0;; esac\n"
                            "echo 'Usage: yt-dlp [OPTIONS] URL' >&2\necho 'yt-dlp: error: no such option: --foo' >&2\nexit 2\n")
            fake.chmod(0o755)
            old = os.environ["PATH"]
            os.environ["PATH"] = f"{d}:/usr/bin:/bin"
            nexus_cli._js_args = None
            err, sys.stderr = sys.stderr, io.StringIO()
            try:
                code, _ = nexus_cli.ytdlp_run(["x"], "x")
            finally:
                os.environ["PATH"] = old
                nexus_cli._js_args = None
                sys.stderr = err
        self.assertEqual(code, 2)
        self.assertEqual(nexus_cli.ytdlp_reason(nexus_cli.last_ytdlp_error), "yt-dlp: error: no such option: --foo")


class YtdlpJsRuntime(unittest.TestCase):
    """No deno on the owner's server: yt-dlp is told to use Node.js (YouTube needs a JS runtime)."""

    def run_with(self, files, help_text):
        with tempfile.TemporaryDirectory() as d:
            for name in files:
                p = Path(d) / name
                p.write_text("#!/bin/sh\nexit 0\n")
                p.chmod(0o755)
            fake = Path(d) / "yt-dlp"
            fake.write_text(f"#!/bin/sh\necho '{help_text}'\n")
            fake.chmod(0o755)
            old = os.environ["PATH"]
            os.environ["PATH"] = d
            nexus_cli._js_args = None
            try:
                return nexus_cli.ytdlp_cmd()
            finally:
                os.environ["PATH"] = old
                nexus_cli._js_args = None

    def test_node_when_no_deno(self):
        self.assertEqual(self.run_with(["node"], "--js-runtimes RUNTIME"), ["yt-dlp", "--js-runtimes", "node"])

    def test_deno_is_the_default(self):
        self.assertEqual(self.run_with(["node", "deno"], "--js-runtimes RUNTIME"), ["yt-dlp"])

    def test_old_ytdlp_without_the_option(self):
        self.assertEqual(self.run_with(["node"], "--format FORMAT"), ["yt-dlp"])


class YtdlpStall(unittest.TestCase):
    """A download that stops receiving data is restarted by itself (like a pause / resume)."""

    def test_restarted_after_a_stall(self):
        with tempfile.TemporaryDirectory() as d:
            count = Path(d) / "runs"
            fake = Path(d) / "yt-dlp"
            # 1st run: some progress then silence (stalled); 2nd run: finishes
            fake.write_text(
                "#!/bin/sh\n"
                f"n=$(cat {count} 2>/dev/null || echo 0); n=$((n+1)); echo $n > {count}\n"
                "case \"$*\" in *--help*) exit 0;; esac\n"
                "echo 'NXP|100|1000|1000|10|5'\n"
                f"if [ $n -le 2 ]; then sleep 30; fi\n"
                "echo 'NXP|1000|1000|1000|10|0'\necho 'NXFILE|/x.mp4'\nexit 0\n")
            fake.chmod(0o755)
            old = os.environ["PATH"]
            os.environ["PATH"] = f"{d}:/usr/bin:/bin"
            nexus_cli._js_args = None
            out, err = sys.stdout, sys.stderr
            sys.stdout, sys.stderr = io.StringIO(), io.StringIO()
            try:
                started = time.monotonic()
                code, lines = nexus_cli.ytdlp_run(["x"], "x", stall_seconds=2)
                took = time.monotonic() - started
            finally:
                os.environ["PATH"] = old
                nexus_cli._js_args = None
                sys.stdout, sys.stderr = out, err
            runs = int(count.read_text())
        self.assertEqual(code, 0)
        self.assertIn("NXFILE|/x.mp4", lines)
        self.assertLess(took, 20)          # did not wait for the 30 s sleep
        self.assertGreaterEqual(runs, 2)   # restarted

    def run_fake(self, script, stall):
        with tempfile.TemporaryDirectory() as d:
            count = Path(d) / "runs"
            fake = Path(d) / "yt-dlp"
            fake.write_text("#!/bin/sh\ncase \"$*\" in *--help*) exit 0;; esac\n"
                            f"n=$(cat {count} 2>/dev/null || echo 0); echo $((n+1)) > {count}\n" + script)
            fake.chmod(0o755)
            old = os.environ["PATH"]
            os.environ["PATH"] = f"{d}:/usr/bin:/bin"
            nexus_cli._js_args = None
            out, err = sys.stdout, sys.stderr
            sys.stdout, sys.stderr = io.StringIO(), io.StringIO()
            try:
                code, lines = nexus_cli.ytdlp_run(["x"], "x", stall_seconds=stall)
                emitted = sys.stdout.getvalue()
            finally:
                os.environ["PATH"] = old
                nexus_cli._js_args = None
                sys.stdout, sys.stderr = out, err
            return code, lines, int(count.read_text()), emitted

    def test_the_silent_merge_is_not_a_stall(self):
        # The owner's server: --print makes yt-dlp quiet, the merge of a big video prints nothing for
        # minutes on stdout; the post-processing progress goes to stderr (checked there)
        code, lines, runs, emitted = self.run_fake(
            # On a restart the streams are already there: progress without a total (as on the server)
            "echo 'NXP|500|NA|NA|10|5'\n"
            "echo 'NXPP|started|Merger' >&2\nsleep 4\necho 'NXPP|finished|Merger' >&2\necho 'NXFILE|/x.mp4'\n", stall=2)
        self.assertEqual((code, runs), (0, 1))          # never restarted
        self.assertIn("NXFILE|/x.mp4", lines)
        self.assertIn("Assemblage", emitted)

    def test_merge_read_before_the_last_progress_line(self):
        # The CI runner: stderr (merge started) was read before the last stdout progress line
        code, _, runs, _ = self.run_fake(
            "echo 'NXPP|started|Merger' >&2\nsleep 0.3\necho 'NXP|500|NA|NA|10|5'\nsleep 4\n"
            "echo 'NXPP|finished|Merger' >&2\necho 'NXFILE|/x.mp4'\n", stall=2)
        self.assertEqual((code, runs), (0, 1))

    def test_a_finished_file_waiting_is_not_a_stall(self):
        code, _, runs, _ = self.run_fake("echo 'NXP|1000|1000|1000|10|0'\nsleep 4\necho 'NXFILE|/x.mp4'\n", stall=2)
        self.assertEqual((code, runs), (0, 1))

    def test_gives_up_with_a_reason(self):
        old = nexus_cli.STALL_RESTARTS
        nexus_cli.STALL_RESTARTS = 1
        try:
            code, _, runs, _ = self.run_fake("echo 'NXP|10|1000|1000|10|5'\nsleep 30\n", stall=1)
        finally:
            nexus_cli.STALL_RESTARTS = old
        self.assertEqual(runs, 2)
        self.assertIn("n'envoie plus rien", nexus_cli.ytdlp_reason(nexus_cli.last_ytdlp_error))


def _alive(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


@unittest.skipUnless(os.path.isdir("/proc"), "Linux only")
class StopWithNexus(unittest.TestCase):
    """The owner's server: after a deployment, the old download went on (yt-dlp in its own
    process group) while the queue started it again: two ffmpeg on the same file."""

    def start(self, d, via_parent=False):
        pidfile = Path(d) / "ytdlp.pid"
        fake = Path(d) / "yt-dlp"
        fake.write_text("#!/bin/sh\ncase \"$*\" in *--help*) exit 0;; esac\n"
                        f"echo $$ > {pidfile}\nexec sleep 60\n")
        fake.chmod(0o755)
        runner = Path(d) / "runner.py"
        runner.write_text(f"import sys\nsys.path.insert(0, {HERE!r})\nimport nexus_cli\nnexus_cli.early_json()\n"
                          "nexus_cli.ytdlp_run(['x'], 'x')\n")
        env = {**os.environ, "PATH": f"{d}:/usr/bin:/bin"}
        if via_parent:
            # A stand-in for Nexus that dies without stopping anything (SIGKILL, crash)
            parent = Path(d) / "parent.py"
            parent.write_text("import subprocess, sys, time\n"
                              f"p = subprocess.Popen([sys.executable, {str(runner)!r}, '--json'], start_new_session=True, "
                              "stdout=subprocess.DEVNULL)\nprint(p.pid, flush=True)\ntime.sleep(60)\n")
            proc = subprocess.Popen([sys.executable, str(parent)], env=env, stdout=subprocess.PIPE, text=True)
        else:
            proc = subprocess.Popen([sys.executable, str(runner), "--json"], env=env, start_new_session=True,
                                    stdout=subprocess.DEVNULL)
        for _ in range(100):
            if pidfile.exists() and pidfile.read_text().strip():
                break
            time.sleep(0.1)
        return proc, int(pidfile.read_text())

    def gone(self, pid, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if not _alive(pid):
                return True
            time.sleep(0.2)
        return False

    def test_pause_stops_yt_dlp_too(self):
        with tempfile.TemporaryDirectory() as d:
            proc, ytdlp = self.start(d)
            try:
                os.killpg(proc.pid, signal.SIGTERM)       # what Nexus does for a pause / cancel
                proc.wait(timeout=10)
                self.assertTrue(self.gone(ytdlp, 5))
            finally:
                if _alive(ytdlp):
                    try:
                        os.kill(ytdlp, signal.SIGKILL)
                    except ProcessLookupError:      # it ended in between: the assertion above tells why
                        pass

    def test_pause_stops_an_ffmpeg_that_waits_on_a_silent_host(self):
        """ffmpeg finishes on SIGTERM only at its next packet: waiting for a silent host, it stayed
        alone, holding the output Nexus reads, and the download never ended"""
        with tempfile.TemporaryDirectory() as d:
            pidfile = Path(d) / "ffmpeg.pid"
            runner = Path(d) / "runner.py"
            runner.write_text(f"import subprocess, sys\nsys.path.insert(0, {HERE!r})\nimport nexus_cli\nnexus_cli.early_json()\n"
                              f"subprocess.run(['sh', '-c', 'trap \"\" TERM; echo $$ > {pidfile}; exec sleep 60'])\n")
            proc = subprocess.Popen([sys.executable, str(runner), "--json"], start_new_session=True, stdout=subprocess.DEVNULL)
            for _ in range(100):
                if pidfile.exists() and pidfile.read_text().strip():
                    break
                time.sleep(0.1)
            ffmpeg = int(pidfile.read_text())
            try:
                os.killpg(proc.pid, signal.SIGTERM)       # what Nexus does for a pause / cancel
                proc.wait(timeout=10)
                self.assertTrue(self.gone(ffmpeg, 5))
            finally:
                if _alive(ffmpeg):
                    os.kill(ffmpeg, signal.SIGKILL)

    def test_stops_when_nexus_is_gone(self):
        with tempfile.TemporaryDirectory() as d:
            parent, ytdlp = self.start(d, via_parent=True)
            script = int(parent.stdout.readline())
            try:
                parent.kill()
                parent.wait()
                self.assertTrue(self.gone(ytdlp, 10))
                self.assertTrue(self.gone(script, 5))
            finally:
                for pid in (ytdlp, script):
                    if _alive(pid):
                        os.kill(pid, signal.SIGKILL)


class HlsPlaylists(unittest.TestCase):
    def test_master_takes_the_best_variant(self):
        text = ("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow/index.m3u8\n"
                "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\nhigh/index.m3u8\n")
        self.assertEqual(nexus_cli.hls_parse_master(text, "https://cdn.x/v/master.m3u8"),
                         ("https://cdn.x/v/high/index.m3u8", None))

    def test_master_with_separate_audio_says_so(self):
        text = ('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="fr",URI="fr.m3u8"\n'
                '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="aud"\nv.m3u8\n')
        self.assertEqual(nexus_cli.hls_parse_master(text, "https://h/m.m3u8"), ("https://h/v.m3u8", "aud"))

    def test_media_playlist_is_rewritten_to_local_files(self):
        text = ('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-KEY:METHOD=AES-128,URI="/k/key",IV=0x1\n'
                '#EXTINF:6.0,\nseg-1.ts?t=a\n#EXTINF:6.0,\nhttps://other/seg-2.png\n#EXT-X-ENDLIST\n')
        entries, reason = nexus_cli.hls_parse_media(text, "https://cdn.x/v/index.m3u8")
        self.assertIsNone(reason)
        self.assertEqual(nexus_cli._hls_files(entries), [
            ("key1.bin", "https://cdn.x/k/key", None), ("seg00001.ts", "https://cdn.x/v/seg-1.ts?t=a", None),
            ("seg00002.ts", "https://other/seg-2.png", None)])
        local = nexus_cli.hls_local_playlist(entries)
        self.assertIn('#EXT-X-KEY:METHOD=AES-128,URI="key1.bin",IV=0x1', local)
        self.assertIn("seg00001.ts\n#EXTINF:6.0,\nseg00002.ts", local)
        self.assertNotIn("cdn.x", local)

    def test_the_signature_of_the_playlist(self):
        signed, base = nexus_cli.signed_like, "https://u14.vid.example/hls/x/master.m3u8?s=a&e=2"
        self.assertEqual(signed("https://u14.vid.example/hls/x/v/index.m3u8", base), "https://u14.vid.example/hls/x/v/index.m3u8?s=a&e=2")
        for url in ("https://u14.vid.example/hls/x/v/index.m3u8?t=1", "https://u15.vid.example/v.ts", "http://u14.vid.example/v.ts"):
            self.assertIsNone(signed(url, base), url)
        self.assertIsNone(signed("https://u14.vid.example/v.ts", "https://u14.vid.example/index.m3u8"))
        text = nexus_cli.signed_playlist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.bin",IV=0x1\n#EXTINF:6,\n\n a.ts \nhttps://cdn.example/b.ts\n', base)
        self.assertEqual(text.splitlines(), ["#EXTM3U", '#EXT-X-KEY:METHOD=AES-128,URI="https://u14.vid.example/hls/x/k.bin?s=a&e=2",IV=0x1', "#EXTINF:6,", "",
                                             "https://u14.vid.example/hls/x/a.ts?s=a&e=2", "https://cdn.example/b.ts"])

    def test_what_is_left_to_ffmpeg(self):
        self.assertEqual(nexus_cli.hls_parse_media("#EXTM3U\n#EXTINF:6,\na.ts\n", "https://h/")[1], "live")
        self.assertEqual(nexus_cli.hls_parse_media(
            "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"k\"\n#EXTINF:6,\na.ts\n#EXT-X-ENDLIST\n", "https://h/")[1],
            "chiffrement SAMPLE-AES")
        for said in ("0@5", "-4@0", "a@b", "12@"):
            self.assertEqual(nexus_cli.hls_parse_media(
                f"#EXTM3U\n#EXTINF:6,\n#EXT-X-BYTERANGE:{said}\na.ts\n#EXT-X-ENDLIST\n", "https://h/")[1], "byterange", said)

    def test_pieces_that_are_parts_of_a_file(self):
        """Vodix (January 2027): a film is a few hundred parts of 86 files, its head at the end of the first one."""
        entries, _ = nexus_cli.hls_parse_media(
            '#EXTM3U\n#EXT-X-MAP:URI="a",BYTERANGE="907@1879126"\n#EXTINF:12,\n#EXT-X-BYTERANGE:100@0\na\n#EXTINF:8,\n#EXT-X-BYTERANGE:50\na\n'
            '#EXTINF:8,\n#EXT-X-BYTERANGE:30\nb\n#EXTINF:8,\nc\n#EXT-X-ENDLIST\n', "https://h/x/")
        self.assertEqual(nexus_cli._hls_files(entries), [
            ("init1.mp4", "https://h/x/a", (1879126, 907)), ("seg00001.m4s", "https://h/x/a", (0, 100)), ("seg00002.m4s", "https://h/x/a", (100, 50)),
            ("seg00003.m4s", "https://h/x/b", (0, 30)), ("seg00004.m4s", "https://h/x/c", None)])
        self.assertNotIn("BYTERANGE", nexus_cli.hls_local_playlist(entries))       # each one is a file of its own here


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "ffmpeg needed")
class HlsDownload(unittest.TestCase):
    """A real HLS stream made by ffmpeg, served by a local HTTP server that checks the Referer."""

    @classmethod
    def setUpClass(cls):
        import functools
        import http.server
        import threading
        nexus_cli.ALLOW_PRIVATE = True       # the « hosts » are a local server
        cls.addClassCleanup(setattr, nexus_cli, "ALLOW_PRIVATE", False)
        cls.root = tempfile.mkdtemp()
        cls.hits, cls.parts = [], []
        root = cls.root
        for name, extra in (("plain", []), ("crypt", ["-hls_key_info_file", "keyinfo"])):
            d = Path(root, name)
            d.mkdir()
            if extra:
                (d / "enc.key").write_bytes(bytes(range(16)))
                (d / "keyinfo").write_text("/crypt/enc.key\nenc.key\n")
            subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10",
                            "-f", "lavfi", "-i", "sine=frequency=440", "-t", "12", "-c:v", "libx264", "-g", "10",
                            "-c:a", "aac", "-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod", *extra,
                            "-hls_segment_filename", "s%03d.ts", "index.m3u8"], cwd=d, check=True)
            (d / "master.m3u8").write_text("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8\n")
        # Vodix's way: the picture alone, each language apart (fMP4), several 5.1 tracks
        sep = Path(root, "sep")
        sep.mkdir()
        for name, src in (("v", ["-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-c:v", "libx264", "-g", "10"]),
                          ("fre", ["-f", "lavfi", "-i", "sine=frequency=440", "-c:a", "aac"]),
                          ("eng", ["-f", "lavfi", "-i", "sine=frequency=880", "-c:a", "aac"])):
            (sep / name).mkdir()
            subprocess.run(["ffmpeg", "-loglevel", "error", *src, "-t", "12", "-f", "hls", "-hls_time", "1",
                            "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4", "-hls_segment_filename", "s%03d.m4s",
                            "index.m3u8"], cwd=sep / name, check=True)

        twin = Path(root, "twin")            # cut like « plain », another video
        twin.mkdir()
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=blue:size=320x180:rate=10", "-f", "lavfi", "-i", "sine=frequency=880",
                        "-t", "12", "-c:v", "libx264", "-g", "10", "-c:a", "aac", "-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod",
                        "-hls_segment_filename", "s%03d.ts", "index.m3u8"], cwd=twin, check=True)
        late = Path(root, "late")            # the sound half a second after the picture
        late.mkdir()
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-itsoffset", "0.5", "-f", "lavfi",
                        "-i", "sine=frequency=440", "-t", "6", "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-g", "10", "-c:a", "aac",
                        "-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod", "-var_stream_map", "v:0,agroup:s a:0,agroup:s",
                        "-hls_segment_filename", "%v_%03d.ts", "%v.m3u8"], cwd=late, check=True)

        # An episode of a minute: « film » with its two sounds, the second one starting 0.4 s after the picture; « copy », the same
        # pictures put in a file by another site, a bit smaller
        for name, kbps in (("film", 300), ("copy", 280)):
            d = Path(root, name)
            d.mkdir()
            subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24,noise=alls=20:allf=t",
                            "-f", "lavfi", "-i", "sine=frequency=440", "-itsoffset", "0.4", "-f", "lavfi", "-i", "sine=frequency=880", "-t", "60",
                            "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", f"{kbps}k", "-g", "48",
                            "-c:a", "aac", "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod", "-var_stream_map", "v:0,agroup:s a:0,agroup:s a:1,agroup:s",
                            "-hls_segment_filename", "%v_%03d.ts", "%v.m3u8"], cwd=d, check=True)

        one = Path(root, "one")              # every piece in one file, its head too
        one.mkdir()
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-t", "12", "-c:v", "libx264", "-g", "10",
                        "-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4", "-hls_flags", "single_file",
                        "-hls_segment_filename", "all.mp4", "index.m3u8"], cwd=one, check=True)

        class Handler(http.server.SimpleHTTPRequestHandler):
            def do_GET(self):
                cls.hits.append(self.path)
                part = re.fullmatch(r"bytes=(\d+)-(\d+)", self.headers.get("Range") or "")
                if part and self.path.startswith("/one/"):
                    first, last = map(int, part.groups())
                    body = Path(root, "one", "all.mp4").read_bytes()[first:last + 1]
                    cls.parts.append((first, last))
                    self.send_response(206)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path.startswith("/signed/"):    # vidzy's way: nothing without the signature that only the first address has
                    if not self.path.endswith("?s=ok&e=1"):
                        self.send_error(403)
                        return
                    self.path = "/plain/" + self.path[len("/signed/"):]
                if self.path.startswith("/strict/"):    # its first address is signed, the rest refuses what it does not know
                    if "?" in self.path and "master" not in self.path:
                        self.send_error(400)
                        return
                    self.path = "/plain/" + self.path[len("/strict/"):]
                if self.path.startswith("/closed/") and ".m3u8" in self.path:   # its playlists are for its page only (Vodix)
                    self.send_error(403)
                    return
                if self.path.startswith("/closed/"):
                    self.path = "/plain/" + self.path[len("/closed/"):]
                if self.path.startswith("/whole/"):     # the same, by a host that always sends the file whole
                    self.path = "/one/" + self.path[len("/whole/"):]
                if self.headers.get("Referer") != "https://player.example/":
                    self.send_error(403)
                    return
                if self.path.startswith("/stall/"):     # the plain stream, whose host goes silent at 6 s
                    self.path = "/plain/" + self.path[len("/stall/"):]
                    if self.path >= "/plain/s006.ts" and self.path.endswith(".ts"):
                        self.send_response(200)
                        self.send_header("Content-Length", "100000")
                        self.end_headers()
                        self.wfile.write(b"\x47" * 188)
                        self.wfile.flush()
                        time.sleep(60)
                        return
                super().do_GET()

            def log_message(self, *a):
                pass
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=root))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        shutil.rmtree(cls.root, ignore_errors=True)

    def download(self, path, headers={"Referer": "https://player.example/"}, out=None, **kw):
        out = out or Path(tempfile.mkdtemp(dir=self.root), ".part-film.mp4")
        buf = io.StringIO()
        old, nexus_cli._OUT = nexus_cli._OUT, buf
        try:
            res = nexus_cli.hls_download(self.base + path, out, "Film", headers, workers=4, **kw)
        finally:
            nexus_cli._OUT = old
        return res, out, [json.loads(l) for l in buf.getvalue().splitlines()]

    def duration(self, f):
        return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)],
                                    capture_output=True, text=True).stdout)

    def test_plain_stream_through_master(self):
        res, out, lines = self.download("/plain/master.m3u8")
        self.assertTrue(res)
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)
        self.assertEqual([p for p in out.parent.iterdir()], [out])   # segments folder removed
        progress = [l for l in lines if l["type"] == "progress" and l["item"] == "Film"]
        self.assertEqual(progress[-1]["percent"], 100.0)

    def test_a_signature_on_the_first_address_only(self):
        # January 2027: every download from vidzy (1080p) was refused, its film then taken elsewhere in 360p
        res, out, _ = self.download("/signed/master.m3u8?s=ok&e=1")
        self.assertTrue(res)
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)
        self.assertTrue(self.download("/signed/index.m3u8?s=ok&e=1")[0])
        # Added only where it is missed
        before = len(self.hits)
        self.assertTrue(self.download("/strict/master.m3u8?s=ok&e=1")[0])
        self.assertEqual([h for h in self.hits[before:] if "?" in h], ["/strict/master.m3u8?s=ok&e=1"])

    def test_playlists_read_by_the_page(self):
        page = {self.base + "/closed/index.m3u8": Path(self.root, "plain", "index.m3u8").read_text()}
        self.assertIsNone(self.download("/closed/index.m3u8")[0])
        res, out, _ = self.download("/closed/index.m3u8", texts=page)
        self.assertTrue(res)
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)

    def test_aes128_stream(self):
        res, out, _ = self.download("/crypt/index.m3u8")
        self.assertTrue(res)
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)

    def ffmpeg(self, path, folder=None):
        out = Path(folder or tempfile.mkdtemp(dir=self.root), ".part-film.mp4")
        old, nexus_cli._OUT = nexus_cli._OUT, io.StringIO()
        try:
            return nexus_cli.ffmpeg_download(self.base + path, out, "Film", "Referer: https://player.example/\r\n"), out
        finally:
            nexus_cli._OUT = old

    def test_plain_ffmpeg_gives_up_on_a_host_that_goes_silent(self):
        """The owner's server: an ffmpeg waited 4 h for a segment that never came, its download « en cours »"""
        old = nexus_cli.FFMPEG_RW_TIMEOUT_S
        nexus_cli.FFMPEG_RW_TIMEOUT_S = 2
        try:
            t = time.monotonic()
            res, _ = self.ffmpeg("/stall/index.m3u8")
            self.assertFalse(res)                   # ffmpeg says done at 6 s of 12: not the film
            self.assertLess(time.monotonic() - t, 30)
            res, out = self.ffmpeg("/plain/index.m3u8")
            self.assertTrue(res)
            self.assertAlmostEqual(self.duration(out), 12, delta=0.6)
        finally:
            nexus_cli.FFMPEG_RW_TIMEOUT_S = old

    def test_one_audio_track_out_of_several(self):
        """VOSTFR from the VO (movix, December 2026): the picture and the English track, never the French one."""
        out = Path(tempfile.mkdtemp(dir=self.root), ".part-film.mp4")
        before = len(self.hits)
        old, nexus_cli._OUT = nexus_cli._OUT, io.StringIO()
        try:
            res = nexus_cli.ffmpeg_download(self.base + "/sep/v/index.m3u8", out, "Film", "Referer: https://player.example/\r\n",
                                            more_inputs=[self.base + "/sep/eng/index.m3u8"],
                                            output_args=["-map", "0:v:0", "-map", "1:a:0", "-metadata:s:a:0", "language=eng"])
        finally:
            nexus_cli._OUT = old
        self.assertTrue(res)
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)
        streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type:stream_tags=language",
                                  "-of", "csv=p=0", str(out)], capture_output=True, text=True).stdout.split()
        self.assertEqual(sorted(streams), ["audio,eng", "video,und"])
        self.assertFalse([h for h in self.hits[before:] if h.startswith("/sep/fre/")])

    def streams(self, f):
        """[(type, first moment in seconds, language)] of a file's streams."""
        rows = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,start_time:stream_tags=language", "-of", "json",
                                          str(f)], capture_output=True, text=True).stdout)["streams"]
        return [(r["codec_type"], float(r["start_time"]), (r.get("tags") or {}).get("language")) for r in rows]

    def test_the_picture_and_a_sound_apart_several_at_a_time(self):
        # movix's best pictures have their sounds apart: ffmpeg alone read them one piece after the other
        before = len(self.hits)
        res, out, lines = self.download("/sep/v/index.m3u8", more_inputs=[self.base + "/sep/eng/index.m3u8"],
                                        output_args=["-map", "0:v:0", "-map", "1:a:0", "-metadata:s:a:0", "language=eng"])
        self.assertTrue(res)
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)
        self.assertEqual([(t, l) for t, _, l in self.streams(out)], [("video", "und"), ("audio", "eng")])
        self.assertEqual([p for p in out.parent.iterdir()], [out])
        hits = self.hits[before:]
        self.assertFalse([h for h in hits if h.startswith("/sep/fre/")])
        pieces = [h for h in hits if h.endswith(".m4s")]
        self.assertEqual((len(pieces), len([h for h in pieces if "/v/" in h])), (len(set(pieces)), 12))       # each one once
        self.assertEqual([l["percent"] for l in lines if l["item"] == "Film"][-1], 100.0)

    def test_pieces_that_are_parts_of_a_file(self):
        """Left to ffmpeg, one after the other, a film of Vodix's took hours."""
        for path, parts in (("/one/index.m3u8", 13), ("/whole/index.m3u8", 0)):
            self.parts.clear()
            res, out, lines = self.download(path)
            self.assertTrue(res)
            self.assertAlmostEqual(self.duration(out), 12, delta=0.6)
            self.assertEqual(len(set(self.parts)), parts)
            said = [l for l in lines if l["type"] == "progress" and l["item"] == "Film"]
            self.assertEqual(len({l["total_mb"] for l in said}), 1)                # its weight is known from the start

    def test_a_piece_cut_short_is_asked_again(self):
        whole = nexus_cli._hls_open
        short = []

        def open_(url, headers, **kw):
            r = whole(url, headers, **kw)
            if url.endswith("s003.ts") and not short:
                short.append(url)
                content = r.iter_content
                r.iter_content = lambda n: [next(content(1000))]
            return r
        nexus_cli._hls_open = open_
        try:
            res, out, _ = self.download("/plain/index.m3u8")
        finally:
            nexus_cli._hls_open = whole
        self.assertEqual((res, len(short)), (True, 1))
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)

    def test_picture_and_sound_apart_keep_their_clock(self):
        # Each read from its own start, the voices were half a second early
        res, out, _ = self.download("/late/0.m3u8", more_inputs=[self.base + "/late/1.m3u8"], output_args=["-map", "0:v:0", "-map", "1:a:0"])
        self.assertTrue(res)
        (_, picture, _), (_, sound, _) = self.streams(out)
        self.assertAlmostEqual(sound - picture, 0.5, delta=0.06)

    def film(self, name, sound, out=None, fmt="mp4"):
        """An episode downloaded with one of its sounds (the 1st or the 2nd)."""
        res, out, _ = self.download(f"/{name}/0.m3u8", out=out, more_inputs=[f"{self.base}/{name}/{sound}.m3u8"],
                                    output_args=["-map", "0:v:0", "-map", "1:a:0"], fmt=fmt)
        self.assertTrue(res)
        return out

    def same(self, path, name, sound=2):
        return nexus_cli.same_video(path, f"{self.base}/{name}/0.m3u8", f"{self.base}/{name}/{sound}.m3u8", {"Referer": "https://player.example/"})

    def test_a_file_is_the_video_of_a_stream_or_not(self):
        """One size, one length: only the weight of its pictures tells a copy from another, whose sound would slip."""
        there = self.film("film", 1)
        start = [x[1] for x in self.streams(there)]
        before = len(self.hits)
        late = self.same(there, "film")
        # The second of the file that sound starts at: 0.4 s after the picture
        self.assertAlmostEqual(late - start[0], 0.4, delta=0.03)
        fetched = [h for h in self.hits[before:] if h.endswith(".ts")]
        self.assertLessEqual(len(fetched), 5)                        # a few pieces of it, not the episode
        self.assertIsNone(self.same(there, "copy"))
        self.assertIsNone(self.same(there, "gone"))
        # In another container too
        self.assertAlmostEqual(self.same(self.film("film", 1, out=Path(tempfile.mkdtemp(dir=self.root), ".part-film.mkv"), fmt="matroska"), "film") or 0,
                               late, delta=0.03)

    def test_a_sound_put_in_the_file_there(self):
        there, out = self.film("film", 1), Path(tempfile.mkdtemp(dir=self.root), "both.mp4")
        res, sound, _ = self.download("/film/2.m3u8", out=out.with_name("sound.m4a"))
        late, old, nexus_cli._OUT = self.same(there, "film"), nexus_cli._OUT, io.StringIO()
        try:
            self.assertTrue(nexus_cli.ffmpeg_download(there, out, "Film", more_inputs=[sound], late=late, output_args=["-map", "0:v:0", "-map", "0:a:0", "-map", "1:a:0"]))
        finally:
            nexus_cli._OUT = old
        (_, picture, _), (_, first, _), (_, second, _) = self.streams(out)
        self.assertAlmostEqual(second - picture, 0.4, delta=0.03)
        self.assertAlmostEqual(first - picture, 0, delta=0.05)

    def test_two_files_of_one_video(self):
        vf, vo, copy = self.film("film", 1), self.film("film", 2), self.film("copy", 2)
        self.assertAlmostEqual(nexus_cli.same_film(vf, vo), 0, delta=0.03)
        self.assertIsNone(nexus_cli.same_film(vf, copy))
        self.assertIsNone(nexus_cli.same_film(vf, Path(self.root, "gone.mp4")))

    def test_pictures_that_say_nothing(self):
        weigh = random.Random(1)
        heavy = [(i / 24, weigh.randint(1600, 9000)) for i in range(200)]
        self.assertAlmostEqual(nexus_cli.same_pictures([(s + 10, n) for s, n in heavy[50:90]], heavy), -10)
        self.assertAlmostEqual(nexus_cli.same_pictures([(s, n + 6) for s, n in heavy[50:90]], heavy), 0)          # what MPEG-TS adds
        self.assertIsNone(nexus_cli.same_pictures([(s, n + 200) for s, n in heavy[50:90]], heavy))
        self.assertIsNone(nexus_cli.same_pictures([(s, 40) for s, _ in heavy[:90]], [(s, 40) for s, _ in heavy]))  # a black screen

    def test_pieces_of_another_stream_are_never_mixed_in(self):
        """The first source stops on the way, the next one has pieces of the same names: a film made of both."""
        d = Path(self.root, "plain")
        orig, nexus_cli.HLS_RETRIES = nexus_cli.HLS_RETRIES, 1
        (d / "s011.ts").rename(d / "s011.bak")
        try:
            res, out, _ = self.download("/plain/index.m3u8", source="one")
        finally:
            nexus_cli.HLS_RETRIES = orig
            (d / "s011.bak").rename(d / "s011.ts")
        self.assertFalse(res)
        self.assertTrue(out.with_name(".hls-part-film.mp4").is_dir())
        before = len(self.hits)
        self.assertTrue(self.download("/twin/index.m3u8", out=out, source="two")[0])
        self.assertEqual(len([h for h in self.hits[before:] if h.endswith(".ts")]), 12)
        self.assertEqual(nexus_cli.probe_picture(out)["width"], 320)

    def test_pieces_left_by_a_source_go_with_the_film_done(self):
        with tempfile.TemporaryDirectory() as d:
            part, final = nexus_cli.part_path(Path(d, "Film.mp4")), Path(d, "Film.mp4")
            (Path(d) / ".hls-part-Film.mp4").mkdir()
            (Path(d) / ".hls-part-Film.mp4" / "seg00001.ts").write_bytes(b"x")
            (Path(d) / ".hls-part-Other.mp4").mkdir()
            part.write_bytes(b"film")
            self.assertTrue(nexus_cli.finish(part, final))
            self.assertEqual(sorted(p.name for p in Path(d).iterdir()), [".hls-part-Other.mp4", "Film.mp4"])

    def test_no_room_on_the_disk(self):
        """A disk filled to the brim stops everything: the database, the other downloads."""
        free = lambda n: mock.patch.object(nexus_cli.shutil, "disk_usage", lambda p: types.SimpleNamespace(free=nexus_cli.SPARE_ROOM + n))
        # Not for the pieces and the film made of them: read one piece after the other by ffmpeg, it needs its size only
        size = sum(f.stat().st_size for f in Path(self.root, "plain").glob("*.ts"))
        with free(int(size * 1.5)):
            res, out, _ = self.download("/plain/index.m3u8")
        self.assertEqual((res, list(out.parent.iterdir())), (None, []))
        # Not for the film
        d = Path(tempfile.mkdtemp(dir=self.root))
        for take in (lambda: self.download("/plain/index.m3u8", out=d / ".part-film.mp4"), lambda: self.ffmpeg("/plain/index.m3u8", d)):
            with free(-1000), self.assertRaisesRegex(nexus_cli.NoRoom, r"^Pas assez de place sur le disque : cette vidéo prend environ \d+ Mo$"):
                take()
            self.assertEqual(list(d.iterdir()), [])
        self.assertIn("environ 33,9 Go", str(nexus_cli.NoRoom(33.94e9)))

    def test_what_the_picture_of_a_stream_is(self):
        p = nexus_cli.probe_picture(self.base + "/plain/index.m3u8", "Referer: https://player.example/\r\n")
        self.assertIsNone(p["bandwidth"])                                        # a playlist's own size says nothing of the picture
        self.assertEqual((p["width"], p["height"], p["codec"]), (160, 90, "h264"))
        self.assertAlmostEqual(p["duration"], 12, delta=0.6)
        self.assertEqual(p["audio"], [None])                # a sound that does not say its language
        self.assertIsNone(nexus_cli.probe_picture(self.base + "/plain/index.m3u8"))               # refused
        self.assertIsNone(nexus_cli.probe_picture(self.base + "/sep/eng/index.m3u8", "Referer: https://player.example/\r\n"))

    @unittest.skipUnless("libx265" in subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True).stdout
                         if shutil.which("ffmpeg") else False, "no HEVC encoder")
    def test_hevc_is_named_as_an_iphone_wants_it(self):
        d = Path(self.root, "hevc")
        d.mkdir(exist_ok=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-t", "24", "-c:v", "libx265",
                        "-x265-params", "log-level=none", "-g", "10", "-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod", "index.m3u8"],
                       cwd=d, check=True)
        tag = lambda f: subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_tag_string", "-of", "csv=p=0", str(f)],
                                       capture_output=True, text=True).stdout.strip()
        res, out, _ = self.download("/hevc/index.m3u8")
        self.assertEqual((res, tag(out)), (True, "hvc1"))
        res, out = self.ffmpeg("/hevc/index.m3u8")
        self.assertEqual((res, tag(out)), (True, "hvc1"))

    def test_refused_stream_and_direct_file_are_left_to_ffmpeg(self):
        self.assertIsNone(self.download("/plain/master.m3u8", headers={})[0])
        self.assertIsNone(self.download("/plain/s000.ts")[0])

    def test_failed_segment_is_a_failure_and_the_rest_is_kept_for_next_time(self):
        d = Path(self.root, "plain")
        (d / "s005.ts").rename(d / "s005.bak")
        orig, nexus_cli.HLS_RETRIES = nexus_cli.HLS_RETRIES, 1
        try:
            res, out, _ = self.download("/plain/index.m3u8")
            self.assertFalse(res)
            kept = {p.name for p in out.with_name(".hls-part-film.mp4").iterdir()}
            self.assertIn("seg00001.ts", kept)
            self.assertNotIn("seg00006.ts", kept)
        finally:
            nexus_cli.HLS_RETRIES = orig
            (d / "s005.bak").rename(d / "s005.ts")
        # Next try (after a pause, or the next source): only the missing segments are fetched
        before = len(self.hits)
        res, _, _ = self.download("/plain/index.m3u8", out=out)
        self.assertTrue(res)
        fetched = [h for h in self.hits[before:] if h.endswith(".ts")]
        self.assertEqual(len(fetched), 12 - (len([k for k in kept if k.startswith("seg")])))
        self.assertIn("/plain/s005.ts", fetched)
        self.assertAlmostEqual(self.duration(out), 12, delta=0.6)


class AddressesFromPages(unittest.TestCase):
    """Addresses read on pages, playlists and API answers never reach the server's own network."""

    def test_public_hosts(self):
        for host in ("127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
                     "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "fd00::1", "localhost",
                     "printer.local", "nas.lan", "[::1]"):
            self.assertFalse(nexus_cli.public_host(host), host)
        self.assertTrue(nexus_cli.public_host("8.8.8.8"))
        self.assertTrue(nexus_cli.public_host("2606:4700:4700::1111"))

    def test_public_urls(self):
        self.assertFalse(nexus_cli.public_url("file:///etc/passwd"))
        self.assertFalse(nexus_cli.public_url("http://127.0.0.1:3001/api"))
        self.assertFalse(nexus_cli.public_url("http://user:pw@8.8.8.8/"))
        self.assertFalse(nexus_cli.public_url("http://8.8.8.8/", ("https",)))
        self.assertTrue(nexus_cli.public_url("https://8.8.8.8/a.m3u8"))

    def test_redirects_are_checked(self):
        class Answer:
            def __init__(self, code, location=None):
                self.status_code, self.headers, self.is_redirect = code, {"location": location} if location else {}, bool(location)

            def close(self):
                pass

        class Session:
            def get(self, url, **kw):
                assert kw["allow_redirects"] is False
                return Answer(302, "http://169.254.169.254/latest/meta-data/")
        with self.assertRaises(nexus_cli.PrivateAddress):
            nexus_cli.safe_get(Session(), "https://8.8.8.8/start")

    def test_local_playlist_keeps_only_known_tags(self):
        entries = [("line", "#EXTM3U"), ("line", "#EXT-X-TARGETDURATION:4"), ("line", "#EXT-X-SESSION-DATA:URI=\"file:///etc/passwd\""),
                   ("line", "#EXT-X-MEDIA:TYPE=AUDIO,URI=\"/etc/passwd\""), ("key", {"METHOD": "AES-128", "IV": "0x1\n#EXT-X-MAP:URI=x"}, "https://k"),
                   ("line", "#EXTINF:4.0,"), ("seg", "https://s/1.ts"), ("line", "#EXT-X-ENDLIST")]
        text = nexus_cli.hls_local_playlist(entries)
        self.assertNotIn("passwd", text)
        self.assertNotIn("#EXT-X-MAP:URI=x", text)
        self.assertIn("#EXTINF:4.0,", text)
        self.assertIn("#EXT-X-TARGETDURATION:4", text)
        self.assertIn('#EXT-X-KEY:METHOD=AES-128,URI="key1.bin"\n', text)
        good = nexus_cli.hls_local_playlist([("key", {"METHOD": "AES-128", "IV": "0x0123456789abcdef"}, "https://k")])
        self.assertIn(",IV=0x0123456789abcdef", good)

    def test_series_folder_stays_in_the_library(self):
        with tempfile.TemporaryDirectory() as dest:
            for name in ("..", ".", "../outside", "/etc", ".hidden", ""):
                got = nexus_cli.series_folder(dest, name, name)
                self.assertEqual(got.parent, Path(dest), name)
                self.assertFalse(got.name.startswith("."), name)


if __name__ == "__main__":
    unittest.main()
