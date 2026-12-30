#!/usr/bin/env python3
"""
oxtorrent.py — films / séries / animes from OxTorrent, downloaded with aria2.

Built from the qBittorrent search plugin by CravateRouge (see the notice
below), turned into a Nexus script like films.py / movix.py / anisama.py:

    python3 oxtorrent.py                      menu (search, choose, download)
    python3 oxtorrent.py --json --search Q    JSON Lines for Nexus
    python3 oxtorrent.py --json --details oxtorrent:film:82140
    python3 oxtorrent.py --json --download oxtorrent:film:82140 --dest /media/films

The site changes domain often: the current one is read from the portal
https://ww1.click/oxtorrent/ (its iframe); when that one refuses the server
(Cloudflare's « humain » check on oxtorrent8.cc, December 2026) or is not
OxTorrent (the portal showed Torrent911, another site, December 2026), the known
addresses of SITES are tried (www.oxtorrent.co). The one that answers with
OxTorrent's pages is remembered for a day in data/oxtorrent.json; OXTORRENT_URL forces one.
Two kinds of pages are read: /detail/<n> (the portal's site) and
/torrent/<n>/<name> (oxtorrent.co, whose ids keep the name: oxtorrent:film:<n>-<name>).

The site gives a magnet and nothing else since then: trackers.py finds the people who share the torrent
(every tracker at once, for aria2), the queue says how it goes (« Recherche de sources… ») and, when nothing
comes, why (aria2()).

This file is also the engine of torrent911.py (Torrent911, a site of the same family):
use_site() gives it that site's name, addresses and ids. Torrent911 lists its results as
cards without size or seeds: the pages of the matching ones are read (DETAIL_LIMIT).

Where files go (what the Nexus library expects):
    films   <dest>/<Titre (Année)>/<vidéo>       (video files of the torrent, flattened)
    séries  <dest>/<Titre>/<contenu du torrent>  (episodes found by their S01E02 names)
    animes  <dest>/<Titre>/<contenu du torrent>
While downloading, everything stays in a hidden <dest>/.part-oxtorrent-<id>/ folder,
so a torrent cut in the middle is never taken for a finished one (and resumes).

Original plugin notice:
#VERSION: 1.0
#AUTHORS:   CravateRouge (github.com/CravateRouge)
# Redistribution and use in source and binary forms, with or without
# modification, are permitted provided that the following conditions are met:
#    * Redistributions of source code must retain the above copyright notice,
#      this list of conditions and the following disclaimer.
#    * Redistributions in binary form must reproduce the above copyright
#      notice, this list of conditions and the following disclaimer in the
#      documentation and/or other materials provided with the distribution.
#    * Neither the name of the author nor the names of its contributors may be
#      used to endorse or promote products derived from this software without
#      specific prior written permission.
# THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
# AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
# IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
# ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
# LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
# CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
# SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
# INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
# CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
# ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
# POSSIBILITY OF SUCH DAMAGE.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import quote, unquote, urljoin

import nexus_cli

JSON_MODE = nexus_cli.early_json()

import requests
from bs4 import BeautifulSoup

import trackers

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
SOURCE = "oxtorrent"        # ids (oxtorrent:film:…), hints, work folders, the kept address' mark
NAME = "OxTorrent"          # in messages
URL_ENV = "OXTORRENT_URL"   # forces the address
PORTAL = "https://ww1.click/oxtorrent/"
SITES = ["https://www.oxtorrent.co"]     # tried after the portal's address (same pages, no « humain » check)
DEFAULT_BASE = SITES[0]
BASE_FILE = DATA / "oxtorrent.json"


def use_site(source, name, sites, portal=None):
    """Another site of the same family (torrent911.py): its ids, name, addresses and kept address."""
    global SOURCE, NAME, URL_ENV, PORTAL, SITES, DEFAULT_BASE, BASE_FILE
    SOURCE, NAME, URL_ENV = source, name, source.upper() + "_URL"
    PORTAL, SITES, DEFAULT_BASE = portal, list(sites), sites[0]
    BASE_FILE = DATA / f"{source}.json"

FILMS_DIR = os.environ.get("FILMS_PATH") or "/media/films"
SERIES_DIR = os.environ.get("SERIES_PATH") or "/media/series"
ANIMES_DIR = os.environ.get("ANIMES_PATH") or "/media/animes"

TMDB_IMG = "https://image.tmdb.org/t/p/w342"
VIDEO_EXTS = (".mkv", ".mp4", ".avi", ".m4v", ".mov", ".wmv", ".ts", ".webm")
KEEP_EXTS = VIDEO_EXTS + (".srt", ".ass", ".ssa", ".sub", ".idx", ".vtt")

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
SESSION = requests.Session()
SESSION.headers.update({
    "User-Agent": UA,
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
    "Accept-Encoding": "gzip, deflate"
})

R = "\033[0m"; B = "\033[1m"; DIM = "\033[2m"; CY = "\033[96m"; GR = "\033[92m"; YE = "\033[93m"; RE = "\033[91m"


def c(text, *styles): return "".join(styles) + str(text) + R
def ok(t):   print(c("  ✅ " + t, GR))
def err(t):  print(c("  ✗  " + t, RE))
def warn(t): print(c("  ⚠  " + t, YE))
def step(t): print(c("  →  " + t, DIM))


# ── Site address ──────────────────────────────────────────────────────────────

FAILURES = []     # why pages could not be read, in plain French (the last one is told to Nexus)


def _host(url):
    return re.sub(r"^https?://", "", url or "").split("/")[0]


def portal_base():
    """The address the portal shows in its iframe (None when it cannot be read, or the site has no portal)."""
    if not PORTAL:
        return None
    try:
        r = SESSION.get(PORTAL, timeout=15)
        m = re.search(r"<iframe[^>]+id=[\"']main-iframe[\"'][^>]+src=[\"'](https?://[^\"'/]+)", r.text) \
            or re.search(r"<iframe[^>]+src=[\"'](https?://[^\"'/]*" + re.escape(SOURCE) + r"[^\"'/]*)", r.text, re.I)
        return m.group(1).rstrip("/") if m else None
    except requests.RequestException as e:
        print(f"portail: {e}")
        return None


def is_site(r):
    """The page is this site's: its name is on it (Torrent911, which OxTorrent's portal showed in December 2026,
    never names OxTorrent and lays its results out otherwise: nothing would be found there)."""
    return SOURCE in (_host(r.url) + " " + (r.text or "")[:300000]).lower()


def answers(base):
    """The address the site gives its pages from (no « humain » check, not down, this site), None if it does not.
    A redirect to another domain (the site moved) gives the new one."""
    try:
        r = SESSION.get(base + "/", timeout=20, headers={"Referer": base + "/"})
    except requests.RequestException as e:
        FAILURES.append(f"{_host(base)} ne répond pas ({type(e).__name__})")
        return None
    if r.status_code != 200:
        FAILURES.append(why_refused(r))
        return None
    if not is_site(r):
        FAILURES.append(f"{_host(r.url)} n’est pas {NAME} (un autre site)")
        return None
    moved = re.match(r"https?://[^/]+", r.url or "")
    return moved.group(0) if moved and _host(moved.group(0)) != _host(base) else base


def site_base(refresh=False):
    """Current address: OXTORRENT_URL (URL_ENV), else the first of the portal's / SITES that answers (remembered a day)."""
    forced = os.environ.get(URL_ENV)
    if forced:
        return forced.rstrip("/")
    saved = {}
    try:
        saved = json.loads(BASE_FILE.read_text(encoding="utf-8"))
    except Exception:
        pass
    if not saved.get(SOURCE):                 # remembered before its pages were checked (Torrent911): asked again
        saved = {}
    if not refresh and saved.get("base") and time.time() - saved.get("at", 0) < 86400:
        return saved["base"]
    tried = []
    for base in [portal_base(), *SITES, saved.get("base")]:
        if not base or base in tried:
            continue
        tried.append(base)
        base = answers(base)
        if base:
            try:
                DATA.mkdir(exist_ok=True)
                BASE_FILE.write_text(json.dumps({"base": base, "at": time.time(), SOURCE: True}), encoding="utf-8")
            except OSError as e:
                print(f"{BASE_FILE}: {e}")
            return base
    return saved.get("base") or DEFAULT_BASE


def why_refused(r):
    """Why the site answered this instead of the page."""
    host = _host(r.url)
    body = (r.text or "")[:6000].lower()
    cloudflare = "cloudflare" in r.headers.get("server", "").lower() or "cf-ray" in r.headers
    if cloudflare and r.status_code in (403, 429, 503) and any(
            k in body for k in ("just a moment", "un instant", "cf-chl", "challenge-platform", "enable javascript and cookies")):
        return (f"{host} demande maintenant une vérification « humain » (protection Cloudflare) : "
                "le serveur ne peut plus y faire de recherche")
    return f"{host} répond HTTP {r.status_code}"


def get_page(path, retry_portal=True):
    base = site_base()
    for attempt in range(2):
        try:
            r = SESSION.get(base + path, timeout=25, headers={"Referer": base + "/"})
            if r.status_code == 200:
                return r.text, base
            print(f"{base + path} -> {r.status_code}", file=sys.stderr)
            FAILURES.append(why_refused(r))
        except requests.RequestException as e:
            print(f"{base + path} -> {e}", file=sys.stderr)
            FAILURES.append(f"{_host(base)} ne répond pas ({type(e).__name__})")
        if attempt == 0 and retry_portal:
            base = site_base(refresh=True)      # the domain may have moved: ask the portal again
    return None, base


def unreachable():
    return f"{NAME} inaccessible : " + (FAILURES[-1] if FAILURES else "le site ne répond pas")


# ── Release names ─────────────────────────────────────────────────────────────

STOP = re.compile(
    r"\b(S\d{1,2}(?:E\d{1,4})?|E(?:p|pisode)?\s?\d{1,4}|Saison\s*\d+|INT[EÉ]GRALE|COMPLETE|MULTi|MULTI|TRUEFRENCH|FRENCH|SUBFRENCH|VOSTFR|"
    r"VFF|VFQ|VF2|VFI|\d{3,4}p|4K|UHD|HDLight|4KLight|WEB(?:-?DL|RIP)?|BluRay|BDRip|BRRip|DVDRip|HDTV|REMUX|"
    r"x26[45]|HEVC|H26[45])\b", re.I)


def parse_release(name):
    """'Inception.2010.MULTi.VFF.2160p…' -> title, year, season, langs, quality."""
    raw = re.sub(r"^\s*[\[\(][^\]\)]*[\]\)]\s*", "", name or "")   # [ OxTorrent.com ]
    n = re.sub(r"[._]+", " ", raw).strip()
    stop = STOP.search(n)
    end = stop.start() if stop else len(n)
    year = None
    for m in re.finditer(r"\b((?:19|20)\d{2})\b", n):
        if m.start() == 0:
            continue                      # « 1917 », « 2012 »: the year is the title
        year = int(m.group(1))            # before the tags it ends the title, after them it is only the year
        if m.start() <= end:
            end = m.start()
        break
    title = re.sub(r"\s+", " ", n[:end]).strip(" -–([")
    if not title:
        title = n.split(" ")[0]
    up = n.upper()
    langs = []
    if re.search(r"\bMULTI\b", up):
        langs.append("MULTI")
    if re.search(r"\b(TRUEFRENCH|FRENCH|VFF|VFQ|VF2|VFI)\b", up) and "MULTI" not in langs:
        langs.append("VF")
    if re.search(r"\bVOSTFR\b|\bSUBFRENCH\b", up):
        langs.append("VOSTFR")
    q = re.search(r"\b(2160p|1080p|720p|480p)\b", n, re.I) or re.search(r"\b(4KLight|HDLight|4K|UHD)\b", n, re.I) \
        or re.search(r"\b(REMUX|BluRay|BDRip|BRRip|WEB-?DL|WEBRip|WEB|HDTV|DVDRip)\b", n, re.I)
    quality = None
    if q:
        quality = q.group(1)
        quality = quality.lower() if re.fullmatch(r"\d{3,4}p", quality, re.I) else \
            {"bdrip": "BDRip", "brrip": "BRRip", "webrip": "WEBRip", "web-dl": "WEB-DL", "webdl": "WEB-DL", "web": "WEB",
             "hdtv": "HDTV", "dvdrip": "DVDRip", "bluray": "BluRay", "remux": "REMUX", "4klight": "4KLight",
             "hdlight": "HDLight", "4k": "4K", "uhd": "UHD"}.get(quality.lower(), quality)
    s = re.search(r"\bS(\d{1,2})(?:E(\d{1,4}))?\b|\bSaison\s*(\d+)", n, re.I)
    e = re.search(r"\bS\d{1,2}E(\d{1,4})\b|\bE(?:p|pisode)?\s?(\d{1,4})\b", n, re.I)
    return {"title": title, "year": year, "season": int(s.group(1) or s.group(3)) if s else None,
            "episode": int(e.group(1) or e.group(2)) if e else None, "langs": langs, "quality": quality}


def _norm(text):
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def kind_of(category):
    c_ = _norm(category)
    if "film" in c_:
        return "film"
    if "serie" in c_:
        return "serie"
    if "anime" in c_:
        return "anime"
    return None      # music, games, ebooks…: not for the library


def size_bytes(text):
    m = re.search(r"([\d.,]+)\s*([KMGT]?)o?B?", (text or "").upper().replace("O", "B"))
    if not m:
        return None
    mult = {"": 1, "K": 1024, "M": 1024 ** 2, "G": 1024 ** 3, "T": 1024 ** 4}[m.group(2)]
    try:
        return int(float(m.group(1).replace(",", ".")) * mult)
    except ValueError:
        return None


def _int(text):
    m = re.search(r"\d+", (text or "").replace(" ", ""))
    return int(m.group(0)) if m else 0


# ── Search ────────────────────────────────────────────────────────────────────

DETAIL_LINK = re.compile(r"/detail/(\d{1,10})(?:[/?#]|$)|/torrent/(\d{1,10})/([^/?#]+)")


def detail_id(href):
    """'/detail/82140' -> '82140'; '/torrent/130579/avatar-fire-and-ash-2025' -> '130579-avatar-fire-and-ash-2025'
    (oxtorrent.co answers 404 without the name). None for any other link."""
    m = DETAIL_LINK.search(href or "")
    if not m:
        return None
    if m.group(1):
        return m.group(1)
    name = quote(unquote(m.group(3)), safe="-_").replace(".", "%2E").replace("~", "%7E")
    return f"{m.group(2)}-{name}" if len(name) <= 400 else None


def detail_path(id_):
    """Inverse of detail_id: the page to read."""
    number, _, name = id_.partition("-")
    return f"/torrent/{number}/{name}" if name else f"/detail/{number}"


def _row_category(tr, name_cell):
    """« Films »: the type cell's title (portal's site), else the icon before the name (oxtorrent.co: <i class="Films">)."""
    cat = tr.select_one("td.liste-accueil-type")
    if cat and cat.get("title"):
        return cat["title"]
    found, box = [], cat or name_cell
    for x in (box.find_all(["i", "span", "img"]) if box else []):
        for v in (x.get("title"), x.get("alt"), " ".join(x.get("class") or [])):
            if v and v.strip():
                found.append(v.strip())
    return next((v for v in found if kind_of(v)), found[0] if found else "")


def parse_results(html):
    """Rows of the result table: name, detail id, category, size, seeds, leech.
    The portal's site names its cells (liste-accueil-*); oxtorrent.co does not: name, size, seeds, leech in that order.
    Torrent911 shows cards (.banner-byx: title, « FILMS » / « SERIES »), without size nor seeds: card=True, its page tells."""
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for card in soup.select(".banner-byx"):
        a = next((x for x in card.select(".banner-title a[href]") if detail_id(x["href"])), None)
        if not a:
            continue
        cat = card.select_one(".banner-qualite")
        out.append({"detail": detail_id(a["href"]), "name": (a.get("title") or a.get_text(" ", strip=True)).strip(),
                    "category": cat.get_text(" ", strip=True) if cat else "", "size": "", "seeds": 0, "leech": 0,
                    "card": True})
    for tr in soup.select("table tr"):
        a = next((x for x in tr.find_all("a", href=True) if detail_id(x["href"])), None)
        if not a:
            continue
        tds = tr.find_all("td")
        name_cell = a.find_parent("td")
        after = next((tds[i + 1:] for i, td in enumerate(tds) if td is name_cell), [])

        def cell(cls, i):
            x = tr.select_one(f"td.{cls}")
            if x is None and i < len(after) and not after[i].get("class"):
                x = after[i]
            return x.get_text(" ", strip=True) if x else ""
        out.append({
            "detail": detail_id(a["href"]),
            "name": (a.get("title") or a.get_text(" ", strip=True)).strip(),
            "category": _row_category(tr, name_cell),
            "size": cell("liste-accueil-taille", 0),
            "seeds": _int(cell("liste-accueil-sources", 1)),
            "leech": _int(cell("liste-accueil-clients", 2)),
        })
    return out


SEARCH = {"failed": False}     # the last search could not read the site (json_search says why)
PAGE_LINK = re.compile(r"""href=["'](?:https?://[^/"']+)?(/recherche/[^"']*?/(?:page/)?(\d+))["']""")


def next_page(html, n, path=None):
    """The link to result page n, as the page gives it: /recherche/<q>/page/<n> (oxtorrent.co), or /recherche/<q>/<n>
    (Torrent911: only a link of this search, path — the portal's site numbers its pages 51, 101… after the search)."""
    for m in PAGE_LINK.finditer(html or ""):
        link = m.group(1)
        if int(m.group(2)) != n:
            continue
        if "/page/" in link or (path and unquote(link.rsplit("/", 1)[0]).lower() == unquote(path).lower()):
            return link
    return None


MAX_PAGES = 4     # 50 (60 on oxtorrent.co) rows a page: a series with every episode in 3 languages needs more than one
DETAIL_LIMIT = 120     # cards without size nor seeds (Torrent911): the pages of the first ones are read, the others left out


def fill_cards(rows):
    """Torrent911's cards: size, seeds, release name and category from each one's page (a few at a time).
    A card whose page cannot be read is left out (no size, no seeds: nothing to choose it by)."""
    cards = [r for r in rows if r.get("card") and kind_of(r["category"])]      # music, games…: not read, left out
    if not any(r.get("card") for r in rows):
        return rows

    def one(row):
        html = get_page(detail_path(row["detail"]), retry_portal=False)[0]
        if not html:
            return False
        d = parse_detail(html)
        row.update(size=d["size"], seeds=d["seeds"], leech=d["leech"], release=d["release"] or None,
                   category=d["category"] or row["category"])
        return True

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=8) as pool:
        read = dict(zip(map(id, cards[:DETAIL_LIMIT]), pool.map(one, cards[:DETAIL_LIMIT])))
    return [r for r in rows if not r.get("card") or read.get(id(r))]


TORRENT_LINK = re.compile(r"""href=["'](?:https?://[^/"']+)?/(?:torrent|detail)/\d+""")


def _initials(text):
    """« S.W.A.T. » -> « SWAT », what the sites' search knows it by."""
    return re.sub(r"(?<![^\W_])(?:[^\W\d_]\.){2,}(?:[^\W\d_]\b)?", lambda m: m.group().replace(".", "") + " ", text)


def search(query):
    # Letters and digits: Torrent911 has no page for an apostrophe or a slash (404 for « l'été »).
    # 49 characters, what the site's search box takes, without half a word at the end
    q = re.sub(r"[\W_]+", " ", _initials(query)).strip()
    q = q if len(q) < 50 else q[:50].rpartition(" ")[0] or q[:49]
    words = [w for w in _norm(q).split() if len(w) > 1] or _norm(q).split()

    def named(rows):
        def has(name):                  # one-letter titles: words of the name, not letters anywhere in it
            name = f"{_norm(name)} {_norm(_initials(name))}"
            return all(w in name if len(w) > 1 else w in name.split() for w in words)
        return [r for r in rows if has(r["name"])]

    rows, longest = named(site_rows(q)), max(words, key=len, default="")
    if not rows and len(words) > 1 and len(longest) > 3 and not SEARCH["failed"]:
        # Torrent911 gives every torrent that has one of the words, the newest first (« Mission Impossible The Final
        # Reckoning »: the last episodes, « Final », of a hundred series): asked again with the longest word alone
        rows = named(site_rows(longest))
        SEARCH["failed"] = False
    rows = fill_cards(rows)
    rows.sort(key=lambda r: -r["seeds"])
    return rows


def site_rows(q):
    """Every row the site gives for q, a few pages of them (SEARCH says when it could not be read)."""
    path = "/recherche/" + quote(q)
    html, base = get_page(path)
    SEARCH["failed"] = not html
    if not html:
        return []
    found = parse_results(html)
    if not found and not re.search(r"<table\b", html, re.I) and len(TORRENT_LINK.findall(html)) >= 10:
        # Torrents on the page, but no results table: a layout this script does not read — told, not « no results »
        FAILURES.append(f"{_host(base)} : sa page de résultats a changé, Nexus ne sait plus la lire")
        SEARCH["failed"] = True
        return []
    page, n = html, 2
    while n <= MAX_PAGES and next_page(page, n, path):    # oxtorrent.co, Torrent911: one page after the other
        page = get_page(next_page(page, n, path), retry_portal=False)[0] or ""
        rows = parse_results(page)
        if not rows:
            break
        found += rows
        n += 1
    offsets = [] if n > 2 else sorted({int(o) for o in re.findall(re.escape(path) + r"/(\d+)", html) if int(o) > 1})
    offsets = [o for o in (51, 101, 151) if o in offsets or (offsets and o <= max(offsets))][: MAX_PAGES - 1]
    if offsets:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=3) as pool:
            for page in pool.map(lambda o: get_page(f"{path}/{o}", retry_portal=False)[0], offsets):
                found += parse_results(page or "")
    return found


# ── TMDB (posters, exact title for the library) ───────────────────────────────

_TMDB = {}


def tmdb_match(title, year, kind):
    key = nexus_cli.env_value("TMDB_API_KEY")
    k = (title.lower(), year, kind)
    if not key or k in _TMDB:
        return _TMDB.get(k)
    media = "movie" if kind == "film" else "tv"
    hit = None
    try:
        params = {"api_key": key, "query": title, "language": "fr-FR"}
        if year:
            params["year" if media == "movie" else "first_air_date_year"] = year
        res = SESSION.get(f"https://api.themoviedb.org/3/search/{media}", params=params, timeout=10).json()
        hit = (res.get("results") or [None])[0]
    except Exception:
        pass
    _TMDB[k] = {"id": hit["id"], "media_type": media,
                "poster_url": TMDB_IMG + hit["poster_path"] if hit.get("poster_path") else None,
                "description": (hit.get("overview") or None),
                "title": hit.get("title") or hit.get("name"),
                "year": int((hit.get("release_date") or hit.get("first_air_date") or "0")[:4] or 0) or None} if hit else None
    return _TMDB[k]


# ── Versions: one card per film / series ──────────────────────────────────────
# The site lists every release on its own line (720p, 1080p, 4K, VF, VOSTFR…).
# Nexus shows one card per film and per series, with the versions inside.

try:
    from guessit import guessit as _guessit       # proven release-name parser (apt: python3-guessit)
except Exception:                                  # missing: the regexes below do the job
    _guessit = None

LANG_RULES = [   # (token, label, family) — first match wins
    (r"\bMULTI\b", "MULTI", "MULTI"),
    (r"\b(VOSTFR|SUBFRENCH|FASTSUB)\b", "VOSTFR", "VOSTFR"),
    (r"\bTRUEFRENCH\b", "TRUEFRENCH", "VF"),
    (r"\bVFF\b", "VFF", "VF"),
    (r"\bVFQ\b", "VFQ", "VF"),
    (r"\b(VF2|VFI|FRENCH|VF)\b", "VF", "VF"),
]
SOURCE_RULES = [
    (r"\bREMUX\b", "REMUX"), (r"\b(BDRip|BRRip)\b", "BDRip"), (r"\b(Blu-?Ray|UHD)\b", "BluRay"),
    (r"\bWEB-?DL\b", "WEB-DL"), (r"\bWEB-?Rip\b", "WEBRip"), (r"\bHDTV\b", "HDTV"), (r"\bDVDRip\b", "DVDRip"),
    (r"\bHDRip\b", "HDRip"), (r"\b4KLight\b", "4KLight"), (r"\bHDLight\b", "HDLight"), (r"\bWEB\b", "WEB-DL"),
    (r"\bDVD\b", "DVDRip"),
]
CODEC_RULES = [(r"\b(x265|HEVC|H\.?265)\b", "x265"), (r"\b(x264|AVC|H\.?264)\b", "x264"), (r"\bAV1\b", "AV1"),
               (r"\bXviD\b", "XviD")]


def _clean_name(name):
    """Release name without the site's additions: extension, « (Titre en clair) », double dots."""
    plain = None
    m = re.search(r"\s\(([^()]*[A-Za-zÀ-ÿ][^()]*)\)\s*$", name or "")
    if m:
        plain, name = m.group(1).strip(), name[: m.start()]
    name = re.sub(r"\.(mkv|mp4|avi|m4v|ts)$", "", name.strip(), flags=re.I)
    return re.sub(r"\.{2,}", ".", name).strip(), plain


def group_key(title):
    """« Georgie & Mandy's First Marriage » == « Georgie.and.Mandys.First.Marriage »."""
    t = _norm(re.sub(r"['’`´]", "", (title or "").replace("&", " and ")))
    words = [w for w in t.split() if w not in ("the", "and", "le", "la", "les")]
    return " ".join(words) or t


def analyse(name):
    """Everything the release name says: title, year, season / episode(s), resolution, source, codec, language."""
    clean, plain = _clean_name(name)
    spaced = re.sub(r"[._]+", " ", clean)
    g = {}
    if _guessit:
        try:
            g = dict(_guessit(clean))
        except Exception:
            g = {}
    rel = parse_release(clean)                      # regex fallback (and what guessit misses)
    title = g.get("title") if isinstance(g.get("title"), str) else rel["title"]
    year = g.get("year") if isinstance(g.get("year"), int) else rel["year"]

    # Season / episode(s): S02E12-22, S02e22, S01, E1180
    season = episode = None
    episodes = None
    m = re.search(r"\bS(\d{1,2})\s?E(\d{1,4})(?:\s?-\s?E?(\d{1,4}))?\b", spaced, re.I)
    if m:
        season, a, b = int(m.group(1)), int(m.group(2)), m.group(3)
        if b and int(b) > a:
            episodes = list(range(a, int(b) + 1))
        else:
            episode = a
    else:
        m = re.search(r"\bS(\d{1,2})\b|\bSaison\s*(\d{1,2})\b", spaced, re.I)
        if m:
            season = int(m.group(1) or m.group(2))
        e = re.search(r"\bE(?:p|pisode)?\s?(\d{1,4})\b", spaced, re.I)
        if e:
            episode = int(e.group(1))
    if season is None and isinstance(g.get("season"), int):
        season = g["season"]
    if episode is None and episodes is None and isinstance(g.get("episode"), int):
        episode = g["episode"]
    elif episode is None and episodes is None and isinstance(g.get("episode"), list):
        episodes = sorted(x for x in g["episode"] if isinstance(x, int))

    up = spaced.upper()
    language = family = None
    for rx, label, fam in LANG_RULES:
        if re.search(rx, up):
            language, family = label, fam
            break
    if not language and g.get("subtitle_language"):
        language, family = "VOSTFR", "VOSTFR"
    elif not language and str(g.get("language", "")).startswith("fr"):
        language, family = "VF", "VF"

    res = re.search(r"\b(2160p|1080p|720p|576p|480p)\b", spaced, re.I)
    resolution = res.group(1).lower() if res else None
    if not resolution and re.search(r"\b(4K|UHD|4KLight)\b", spaced, re.I):
        resolution = "2160p"
    if not resolution and isinstance(g.get("screen_size"), str) and re.fullmatch(r"\d{3,4}p", g["screen_size"]):
        resolution = g["screen_size"]
    if not resolution and re.search(r"\bHDLight\b", spaced, re.I):
        resolution = "1080p"
    source = next((label for rx, label in SOURCE_RULES if re.search(rx, spaced, re.I)), None)
    codec = next((label for rx, label in CODEC_RULES if re.search(rx, spaced, re.I)), None)
    return {"title": title, "plain_title": plain, "year": year, "season": season, "episode": episode,
            "episodes": episodes, "resolution": resolution, "source": source, "codec": codec,
            "language": language, "language_family": family}


def _version(row, kind, a):
    return {"id": f"{SOURCE}:{kind}:{row['detail']}", "release": row.get("release") or row["name"], "resolution": a["resolution"],
            "source": a["source"], "codec": a["codec"], "language": a["language"], "language_family": a["language_family"],
            "size": row["size"], "size_bytes": size_bytes(row["size"]), "seeders": row["seeds"], "leechers": row["leech"]}


def group_rows(rows):
    """Search rows -> [{kind, key, title, year, versions | seasons}] (one per film / series)."""
    seen, unique = {}, []
    for row in rows:                       # the same release is sometimes listed twice
        k = ((row.get("release") or row["name"]).strip().lower(), row["size"])
        if k in seen:
            if row["seeds"] > seen[k]["seeds"]:
                unique[unique.index(seen[k])] = row
                seen[k] = row
            continue
        seen[k] = row
        unique.append(row)

    analysed = []
    for row in unique:
        kind = kind_of(row["category"])
        if not kind:
            continue
        a = analyse(row["name"])
        if row.get("release"):             # Torrent911: the card's title names the work, its page the release
            r_ = analyse(row["release"])   # what the files are (« MULTi » where the card says « TRUEFRENCH »)
            for k in ("resolution", "source", "codec", "language", "language_family", "season", "episode", "episodes"):
                if r_[k] is not None:
                    a[k] = r_[k]
        if kind == "film" and (a["season"] or a["episode"] or a["episodes"]):
            kind = "serie"                 # an episode filed under Films
        analysed.append((row, kind, a))

    groups = {}
    for row, kind, a in analysed:
        key = (kind, group_key(a["title"]), a["year"])
        g = groups.setdefault(key, {"kind": kind, "key": group_key(a["title"]), "title": a["plain_title"] or a["title"],
                                    "year": a["year"], "rows": []})
        if a["plain_title"] and not g["title"] == a["plain_title"]:
            g["title"] = a["plain_title"]       # « (Georgie & Mandy's First Marriage) » reads better than the dotted name
        g["rows"].append((row, a))
    # A series' releases carry the year of its first season or of the one they hold (« …2024.S01 »,
    # « …2025.S02 »): one card, under its first year. Years far apart are another series of that name (a remake).
    for kind_, key_ in {k[:2] for k in groups if k[0] != "film"}:
        head = last = None
        for k in sorted((k for k in groups if k[:2] == (kind_, key_) and k[2] is not None), key=lambda k: k[2]):
            if head is not None and k[2] - last <= 10:
                groups[head]["rows"] += groups.pop(k)["rows"]
            else:
                head = k
            last = k[2]
    # No year on some releases: they join the only group of the same title
    for key in [k for k in groups if k[2] is None]:
        same = [k for k in groups if k[:2] == key[:2] and k[2] is not None]
        if len(same) == 1:
            groups[same[0]]["rows"] += groups.pop(key)["rows"]

    out = []
    for g in groups.values():
        kind = g["kind"]
        g["title"] = next((a["plain_title"] for _, a in g["rows"] if a["plain_title"]), g["title"])   # also from merged groups
        if kind == "film":
            g["versions"] = [_version(r, kind, a) for r, a in g["rows"]]
        else:
            seasons = {}
            for r, a in g["rows"]:
                n = a["season"] or 1
                s_ = seasons.setdefault(n, {"number": n, "episodes": {}, "packs": {}})
                v = _version(r, kind, a)
                if a["episode"] is not None:
                    s_["episodes"].setdefault(a["episode"], {"number": a["episode"], "title": None, "versions": []})["versions"].append(v)
                else:
                    eps = a["episodes"]
                    label = f"Épisodes {eps[0]}–{eps[-1]}" if eps else "Saison complète"
                    s_["packs"].setdefault(label, {"label": label, "episodes": eps, "versions": []})["versions"].append(v)
            g["seasons"] = [{"number": n, "episodes": sorted(s_["episodes"].values(), key=lambda e: e["number"]),
                             "packs": sorted(s_["packs"].values(), key=lambda p: (p["episodes"] is not None, p["label"]))}
                            for n, s_ in sorted(seasons.items())]
        g["seeders"] = sum(r["seeds"] for r, _ in g["rows"])
        del g["rows"]
        out.append(g)
    out.sort(key=lambda g: -g["seeders"])
    return out


def _tmdb_episode_titles(tv_id, season):
    key = nexus_cli.env_value("TMDB_API_KEY")
    if not key:
        return {}
    try:
        d = SESSION.get(f"https://api.themoviedb.org/3/tv/{tv_id}/season/{season}",
                        params={"api_key": key, "language": "fr-FR"}, timeout=10).json()
        return {e["episode_number"]: e.get("name") for e in d.get("episodes", []) if e.get("name")}
    except Exception:
        return {}


# ── Detail page ───────────────────────────────────────────────────────────────

def parse_detail(html):
    soup = BeautifulSoup(html, "html.parser")
    info = {}
    for tr in soup.select("#collapseOne table tr, table.table tr"):
        tds = tr.find_all("td")
        if len(tds) >= 2:
            label = _norm(tds[0].get_text(" ", strip=True))
            if label and label not in info:
                info[label] = tds[1].get_text(" ", strip=True)
    torrent = soup.select_one("a[href*='/get_torrents/']")
    magnet = soup.select_one("a[href^='magnet:']")
    img = soup.select_one("#torrentsimage img[src]")
    desc = soup.select_one("#torrentsdesc")
    release = desc.select_one(".maximum") if desc else None
    if desc and not release:              # Torrent911's films: <strong>Dune.2021.MULTi.TRUEFRENCH…</strong> then the story
        release = next((s for s in desc.find_all("strong", recursive=False)
                        if re.fullmatch(r"[^\s/]+\.[^\s/]+", s.get_text(strip=True))), None)
    text = desc.get_text("\n", strip=True) if desc else ""
    if release:
        text = text.replace(release.get_text(" ", strip=True), "", 1).strip()
    # oxtorrent.co has no « Titre » row: the release is the page's title (« Avatar.Fire.and.Ash.2025… - OxTorrent.co »)
    page_title = soup.title.get_text(" ", strip=True) if soup.title else ""
    page_title = re.sub(r"\s+[-–|]\s+[^-–|]*" + re.escape(SOURCE) + r"[^-–|]*$", "", page_title, flags=re.I).strip()
    return {
        "title": info.get("titre", "") or page_title,
        "category": info.get("categories", ""),
        "size": info.get("poids du fichier", ""),
        "seeds": _int(info.get("seeders", "")),
        "leech": _int(info.get("leechers", "")),
        "release": release.get_text(" ", strip=True) if release else "",
        "description": re.sub(r"\s+", " ", text)[:600] or None,
        "poster_url": img["src"] if img else None,
        "torrent": torrent["href"] if torrent else None,
        "magnet": magnet["href"] if magnet else None,
    }


# ── aria2 ─────────────────────────────────────────────────────────────────────

UNITS = {"B": 1, "KiB": 1024, "MiB": 1024 ** 2, "GiB": 1024 ** 3, "TiB": 1024 ** 4}
PROGRESS = re.compile(
    r"\[#\w+\s+(?:SEED\([^)]*\)\s+)?([\d.]+)(B|KiB|MiB|GiB|TiB)/([\d.]+)(B|KiB|MiB|GiB|TiB)(?:\((\d+)%\))?"
    r"(?:.*?CN:(\d+))?(?:.*?DL:([\d.]+)(B|KiB|MiB|GiB|TiB))?(?:.*?ETA:([\dhms]+))?")


def parse_progress(line):
    """'[#2089b0 1.2GiB/4.3GiB(28%) CN:44 SD:12 DL:6.1MiB ETA:8m33s]' -> numbers.
    « 0B/0B CN:3 » (total 0): only the magnet is there, the list of files is asked from the people found."""
    m = PROGRESS.search(line)
    if not m:
        return None
    eta = None
    if m.group(9):
        parts = dict((u, int(v)) for v, u in re.findall(r"(\d+)([hms])", m.group(9)))
        eta = parts.get("h", 0) * 3600 + parts.get("m", 0) * 60 + parts.get("s", 0)
    return {"done": float(m.group(1)) * UNITS[m.group(2)], "total": float(m.group(3)) * UNITS[m.group(4)],
            "percent": int(m.group(5)) if m.group(5) else None, "people": int(m.group(6) or 0),
            "speed": float(m.group(7)) * UNITS[m.group(8)] if m.group(7) else None, "eta": eta}


NO_ARIA2 = "aria2 n'est pas installé sur le serveur (sudo apt-get install -y aria2)"
# How long to wait for the first person to give something, in seconds; after that aria2's own limit, 30 minutes without a byte
NO_NETWORK_S, NOBODY_S, SILENT_S = 60, 300, 600
QUIET_S = 20                # nobody sends any more: said in the queue
EXITS = {9: "Plus de place sur le disque du serveur",
         **dict.fromkeys((14, 15, 16, 17, 18), "Le serveur n'a pas pu écrire les fichiers (droits du dossier ?)")}


def sources(swarm, called):
    """How many people were found (`called`: those aria2 is calling, it finds some by itself). One, when nobody
    has all the files, is the server itself: the trackers know it since it asked."""
    found = max(len(swarm.people), called)
    return found if found > 1 or swarm.seeds else 0


def _found(n):
    return f"{n} sources trouvées" if n > 1 else "1 source trouvée"


def nobody_comes(swarm, waited, called):
    """Why nobody has given anything after `waited` seconds, None while it is worth waiting."""
    if waited > NO_NETWORK_S and not called and swarm.network_blocked():
        return "Le réseau du serveur bloque les torrents : aucun annuaire de sources ne répond"
    found = sources(swarm, called)
    if waited > NOBODY_S and not found:
        return "Personne ne partage ce torrent en ce moment : choisis une autre version"
    if waited > SILENT_S:
        return f"{_found(found)}, mais aucune ne répond : " + (
            "le réseau du serveur bloque peut-être les torrents" if found >= 10 else "choisis une autre version")
    return None


def _lines(stream):
    """What a program writes, line by line (a status line ends with « \\r »)."""
    buf = b""
    while chunk := stream.read(4096):
        *lines, buf = re.split(rb"[\r\n]", buf + chunk)
        yield from (t for t in (raw.decode("utf-8", "replace").strip() for raw in lines) if t)


def aria2(source, work_dir, item):
    """Downloads a .torrent file or a magnet into work_dir (resumes). None when it is complete, else why it is not."""
    nexus_cli.emit("progress", item=item, percent=None, note="Recherche de sources…")
    swarm = trackers.Swarm(source)
    # A magnet: the list of files comes first, from the people found; kept in work_dir, not asked again after a pause
    def listed():
        return not source.startswith("magnet:") or any(Path(work_dir).glob("*.torrent"))
    kept = listed()
    cmd = ["aria2c", f"--dir={work_dir}", "--seed-time=0", "--bt-stop-timeout=1800", "--summary-interval=2",
           "--console-log-level=warn", "--enable-color=false", "--show-console-readout=false",
           "--file-allocation=none", "--continue=true", "--follow-torrent=mem", "--bt-save-metadata=true",
           "--bt-load-saved-metadata=true", "--max-overall-upload-limit=1M", "--auto-file-renaming=false",
           *swarm.aria2_options(), source]
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0)
    except FileNotFoundError:
        swarm.close()
        return NO_ARIA2
    throttle, t0 = nexus_cli.Throttle(), time.monotonic()
    done, came, called, percent, why, heard = None, False, 0, 0, None, t0
    for line in _lines(proc.stdout):
        p, now = parse_progress(line), time.monotonic()
        if p is None:
            if not line.startswith(("***", "FILE:", "-", "===")):
                print(line)
            continue
        # Somebody gives something: bytes, or the list of files (its size first)
        gives = bool(p["speed"]) or p["done"] > (p["done"] if done is None else done)
        came = came or gives or (p["total"] > 0 and not kept)
        done, heard, called = p["done"], now if gives else heard, max(called, p["people"])
        listing = not listed()
        percent = None if listing else p["percent"] or 0
        why = None if came else nobody_comes(swarm, now - t0, called)
        if why:
            proc.terminate()
            break
        if came and not listing and now - heard < QUIET_S:
            nexus_cli.video_progress(item, p["done"], p["total"], p["speed"], percent, p["eta"], throttle)
        elif throttle.ready():
            found = sources(swarm, called)
            nexus_cli.emit("progress", item=item, percent=percent, note=
                           "Plus personne n'envoie pour l'instant…" if percent and came
                           else f"{_found(found)}, connexion…" if found else "Recherche de sources…")
    try:
        code = proc.wait(20)
    except subprocess.TimeoutExpired:
        proc.kill()
        code = proc.wait()
    proc.stdout.close()
    swarm.close()
    if code == 0 and not why:
        return None
    print(f"aria2: code {code}, {percent or 0} %; {swarm.summary()}")
    if code == 7 and not why:             # 30 minutes without a byte
        why = f"Plus personne n'envoie la suite ({percent} % reçus) : relance-le plus tard, il reprendra là" if percent \
            else "Les sources trouvées n'envoient rien : choisis une autre version"
    return why or EXITS.get(code) or f"Le torrent s'est arrêté (aria2 : code {code})"


def _videos(folder):
    return [p for p in Path(folder).rglob("*") if p.is_file() and p.suffix.lower() in VIDEO_EXTS
            and not re.search(r"(^|[^a-z])sample([^a-z]|$)", p.name, re.I)]


def safe_name(text):
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", text or "").strip(" .")
    return re.sub(r"\s+", " ", text)[:150] or "Torrent"


def place(work_dir, kind, title, year, dest, tmdb_id=None, folder=None):
    """Moves the finished torrent where the library looks (a series / anime: the library show's
    folder when Nexus gives it). Returns (folder, video files)."""
    work = Path(work_dir)
    if kind == "film":
        target = Path(dest) / safe_name(f"{title} ({year})" if year else title)
        target.mkdir(parents=True, exist_ok=True)
        moved = []
        for f in sorted(p for p in work.rglob("*") if p.is_file() and p.suffix.lower() in KEEP_EXTS
                        and not p.name.startswith(".")):
            if f.suffix.lower() in VIDEO_EXTS and re.search(r"(^|[^a-z])sample([^a-z]|$)", f.name, re.I):
                continue
            to = target / f.name
            if not to.exists():
                shutil.move(str(f), str(to))
            moved.append(to)
        return target, [p for p in moved if p.suffix.lower() in VIDEO_EXTS]
    # A series / anime already downloaded by movix (« Titre_avec_underscores »), anime-sama or
    # under another title: same folder, so the library shows it once
    target = nexus_cli.series_folder(dest, title, safe_name(title), tmdb_id, folder=folder)
    target.mkdir(parents=True, exist_ok=True)
    for entry in work.iterdir():
        if entry.name.startswith(".") or (entry.is_file() and entry.suffix in (".aria2", ".torrent")):     # aria2's own files
            continue
        to = target / entry.name
        if to.exists() and entry.is_dir():
            for sub in entry.rglob("*"):         # same folder already there (resumed / re-download): merge
                if sub.is_file():
                    rel = target / entry.name / sub.relative_to(entry)
                    rel.parent.mkdir(parents=True, exist_ok=True)
                    if not rel.exists():
                        shutil.move(str(sub), str(rel))
        elif not to.exists():
            shutil.move(str(entry), str(to))
    return target, _videos(target)


def write_hint(kind, folder, paths, tmdb):
    """Exact TMDB id next to the files (read by the library scan, like movix downloads)."""
    if not tmdb or not paths:
        return
    hint = json.dumps({"source": SOURCE, "media_type": tmdb["media_type"], "tmdb_id": tmdb["id"],
                       "title": tmdb.get("title")}) + "\n"
    try:
        if kind == "film":
            for p in paths:
                h = p.with_name(f".{p.name}.nexus.json")
                if not h.exists():
                    h.write_text(hint, encoding="utf-8")
        elif kind == "serie":
            h = Path(folder) / ".nexus.json"
            if not h.exists():
                h.write_text(hint, encoding="utf-8")
    except OSError as e:
        print(f"hint: {e}")


def fetch_torrent(base, detail, work_dir):
    """The .torrent file (no DHT needed for the metadata), else the magnet."""
    if detail.get("torrent"):
        try:
            r = SESSION.get(base + detail["torrent"], timeout=30, headers={"Referer": base + "/"})
            if r.status_code == 200 and r.content[:1] == b"d":
                f = Path(work_dir) / ".source.torrent"
                f.write_bytes(r.content)
                return str(f)
        except requests.RequestException as e:
            print(f"torrent: {e}")
    return detail.get("magnet")


# ── Nexus (--json) ────────────────────────────────────────────────────────────

def _parse_id(id_):
    m = re.fullmatch(re.escape(SOURCE) + r":(film|serie|anime):(\d{1,10}(?:-[A-Za-z0-9_%-]{1,400})?)", id_ or "")
    if not m:
        nexus_cli.fail(f"Identifiant invalide : {id_}")
    return m.group(1), m.group(2)


def json_search(query, limit):
    rows = search(query)
    if SEARCH["failed"]:
        nexus_cli.emit("error", message=unreachable())
    groups = group_rows(rows)[: (limit or 12)]

    def one(g):
        tmdb = tmdb_match(g["title"], g["year"], g["kind"])
        res = {"id": f"{SOURCE}:group:{g['kind']}:{re.sub(r'[^a-z0-9]+', '-', g['key'])}-{g['year'] or ''}".rstrip("-"),
               "source": SOURCE, "kind": g["kind"], "title": (tmdb or {}).get("title") or g["title"],
               "year": g["year"] or (tmdb or {}).get("year"), "poster_url": (tmdb or {}).get("poster_url"),
               "description": (tmdb or {}).get("description"), "tmdb_id": (tmdb or {}).get("id")}
        if g["kind"] == "film":
            res["versions"] = g["versions"]
        else:
            if tmdb:
                for s_ in g["seasons"]:
                    names = _tmdb_episode_titles(tmdb["id"], s_["number"]) if s_["episodes"] else {}
                    for e in s_["episodes"]:
                        e["title"] = names.get(e["number"])
            res["seasons"] = g["seasons"]
        return res

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=6) as pool:
        for res in pool.map(one, groups):
            nexus_cli.emit("result", **res)


def json_details(id_):
    kind, page_id = _parse_id(id_)
    html, base = get_page(detail_path(page_id))
    if not html:
        nexus_cli.fail(unreachable())
    d = parse_detail(html)
    rel = parse_release(d["release"] or d["title"])
    tmdb = tmdb_match(rel["title"], rel["year"], kind) if kind != "anime" else None
    poster = urljoin(base + "/", d["poster_url"]) if d["poster_url"] else None    # Torrent911: /pictures/…
    nexus_cli.emit("details", id=id_, kind=kind, title=rel["title"], year=rel["year"],
                   poster_url=poster or (tmdb or {}).get("poster_url"),
                   description=d["description"] or (tmdb or {}).get("description"),
                   release=d["release"] or d["title"], size=d["size"], seeds=d["seeds"], leech=d["leech"],
                   langs=rel["langs"], quality=rel["quality"], season=rel["season"], episode=rel["episode"],
                   downloadable=bool(d["torrent"] or d["magnet"]))


def json_download(args):
    kind, page_id = _parse_id(args.download)
    if not shutil.which("aria2c"):
        nexus_cli.fail(NO_ARIA2)
    dest = args.dest or {"film": FILMS_DIR, "serie": SERIES_DIR, "anime": ANIMES_DIR}[kind]
    html, base = get_page(detail_path(page_id))
    if not html:
        nexus_cli.fail(unreachable())
    d = parse_detail(html)
    rel = parse_release(d["release"] or d["title"])
    item = d["release"] or rel["title"]
    nexus_cli.emit("item_start", name=item, index=1, total=1)

    def failed(message):
        # No item: a job is one torrent, and its long name before the reason hid it in the queue
        nexus_cli.emit("error", message=message, fatal=False)
        nexus_cli.emit("done", ok=0, failed=1, skipped=0)
        return 2

    if not (d["torrent"] or d["magnet"]):
        return failed("Pas de lien torrent sur cette page")
    os.makedirs(dest, exist_ok=True)
    need = size_bytes(d["size"])
    free = shutil.disk_usage(dest).free
    work = Path(dest) / f".part-{SOURCE}-{page_id.split('-')[0]}"
    already = sum(f.stat().st_size for f in work.rglob("*") if f.is_file()) if work.exists() else 0
    if need and free + already < need * 1.02:
        return failed(f"Pas assez de place : {d['size']} à télécharger, {free / 1024 ** 3:.1f} GB libres")
    work.mkdir(parents=True, exist_ok=True)
    source = fetch_torrent(base, d, work)
    why = aria2(source, str(work), item) if source else "Le fichier torrent de cette page est illisible"
    if why:
        # Keep what was received (resumed when retried), but not a folder with nothing of the files
        if not any(f.is_file() and f.suffix not in (".aria2", ".torrent") for f in work.rglob("*")):
            shutil.rmtree(work, ignore_errors=True)
        return failed(why)
    tmdb = tmdb_match(rel["title"], rel["year"], kind) if kind != "anime" else None
    title = (tmdb or {}).get("title") or rel["title"]
    folder, paths = place(work, kind, title, rel["year"], dest, (tmdb or {}).get("id"), getattr(args, "folder", None))
    shutil.rmtree(work, ignore_errors=True)
    if not paths:
        return failed("Aucune vidéo dans ce torrent")
    write_hint(kind, folder, paths, tmdb)
    for p in paths:
        nexus_cli.emit("item_done", name=item, path=str(p))
    nexus_cli.emit("done", ok=1, failed=0, skipped=0)
    return 0


def json_main():
    args = nexus_cli.parser(f"{SOURCE}.py — mode Nexus").parse_args()
    if args.search is not None:
        json_search(args.search, args.limit)
        nexus_cli.emit("done")
    elif args.details:
        json_details(args.details)
        nexus_cli.emit("done")
    elif args.download:
        sys.exit(json_download(args))
    else:
        nexus_cli.fail("Option non prise en charge")


# ── Menu (without --json) ─────────────────────────────────────────────────────

def main():
    print(c(f"\n  {NAME} — films, séries, animes (aria2)\n", B, CY))
    while True:
        q = input(c("  Rechercher (0 = quitter) : ", B)).strip()
        if q in ("", "0"):
            return
        rows = [r for r in search(q) if kind_of(r["category"])][:25]
        if not rows:
            warn(unreachable() if SEARCH["failed"] else "Aucun résultat.")
            continue
        for i, r in enumerate(rows, 1):
            print(f"  {c(i, B, CY):>3}. [{r['category'][:6]}] {r['name']}  {c(r['size'], DIM)}  {c(str(r['seeds']) + ' seeds', GR)}")
        choice = input("  Numéro (0 = retour) : ").strip()
        if not choice.isdigit() or not 0 < int(choice) <= len(rows):
            continue
        row = rows[int(choice) - 1]
        kind = kind_of(row["category"])
        dest = {"film": FILMS_DIR, "serie": SERIES_DIR, "anime": ANIMES_DIR}[kind]
        step(f"Téléchargement dans {dest}…")
        code = json_download(SimpleNamespace(download=f"{SOURCE}:{kind}:{row['detail']}", dest=dest))
        (ok if code == 0 else err)("Terminé" if code == 0 else "Échec")


def run(json_mode):
    """Both modes (torrent911.py runs this after use_site)."""
    if json_mode:
        json_main()
        return
    try:
        main()
    except KeyboardInterrupt:
        print("\n\nAu revoir !")


if __name__ == "__main__":
    run(JSON_MODE)
