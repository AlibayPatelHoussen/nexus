"""anime-sama: an anime's episodes go to its folder already in the library (no network).
Run with python3 -m unittest discover downloaders"""
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import nexus_cli  # noqa: E402

SRC = open(os.path.join(HERE, "anisama.py"), encoding="utf-8").read()
JF = "One Piece (1999) [tmdbid-37854]"


def _snippet(name):
    i = SRC.index(f"def {name}")
    return SRC[i:SRC.index("\ndef ", i + 5)]


class AnimeFolderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.ns = {"re": re, "json": json, "Path": Path, "nexus_cli": nexus_cli, "ANIME_DL_DIR": self.root}
        for name in ("slugify", "_save_names", "_slug_in", "_hint_slug", "_anime_root", "_anime_folder"):
            exec(_snippet(name), self.ns)

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, *parts):
        f = self.root.joinpath(*parts)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
        return f

    def where(self, title="One Piece", slug="one-piece", names=(), folder=None):
        return self.ns["_anime_root"](title, slug, names, folder)

    def test_new_anime(self):
        self.assertEqual(self.where(), self.root / "One Piece")
        self.assertEqual(self.ns["_anime_folder"]("One Piece", "saison1", "vostfr", self.where()),
                         self.root / "One Piece" / "Saison1 — VOSTFR")

    def test_folder_renamed_for_jellyfin(self):
        # The owner's server: episode 4 made « One Piece » beside the renamed folder, two titles
        self.put(JF, "Season 01", "One Piece S01E01.mkv")
        self.assertEqual(self.where(), self.root / JF)

    def test_torrent_name(self):
        self.put("One.Piece.S01.VOSTFR.1080p.WEB", "One.Piece.S01E01.mkv")
        self.assertEqual(self.where(), self.root / "One.Piece.S01.VOSTFR.1080p.WEB")

    def test_never_merged_here(self):
        # Moving a title's files away would drop its progress: Nexus' renames join the titles
        old = self.put("One Piece", "Saison 1", "ep1.mp4")
        self.put(JF, "Season 01", "One Piece S01E04.mkv")
        self.assertEqual(self.where(), self.root / JF)
        self.assertTrue(old.exists())

    def test_library_title_folder_first(self):
        self.put(JF, "Season 01", "One Piece S01E01.mkv")
        self.put("Mes animes One Piece", "ep1.mp4")
        self.assertEqual(self.where(folder="Mes animes One Piece"), self.root / "Mes animes One Piece")
        # Only a folder of the library, by its name
        for bad in ("../x", "..", "/tmp", "Absent"):
            self.assertEqual(self.where(folder=bad), self.root / JF, bad)

    def test_folder_kept_for_the_work(self):
        self.put("Wan Pisu", "Saison1 — VOSTFR", "ep1.mp4")
        self.ns["_save_names"](self.root / "Wan Pisu", "one-piece", ["One Piece"])
        self.assertEqual(self.where(), self.root / "Wan Pisu")
        self.assertEqual(json.loads((self.root / "Wan Pisu" / ".nexus.json").read_text())["anime_sama"]["slug"], "one-piece")
        # Its episodes gone (joined another title): not that folder any more
        (self.root / "Wan Pisu" / "Saison1 — VOSTFR" / "ep1.mp4").unlink()
        self.put(JF, "Season 01", "One Piece S01E01.mkv")
        self.assertEqual(self.where(), self.root / JF)

    def test_another_name_of_the_work(self):
        self.put("Wan Pisu", "ep1.mp4")
        self.assertEqual(self.where(names=["Wan Pisu", "ワンピース"]), self.root / "Wan Pisu")
        # Two folders named like it: neither (a near name must not take another series' episodes)
        self.put("Wan.Pisu.2023", "ep1.mp4")
        self.assertEqual(self.where(names=["Wan Pisu"]), self.root / "One Piece")


class MangaFolderTest(unittest.TestCase):
    """A manga's chapters go to its folder already in the library, whichever site filled it first."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.ns = {"re": re, "json": json, "Path": Path, "nexus_cli": nexus_cli, "DOWNLOAD_DIR": self.root}
        for name in ("slugify", "_save_names", "_slug_in", "_manga_root", "_scan_pdf", "_scan_there"):
            exec(_snippet(name), self.ns)

    def put(self, *parts):
        f = self.root.joinpath(*parts)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")
        return f

    def where(self, title="One Piece", slug="one-piece", folder=None):
        return self.ns["_manga_root"](title, slug, folder)

    def test_as_before(self):
        self.assertEqual(self.where(), self.root / "One Piece")
        self.put("One Piece", "VF", "Chapitre 1.pdf")
        self.assertEqual(self.where(), self.root / "One Piece")
        self.assertEqual(self.ns["_scan_pdf"](self.where(), "VF Noir et blanc", 1100),
                         self.root / "One Piece" / "VF Noir et blanc" / "Chapitre 1100.pdf")

    def test_folder_of_the_library_title(self):
        self.put("Solo Leveling (Webtoon)", "VF", "Chapitre 1.cbz")
        self.assertEqual(self.where("Solo Leveling", "solo-leveling", "Solo Leveling (Webtoon)"), self.root / "Solo Leveling (Webtoon)")
        for bad in ("../x", "..", "/tmp", "Absent"):
            self.assertEqual(self.where("Solo Leveling", "solo-leveling", bad), self.root / "Solo Leveling", bad)

    def test_the_same_name_written_otherwise(self):
        self.put("Komi-san wa, Comyushou desu", "VF", "Chapitre 1.cbz")
        self.assertEqual(self.where("Komi san wa Comyushou desu", "komi"), self.root / "Komi-san wa, Comyushou desu")
        # Two of them, or a comic: neither is taken
        self.put("KOMI SAN WA COMYUSHOU DESU", "VF", "Chapitre 1.cbz")
        self.assertEqual(self.where("Komi san wa Comyushou desu", "komi"), self.root / "Komi san wa Comyushou desu")
        self.put("Bone!", "VF", "Tome 1.cbz")
        nexus_cli.save_title_hint(self.root / "Bone!", "comics", {"id": "comics:manga:bone~t"})
        self.assertEqual(self.where("Bone", "bone"), self.root / "Bone")
        # A name without Latin letters is never « the same » as another one
        self.put("進撃の巨人", "VF", "Chapitre 1.cbz")
        self.assertEqual(self.where("ワンピース", "wan"), self.root / "ワンピース")

    def test_folder_kept_for_the_work(self):
        self.put("Boruto NNG", "VF", "Chapitre 1.pdf")
        self.ns["_save_names"](self.root / "Boruto NNG", "boruto", ["Boruto"])
        self.assertEqual(self.where("Boruto", "boruto"), self.root / "Boruto NNG")
        # A one-shot of the page is another title: its own folder (no slug)
        self.assertEqual(self.where("Boruto — One Shot", None), self.root / "Boruto — One Shot")

    def test_a_chapter_from_another_site_is_there(self):
        there = lambda n: self.ns["_scan_there"](self.root / "One Piece", "VF", n)
        self.assertIsNone(there(1))
        cbz = self.put("One Piece", "VF", "Chapitre 1.cbz")
        self.assertEqual(there(1), cbz)
        self.put("One Piece", "VF", "Chapitre 2", "0001.jpg")
        self.assertEqual(there(2), self.root / "One Piece" / "VF" / "Chapitre 2")
        # An empty folder, one still being written, another number: not there
        (self.root / "One Piece" / "VF" / "Chapitre 3").mkdir()
        self.put("One Piece", "VF", ".part-Chapitre 4", "0001.jpg")
        self.put("One Piece", "VF", "Chapitre 55.cbz")
        self.assertEqual([there(3), there(4), there(5)], [None, None, None])


class SeriesFolderNoMerge(unittest.TestCase):
    def test_only_looked_at(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            for folder, f in (("One Piece", "ep1.mp4"), ("One Piece", "ep2.mp4"), (JF, "S01E03.mkv")):
                (root / folder).mkdir(exist_ok=True)
                (root / folder / f).write_bytes(b"x")
            self.assertEqual(nexus_cli.series_folder(root, "One Piece", "One Piece", merge=False), root / JF)
            self.assertTrue((root / "One Piece" / "ep1.mp4").exists())
            self.assertFalse((root / JF / "ep1.mp4").exists())


if __name__ == "__main__":
    unittest.main()
