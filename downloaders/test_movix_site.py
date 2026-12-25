"""movix.py: the site's address follows it when it moves (no network: a fake HTTP session).
Run with python3 -m unittest discover downloaders"""
import html
import json
import os
import re
import tempfile
import time
import types
import unittest
from urllib.parse import urljoin, urlparse

try:
    import requests
except ImportError:          # the script itself needs it; nothing to test without it
    requests = None

SRC = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "movix.py"), encoding="utf-8").read()


def home(script="/assets/index-abc.js"):
    """A movix page: its name, its scripts (polyfills first, like the real one)"""
    return ('<html><head><meta property="og:site_name" content="Movix" />'
            '<script type="module" crossorigin src="/assets/polyfills-x.js"></script>'
            f'<script type="module" crossorigin src="{script}"></script></head><body></body></html>')


SCRIPT = ("const t=`https://api.themoviedb.org/3`,u=`https://api.themoviedb.org/3/movie`,v=`https://api.themoviedb.org/3/tv`;"
          "vo=`https://api.%s`;fetch(`${vo}/api/x`);"
          "{name:e(`footer.ourUrls`),path:`https://officiel.example`,icon:1}")

OFFICIAL = """<html><head>
<meta name="description" content="Mise à jour : la seule adresse officielle de Movix est %(active)s. Évite les clones." />
<script type="application/ld+json">{"acceptedAnswer":{"text":"La bonne adresse de Movix en ce moment est %(active)s."}}</script>
</head><body>
<h2>Adresse officielle active</h2>
<p>La seule adresse active de Movix est <a href="https://%(active)s/">%(active)s</a>.</p>
<h2>Domaines Movix historiques (bloqués)</h2>
<ul><li>movix.college — Bloqué par les FAI</li><li>movix.site — Nom de domaine expiré</li></ul>
<h2>Faux sites à éviter</h2>
<ul class="clones"><li>movix.bet — se prétend "officiel"</li><li>movix.casa — se prétend "officiel"</li></ul>
</body></html>"""


class Resp:
    def __init__(self, status, text, url):
        self.status_code, self.text, self.url = status, text, url


class FakeSession:
    """Pages by address: (status, text) or ("redirect", where); any other address is gone"""

    def __init__(self, pages):
        self.pages, self.asked = pages, []
        self.headers = {}

    def get(self, url, timeout=None, **_):
        self.asked.append(url)
        key = url.rstrip("/")
        seen = 0
        while key in self.pages and self.pages[key][0] == "redirect" and seen < 5:
            key, seen = self.pages[key][1].rstrip("/"), seen + 1
        if key not in self.pages:
            raise requests.ConnectionError(f"gone: {url}")
        status, text = self.pages[key]
        return Resp(status, text, key + "/")


@unittest.skipIf(requests is None, "requests not installed")
class SiteAddressTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        start = SRC.index("# ── Adresse du site (elle change)")
        end = SRC.index("# Nexus copy: since December 2026 movix's API answers browsers only")
        self.ns = {"os": os, "re": re, "json": json, "time": time, "html": html, "requests": requests,
                   "urljoin": urljoin, "urlparse": urlparse, "info": lambda *_: None, "__file__": os.path.join(self.dir, "movix.py"),
                   "DEFAULT_SITE_URL": "https://movix.ninja", "DEFAULT_API_URL": "https://api.movix.ninja/api",
                   "MOVIX_SITE": "https://movix.ninja", "MOVIX_API": "https://api.movix.ninja/api",
                   "VODIX_HEADERS": {}, "PAGE_API": types.SimpleNamespace(site=None), "nexus_cli": __import__("nexus_cli")}
        exec(SRC[start:end], self.ns)
        self.ns["SITE_FILE"] = os.path.join(self.dir, "data", "movix_site.json")
        self.ns["OFFICIAL_URL"] = "https://movix.online"

    def web(self, pages):
        self.ns["SESSION"] = FakeSession(pages)
        self.ns["_SITE"].clear()
        return self.ns["SESSION"]

    def save(self, **data):
        self.ns["_save_site"](data)

    def saved(self):
        with open(self.ns["SITE_FILE"], encoding="utf-8") as f:
            return json.load(f)

    def test_the_official_page_names_the_active_address_never_a_clone(self):
        named, bad = self.ns["official_address"](OFFICIAL % {"active": "movix.ninja"})
        self.assertEqual(named, "https://movix.ninja")
        self.assertEqual(bad, {"movix.college", "movix.site", "movix.bet", "movix.casa"})
        # A page naming a clone as active (or a blocked domain): nothing
        self.assertEqual(self.ns["official_address"](OFFICIAL % {"active": "movix.bet"})[0], None)
        self.assertEqual(self.ns["official_address"]("<html>Rien ici</html>"), (None, set()))
        self.assertEqual(self.ns["official_address"]("<p>Seul movix.neuf est actif.</p>")[0], "https://movix.neuf")

    def test_the_api_is_the_one_of_the_site_not_tmdb(self):
        api_of = self.ns["api_of"]
        self.assertEqual(api_of(SCRIPT % "movix.ninja", "https://movix.ninja"), "https://api.movix.ninja/api")
        # The site moved, its API elsewhere but with its name
        self.assertEqual(api_of(SCRIPT % "movix.cloud", "https://movix.ninja"), "https://api.movix.cloud/api")
        self.assertIsNone(api_of("fetch(`https://api.themoviedb.org/3`)", "https://movix.ninja"))
        self.assertEqual(self.ns["official_of"](SCRIPT % "movix.ninja"), "https://officiel.example")

    def test_the_address_that_works_is_kept_with_its_api(self):
        self.web({"https://movix.ninja": (200, home()), "https://movix.ninja/assets/polyfills-x.js": (200, "polyfill()"),
                  "https://movix.ninja/assets/index-abc.js": (200, SCRIPT % "movix.ninja")})
        self.assertEqual(self.ns["site_url"](), "https://movix.ninja")
        self.assertEqual(self.ns["_SITE"]["api"], "https://api.movix.ninja/api")
        self.assertMatch(self.saved(), url="https://movix.ninja", ok=True, how="default", api="https://api.movix.ninja/api",
                         official="https://officiel.example", lost=None)

    def test_a_redirect_to_its_new_domain_is_followed(self):
        self.save(url="https://movix.ninja", ok=True, api="https://api.movix.ninja/api")
        self.web({"https://movix.ninja": ("redirect", "https://movix.neuf"), "https://movix.neuf": (200, home()),
                  "https://movix.neuf/assets/index-abc.js": (200, SCRIPT % "movix.neuf"),
                  "https://movix.online": (200, OFFICIAL % {"active": "movix.neuf"})})
        self.assertEqual(self.ns["use_site"](), "https://movix.neuf")
        self.assertMatch(self.saved(), url="https://movix.neuf", ok=True, how="redirect", lost=None,
                         previous="https://movix.ninja", api="https://api.movix.neuf/api")
        # Every page and call of the run uses it
        self.assertEqual((self.ns["MOVIX_SITE"], self.ns["MOVIX_API"]), ("https://movix.neuf", "https://api.movix.neuf/api"))
        self.assertEqual(self.ns["VODIX_HEADERS"], {"Referer": "https://movix.neuf/", "Origin": "https://movix.neuf"})
        self.assertEqual(self.ns["PAGE_API"].site, "https://movix.neuf")

    def test_gone_without_a_redirect_the_official_page_says_where(self):
        self.save(url="https://movix.ninja", ok=True, api="https://api.movix.ninja/api", official="https://officiel.example")
        self.web({"https://officiel.example": (200, OFFICIAL % {"active": "movix.neuf"}), "https://movix.neuf": (200, home()),
                  "https://movix.neuf/assets/index-abc.js": (200, SCRIPT % "movix.neuf")})
        self.assertEqual(self.ns["site_url"](), "https://movix.neuf")
        self.assertMatch(self.saved(), url="https://movix.neuf", ok=True, how="official", lost="https://movix.ninja")

    def test_never_to_a_clone(self):
        # The old domain taken over, leading to a clone: not followed, down for Nexus
        self.save(url="https://movix.ninja", ok=True, api="https://api.movix.ninja/api")
        self.web({"https://movix.ninja": ("redirect", "https://movix.bet"), "https://movix.bet": (200, home()),
                  "https://movix.online": (200, OFFICIAL % {"active": "movix.neuf"})})
        self.assertIsNone(self.ns["site_url"]())
        self.assertMatch(self.saved(), url="https://movix.ninja", ok=False, why="site")
        # …the address movix's official page gives, when it answers
        self.web({"https://movix.ninja": ("redirect", "https://movix.bet"), "https://movix.bet": (200, home()),
                  "https://movix.online": (200, OFFICIAL % {"active": "movix.neuf"}), "https://movix.neuf": (200, home()),
                  "https://movix.neuf/assets/index-abc.js": (200, SCRIPT % "movix.neuf")})
        self.assertEqual(self.ns["site_url"](), "https://movix.neuf")
        self.assertMatch(self.saved(), url="https://movix.neuf", ok=True, how="official", lost="https://movix.ninja", why=None)

    def test_nothing_answers_down_since_the_first_time(self):
        self.save(url="https://movix.ninja", ok=False, why="site", down_since="2026-12-17T08:00:00Z")
        self.web({})
        self.assertIsNone(self.ns["use_site"]())
        self.assertMatch(self.saved(), ok=False, why="site", down_since="2026-12-17T08:00:00Z", url="https://movix.ninja")
        # The addresses kept are used all the same
        self.assertEqual(self.ns["MOVIX_SITE"], "https://movix.ninja")

    def test_an_api_refusing_every_call_is_down_until_one_answers(self):
        pages = {"https://movix.ninja": (200, home()), "https://movix.ninja/assets/index-abc.js": (200, SCRIPT % "movix.ninja")}
        self.web(pages)
        self.ns["site_url"]()
        seen = self.ns["_API_SEEN"]
        seen.update(ok=0, bad=3)
        self.ns["note_api"]()
        self.assertMatch(self.saved(), ok=False, why="api")
        # The next run finds the site: still down for Nexus while its API refuses (no « ça remarche » too soon)
        self.web(pages)
        self.ns["site_url"]()
        self.assertMatch(self.saved(), ok=False, why="api")
        seen.update(ok=1, bad=0)
        self.ns["note_api"]()
        self.assertMatch(self.saved(), ok=True, why=None, down_since=None)

    def test_the_site_not_found_is_what_nexus_tells_not_the_api(self):
        self.save(url="https://movix.ninja", ok=False, why="site", down_since="2026-12-17T08:00:00Z")
        self.ns["_API_SEEN"].update(ok=0, bad=2)
        self.ns["note_api"]()
        self.assertMatch(self.saved(), why="site")

    def assertMatch(self, data, **want):
        self.assertEqual({k: data.get(k) for k in want}, want)


if __name__ == "__main__":
    unittest.main()
