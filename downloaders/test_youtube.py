"""youtube.py leftovers of a stopped download (no network). Run: python3 -m unittest discover downloaders"""
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import nexus_cli  # noqa: E402

SRC = open(os.path.join(HERE, "youtube.py"), encoding="utf-8").read()
ns = {"re": re, "json": json, "Path": Path, "subprocess": subprocess, "nexus_cli": nexus_cli}
exec(SRC[SRC.index("# yt-dlp's intermediate files"):SRC.index("def json_download")], ns)

a, b = SRC.index("VIDEO_ID = "), SRC.index("# yt-dlp's intermediate files")
search = {"re": re, "json": json, "subprocess": subprocess, "nexus_cli": nexus_cli, "print": lambda *x: None}
exec(SRC[a:b], search)

VID = "TS93delvy8U"
NAME = f"LE JEU DU BLUFF (Avec Anyme) [{VID}]"


class Search(unittest.TestCase):
    """yt-dlp's answers (December 2026): a search, a link, a link whose page YouTube refuses to the server."""
    BOT = f"ERROR: [youtube] {VID}: Sign in to confirm you\u2019re not a bot. Use --cookies-from-browser or --cookies for the authentication."

    def search(self, query, **answers):
        """What Nexus reads, and what yt-dlp was asked for; `answers`: page / search → (its videos, its error)."""
        asked = []

        def run(cmd, **kw):
            asked.append(cmd[-1])
            videos, error = answers.get("search" if cmd[-1].startswith("ytsearch") else "page", ([], None))
            return subprocess.CompletedProcess(cmd, 1 if error else 0, "".join(json.dumps(v) + "\n" for v in videos), error or "")
        out, old = io.StringIO(), nexus_cli._OUT
        nexus_cli._OUT = out
        try:
            with mock.patch.object(subprocess, "run", run), mock.patch.object(nexus_cli, "ytdlp_cmd", lambda: ["yt-dlp"]):
                search["json_search"](query, 6)
        except SystemExit:
            pass
        finally:
            nexus_cli._OUT = old
        lines = [json.loads(l) for l in out.getvalue().splitlines()]
        return [l["title"] for l in lines if l["type"] == "result"], [l["message"] for l in lines if l["type"] == "error"], asked

    VIDEO = {"id": VID, "title": "LE JEU DU BLUFF", "ie_key": "Youtube", "duration": 1800}

    def test_a_search_and_a_link(self):
        other = {"id": "UCabcdefghijklmnopqrstuv", "title": "Mastu", "ie_key": "YoutubeTab"}          # a channel
        self.assertEqual(self.search("mastu bluff", search=([self.VIDEO, other], None)), (["LE JEU DU BLUFF"], [], ["ytsearch6:mastu bluff"]))
        page = f"https://www.youtube.com/watch?v={VID}"
        for link in (page, f"https://youtu.be/{VID}?si=x", f"https://m.youtube.com/watch?app=desktop&v={VID}", f"youtube.com/shorts/{VID}",
                     f"https://www.youtube.com/live/{VID}", f"https://www.youtube.com/embed/{VID}"):
            self.assertEqual(self.search(link, page=([self.VIDEO], None)), (["LE JEU DU BLUFF"], [], [page]))
        self.assertEqual(self.search("introuvable"), ([], [], ["ytsearch6:introuvable"]))

    def test_a_page_refused_to_the_server(self):
        copy = {**self.VIDEO, "id": "AAAAAAAAAAA", "title": f"copie {VID}"}
        titles, errors, asked = self.search(f"https://youtu.be/{VID}", page=([], self.BOT), search=([copy, self.VIDEO], None))
        self.assertEqual((titles, errors, asked[1]), (["LE JEU DU BLUFF"], [], f"ytsearch5:{VID}"))
        # Not found that way either: why
        self.assertEqual(self.search(f"https://youtu.be/{VID}", page=([], self.BOT), search=([copy], None))[:2],
                         ([], ["Recherche YouTube impossible : YouTube demande de prouver qu'on n'est pas un robot (le serveur est bloqué par YouTube)"]))
        self.assertEqual(self.search("x", search=([], "ERROR: Unable to download API page: HTTP Error 403: Forbidden"))[1],
                         ["Recherche YouTube impossible : YouTube refuse le téléchargement (403) — yt-dlp est sans doute trop ancien"])


class Leftovers(unittest.TestCase):
    """The owner's server: « déjà présent » for a video that was only streams + a half-merged file."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dest = Path(self.tmp.name)
        self.chan = self.dest / "Mastu"
        self.chan.mkdir()
        self.out, sys.stdout = sys.stdout, io.StringIO()

    def tearDown(self):
        sys.stdout = self.out
        self.tmp.cleanup()

    def touch(self, name, data=b"x"):
        (self.chan / name).write_bytes(data)
        return self.chan / name

    def test_streams_and_temp_are_not_the_video(self):
        for n in (f"{NAME}.f401.mp4", f"{NAME}.f251.webm", f"{NAME}.temp.mp4", f"{NAME}.f401.mp4.part", f"{NAME}.jpg"):
            self.touch(n)
        (self.dest / ".part-youtube" / "Mastu").mkdir(parents=True)
        (self.dest / ".part-youtube" / "Mastu" / f"{NAME}.mp4").write_bytes(b"x")
        self.assertIsNone(ns["_existing"](self.dest, VID))
        final = self.touch(f"{NAME}.mp4")
        duration, ns["_duration"] = ns["_duration"], lambda p: 60.0
        try:
            self.assertEqual(ns["_existing"](self.dest, VID), final)
        finally:
            ns["_duration"] = duration

    @unittest.skipUnless(shutil.which("ffprobe"), "ffprobe missing")
    def test_a_broken_video_is_downloaded_again(self):
        # The owner's server: two downloads at once left a 1.9 GB .mp4 with no track
        broken = self.touch(f"{NAME}.mp4", b"\0" * 4096)
        self.assertIsNone(ns["_existing"](self.dest, VID))
        self.assertFalse(broken.exists())

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg missing")
    def test_a_video_merged_in_the_working_folder_is_moved(self):
        # Stopped after the merge, while the thumbnail / metadata were added
        work = self.dest / ".part-youtube" / "Mastu"
        work.mkdir(parents=True)
        merged = work / f"{NAME}.mp4"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=3",
                        "-c:v", "mpeg4", str(merged)], check=True)
        (work / f"{NAME}.temp.mp4").write_bytes(b"half")
        (work / f"{NAME}.f251-1.webm").write_bytes(b"audio")
        (work / f"{NAME}.jpg").write_bytes(b"jpg")
        info = self.chan / f"{NAME}.info.json"
        info.write_text(json.dumps({"duration": 3, "requested_formats": []}))
        final = ns["_finish_leftovers"](self.dest, VID, VID)
        self.assertEqual(final, self.chan / f"{NAME}.mp4")
        self.assertTrue((self.chan / f"{NAME}.jpg").exists())
        self.assertEqual(list(work.iterdir()), [])
        # Not when it is shorter than YouTube says (an incomplete file)
        merged.parent.mkdir(parents=True, exist_ok=True)
        final.replace(merged)
        info.write_text(json.dumps({"duration": 60, "requested_formats": []}))
        self.assertIsNone(ns["_finish_leftovers"](self.dest, VID, VID))

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg missing")
    def test_complete_streams_are_merged_without_downloading_again(self):
        def make(args, path):
            subprocess.run(["ffmpeg", "-y", "-v", "error", *args, str(path)], check=True)
        video = self.chan / f"{NAME}.f401.mp4"
        audio = self.chan / f"{NAME}.f251.webm"
        make(["-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=1", "-c:v", "mpeg4"], video)
        make(["-f", "lavfi", "-i", "sine=duration=1", "-c:a", "libopus"], audio)
        self.touch(f"{NAME}.temp.mp4")
        (self.chan / f"{NAME}.info.json").write_text(json.dumps({"requested_formats": [
            {"format_id": "401", "filesize": video.stat().st_size}, {"format_id": "251", "filesize": audio.stat().st_size}]}))
        final = ns["_finish_leftovers"](self.dest, VID, VID)
        self.assertEqual(final, self.chan / f"{NAME}.mp4")
        self.assertTrue(final.exists())
        self.assertEqual(ns["_leftovers"](self.dest, VID), [])
        streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(final)],
                                 capture_output=True, text=True).stdout.split()
        self.assertEqual(sorted(streams), ["audio", "video"])

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg missing")
    def test_streams_in_the_working_folder_are_merged(self):
        # The owner's server: streams complete in .part-youtube, the .info.json next to where the video goes
        work = self.dest / ".part-youtube" / "Mastu"
        work.mkdir(parents=True)
        video, audio = work / f"{NAME}.f401.mp4", work / f"{NAME}.f251-1.webm"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=1", "-c:v", "mpeg4", str(video)], check=True)
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "libopus", str(audio)], check=True)
        (work / f"{NAME}.temp.mp4").write_bytes(b"half")
        (work / f"{NAME}.jpg").write_bytes(b"jpg")
        (self.chan / f"{NAME}.info.json").write_text(json.dumps({"requested_formats": [
            {"format_id": "401", "filesize": video.stat().st_size}, {"format_id": "251-1", "filesize": audio.stat().st_size}]}))
        self.assertIsNone(ns["_existing"](self.dest, VID))
        final = ns["_finish_leftovers"](self.dest, VID, VID)
        self.assertEqual(final, self.chan / f"{NAME}.mp4")
        self.assertTrue((self.chan / f"{NAME}.jpg").exists())       # thumbnail next to the video
        self.assertEqual(sorted(p.name for p in work.iterdir()), [])
        self.assertEqual(ns["_existing"](self.dest, VID), final)

    def test_incomplete_streams_are_downloaded_again(self):
        video = self.touch(f"{NAME}.f401.mp4", b"x" * 10)
        self.touch(f"{NAME}.f251.webm", b"y" * 10)
        (self.chan / f"{NAME}.info.json").write_text(json.dumps({"requested_formats": [
            {"format_id": "401", "filesize": 999}, {"format_id": "251", "filesize": 10}]}))
        self.assertIsNone(ns["_finish_leftovers"](self.dest, VID, VID))
        self.assertTrue(video.exists())     # left for yt-dlp; removed once the new download succeeds


if __name__ == "__main__":
    unittest.main()
