"""films.py: titles and years read from the site's film cards (no network).
Run with python3 -m unittest discover downloaders"""
import os
import re
import unicodedata
import unittest
from urllib.parse import urljoin, urlparse

try:
    from bs4 import BeautifulSoup
except ImportError:          # the script itself needs it; nothing to test without it
    BeautifulSoup = None

SRC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "films.py"), encoding="utf-8").read()
BASE = "https://zagziv.com/65b2ee4/home/zagziv"


def card(n, title, year, genre="Fantastique"):
    """A film card as zagziv.com shows them (December 2026): the poster link has an empty alt,
    the title is a second link to the same film, the year and genre are in .note"""
    return (f'<div class="c c1"><div class="c__cadre"><a class="aff" href="/65b2ee4/b/zagziv/{n}">'
            f'<img alt="" src="https://image.tmdb.org/t/p/w300/p{n}.jpg"></a>'
            f'<span class="mq3"><span class="sag">Saga</span></span><button class="res"></button></div>'
            f'<a class="c__titre" href="/65b2ee4/b/zagziv/{n}">{title}</a>'
            f'<span class="note"><span>{year}</span><span>{genre}</span></span></div>')


ZAGZIV = ('<html><body><header><form method="post" action="/65b2ee4/home/zagziv">'
          '<input type="search" name="searchword"></form></header><main><div class="grid">'
          + card(42440880, "Avatar", 2009) + card(54157064, "Avatar : La Voie de l'eau", 2022)
          + card(67667020, "Avatar : De feu et de cendres", 2025, "Science-Fiction")
          + '</div></main></body></html>')


@unittest.skipIf(BeautifulSoup is None, "bs4 not installed")
class FilmCardsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ns = {"re": re, "urljoin": urljoin, "urlparse": urlparse, "unicodedata": unicodedata, "CHOSEN_TITLE": None}
        for start, end in (("# ── Film cards", "\ndef scrape_category"),
                           ("def _parse_films_with_posters", "\ndef _encode_id"),
                           ("def _split_year", "\ndef _tmdb_poster"),
                           ("def _file_title", "\nasync def playwright_download")):
            exec(SRC[SRC.index(start):SRC.index(end)], cls.ns)
        cls.ns["_parse_films_original"] = cls.ns["parse_films_from_page"]

    def parse(self, html):
        return self.ns["_parse_films_with_posters"](BeautifulSoup(html, "html.parser"), BASE)

    def test_the_title_link_next_to_the_poster_gives_the_title_and_the_card_its_year(self):
        films = self.parse(ZAGZIV)
        self.assertEqual([(f["title"], f.get("year")) for f in films], [
            ("Avatar", 2009), ("Avatar : La Voie de l'eau", 2022), ("Avatar : De feu et de cendres", 2025)])
        self.assertEqual(films[0]["url"], "https://zagziv.com/65b2ee4/b/zagziv/42440880")
        self.assertEqual(films[0]["poster"], "https://image.tmdb.org/t/p/w300/p42440880.jpg")
        self.assertFalse(any(re.fullmatch(r"\d+", f["title"]) for f in films))   # what the owner saw

    def test_what_is_in_a_template_is_not_on_the_page(self):
        """tiktav.com, December 2026: « Recherches en tendance » gave « 63735528 » under every search."""
        trends = ('<template id="mp-tend"><p>Recherches en tendance</p><a class="tt__n" href="/65b2ee4/b/zagziv/63735528">'
                  '<span class="tt__rang">14</span><span class="mp__nom">La Femme de ménage</span></a></template>')
        films = self.parse(ZAGZIV.replace("<main>", trends + "<main>"))
        self.assertEqual([f["title"] for f in films], ["Avatar", "Avatar : La Voie de l'eau", "Avatar : De feu et de cendres"])

    def test_a_title_only_in_the_card_heading(self):
        html = ('<div class="grid"><div class="item"><a href="/x/b/site/1"><img src="a.jpg"></a><h3>Dune</h3>'
                '<span>2021</span></div><div class="item"><a href="/x/b/site/2"><img src="b.jpg"></a>'
                '<h3>Dune : Deuxième partie</h3><span>2024</span></div></div>')
        self.assertEqual([(f["title"], f.get("year")) for f in self.parse(html)],
                         [("Dune", 2021), ("Dune : Deuxième partie", 2024)])

    def test_the_older_cards_still_read_the_same(self):
        html = ('<a class="film-card" href="/c0de123/b/dune/42"><img alt="Dune (2021)"></a>'
                '<a class="trend-card" href="/c0de123/b/alien/7"><div class="trend-card-title">Alien</div></a>'
                '<a href="/c0de123/b/le-mans-66/9"></a>')
        films = {f["url"].rsplit("/", 2)[-2]: f for f in self.parse(html)}
        self.assertEqual(films["dune"]["title"], "Dune (2021)")
        self.assertEqual(self.ns["_split_year"](films["dune"]["title"]), ("Dune", 2021))
        self.assertEqual(films["alien"]["title"], "Alien")
        self.assertEqual(films["le-mans-66"]["title"], "9")                 # nothing better: the address
        self.assertNotIn("year", films["dune"])

    def test_a_year_in_the_title_is_not_taken_for_the_card_s(self):
        films = self.parse('<div><a href="/x/b/site/1"><img alt="2012"></a><span>2009</span></div>')
        self.assertEqual((films[0]["title"], films[0]["year"]), ("2012", 2009))

    def test_the_file_is_named_after_the_film_chosen_when_the_page_does_not_name_it(self):
        file_title = self.ns["_file_title"]
        self.assertEqual(file_title("Avatar (2009) en streaming", "zagziv"), "Avatar (2009) en streaming")
        self.ns["CHOSEN_TITLE"] = "Avatar : La Voie de l'eau"
        try:
            self.assertEqual(file_title("zagziv - films en streaming", "zagziv"), "Avatar : La Voie de l'eau")
            self.assertEqual(file_title("AVATAR : LA VOIE DE L’EAU (2022)", "zagziv"), "AVATAR : LA VOIE DE L’EAU (2022)")
            self.assertEqual(file_title("", "zagziv"), "Avatar : La Voie de l'eau")
            page = "https://tiktav.example/c0de/b/tiktav/3"
            self.assertEqual(file_title("Tiktav - Avatar : La voie de l'eau (2022)", "x", page), "Avatar : La voie de l'eau (2022)")
            self.assertEqual(file_title("Tiktav - Films en streaming", "x", page), "Avatar : La Voie de l'eau")
        finally:
            self.ns["CHOSEN_TITLE"] = None
        self.assertEqual(file_title("  ", "Avatar"), "Avatar")
        # The site's own name, before the film's or after it; never a part of the film's
        for title, site, name in (("Tiktav - Matrix (1999)", "www.tiktav", "Matrix (1999)"), ("Dune (2021) | TIKTAV", "tiktav", "Dune (2021)"),
                                  ("Spider-Man (2002)", "spider", "Spider-Man (2002)"), ("Avatar - Tiktav - Dune", "tiktav", "Avatar - Tiktav - Dune")):
            self.assertEqual(file_title(title, "x", f"https://{site}.example/b/1"), name)


def answer(*cards, h1="Résultats", meant=""):
    """The page of a search on tiktav.com (December 2026)"""
    form = (f'<p class="pr__rien">Vouliez-vous dire <button form="pr-proche">{meant}</button> ?</p><form id="pr-proche" method="post" hidden>'
            f'<input type="hidden" name="searchword" value="{meant}"></form>') if meant else ""
    return f'<html><header><input type="search" name="searchword" value="x"></header><main><h1>{h1}</h1>{form}{"".join(cards)}</main></html>'


TREND = card(1, "Digger", 2026) + card(2, "Dune : Deuxième Partie", 2024)
AVATAR = (card(3, "Avatar", 2009), card(4, "Avatar : La voie de l'eau", 2022))


@unittest.skipIf(BeautifulSoup is None, "bs4 not installed")
class FilmSearchTest(unittest.TestCase):
    PAGES = {
        "avatar": answer(*reversed(AVATAR)),
        "avatar 2": answer(TREND, h1="Rien pour « avatar 2 »", meant="Avatar"),
        "interstellar": answer(TREND, h1="Rien pour « interstellar »"),
        "jawan": answer(TREND, h1="Rien pour « jawan »", meant="Maman"),
        "maman": answer(card(5, "Maman, j'ai raté l'avion !", 1990)),
        "l'odyssee de pi": answer(TREND, h1="Rien pour « l'odyssee de pi »"),
        "odyssee": answer(card(6, "L'Odyssée de Pi", 2012), card(7, "2001 : L'Odyssée de l'espace", 1968)),
        "james bond": answer(card(8, "Casino Royale", 2006), card(9, "Skyfall", 2012)),
    }

    def setUp(self):
        self.asked = []

        def get_page(url, method="GET", data=None):
            q = data["searchword"].lower()
            self.asked.append(q)
            return type("R", (), {"text": self.PAGES[q], "url": url}) if q in self.PAGES else None
        self.ns = {"re": re, "urljoin": urljoin, "BeautifulSoup": BeautifulSoup, "nexus_cli": __import__("nexus_cli"), "get_page": get_page}
        for start, end in (("# ── Film cards", "\ndef scrape_category"), ("# « Rien pour", "\ndef search_local")):
            exec(SRC[SRC.index(start):SRC.index(end)], self.ns)

    def search(self, q):
        return [f["title"] for f in self.ns["search_online"]({"search_url": BASE, "search_field": "searchword", "base_url": BASE}, q)]

    def test_the_film_called_what_was_typed_comes_first(self):
        self.assertEqual(self.search("avatar"), ["Avatar", "Avatar : La voie de l'eau"])
        self.assertEqual(self.search("james bond"), ["Casino Royale", "Skyfall"])      # the site knows the saga

    def test_the_films_of_the_day_are_not_an_answer(self):
        """« Rien pour « interstellar » » was followed by 30 films that have nothing to do with it."""
        self.assertEqual(self.search("interstellar"), [])

    def test_what_the_site_thinks_was_meant(self):
        self.assertEqual(self.search("avatar 2"), ["Avatar : La voie de l'eau", "Avatar"])
        self.assertEqual(self.search("jawan"), [])                                     # not « Maman »

    def test_the_longest_word_alone_keeps_only_what_is_close(self):
        self.assertEqual(self.search("l'odyssee de pi"), ["L'Odyssée de Pi"])


if __name__ == "__main__":
    unittest.main()
