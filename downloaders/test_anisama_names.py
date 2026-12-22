"""anime-sama: the work's names kept next to its chapters (no network). Run with python3 -m unittest discover downloaders"""
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

try:
    from bs4 import BeautifulSoup
except ImportError:          # the script itself needs it
    BeautifulSoup = None

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import nexus_cli  # noqa: E402

SRC = open(os.path.join(HERE, "anisama.py"), encoding="utf-8").read()
# The title page of « Boruto » (anime-sama.to, November 2026), trimmed
PAGE = ('<div><h4 id="titreOeuvre" class="text-white">Boruto</h4>'
        '<h2 id="titreAlter" class="text-gray-400">Boruto : Naruto Next Generations, Boruto-Naruto Next Generations</h2></div>')


@unittest.skipIf(BeautifulSoup is None, "bs4 not installed")
class NamesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        i = SRC.index("def _page_names")
        j = SRC.index("\ndef ", SRC.index("def _save_names") + 5)
        cls.ns = {"re": re, "json": json, "Path": Path, "nexus_cli": nexus_cli}
        exec(SRC[i:j], cls.ns)

    def test_the_title_and_the_other_names_of_the_page(self):
        self.assertEqual(self.ns["_page_names"](BeautifulSoup(PAGE, "html.parser")),
                         ["Boruto", "Boruto : Naruto Next Generations", "Boruto-Naruto Next Generations"])
        self.assertEqual(self.ns["_page_names"](BeautifulSoup("<div>Maintenance</div>", "html.parser")), [])

    def test_kept_next_to_the_chapters_what_was_there_stays(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d) / "Boruto"
            folder.mkdir()
            (folder / ".nexus.json").write_text(json.dumps({"other": 1}))
            self.ns["_save_names"](folder, "boruto", ["Boruto", "Boruto : Naruto Next Generations", "Boruto"])
            data = json.loads((folder / ".nexus.json").read_text())
            self.assertEqual(data, {"other": 1, "anime_sama": {"slug": "boruto", "names": ["Boruto", "Boruto : Naruto Next Generations"]}})
            # A folder made for the first time; a broken file is replaced
            (folder / ".nexus.json").write_text("{nope")
            self.ns["_save_names"](Path(d) / "New", "new", ["New"])
            self.ns["_save_names"](folder, "boruto", ["Boruto"])
            self.assertEqual(json.loads((folder / ".nexus.json").read_text())["anime_sama"]["names"], ["Boruto"])
            self.assertTrue((Path(d) / "New" / ".nexus.json").exists())


if __name__ == "__main__":
    unittest.main()
