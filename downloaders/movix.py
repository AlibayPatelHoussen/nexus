# -*- coding: utf-8 -*-
#!/usr/bin/env python3
"""
movix.py - Téléchargeur de séries/films pour movix (movix.ninja)
  - Séries → /media/series
  - Films  → /media/films
"""

import asyncio
import atexit
import functools
import html
import itertools
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
from typing import NamedTuple
from urllib.parse import parse_qs, urlencode, urljoin, urlparse

import requests
from playwright.async_api import async_playwright

# Nexus: --json mode (no menu, JSON Lines on stdout)
import nexus_cli
JSON_MODE = nexus_cli.early_json()

# ── Config ────────────────────────────────────────────────────────────────────

TMDB_KEY    = os.environ.get("TMDB_API_KEY") or nexus_cli.env_value("TMDB_API_KEY")
TMDB_BASE   = "https://api.themoviedb.org/3"
# Nexus copy: movix moves (movix.college → movix.ninja, December 2026): these are the addresses written here,
# data/movix_site.json keeps the ones that work now (use_site(), « Adresse du site » below)
DEFAULT_SITE_URL = "https://movix.ninja"
DEFAULT_API_URL  = "https://api.movix.ninja/api"
MOVIX_SITE  = DEFAULT_SITE_URL
MOVIX_API   = DEFAULT_API_URL

# ── Langues ───────────────────────────────────────────────────────────────────
# Nexus copy. VOSTA: the original sound with English subtitles, for what nobody subtitled in French (many
# Indian series); each language has its folder: VF/, VOSTFR/, VOSTA/
LANGS     = ("VF", "VOSTFR", "VOSTA")
SUBS_IN   = {"VOSTFR": "fr", "VOSTA": "en"}      # the subtitles that make it
SUBS_NAME = {"fr": "français", "en": "anglais"}

# ── Dossiers serveur ──────────────────────────────────────────────────────────
SERIES_DIR  = "/media/series"
FILMS_DIR   = "/media/films"
os.makedirs(SERIES_DIR, exist_ok=True)
os.makedirs(FILMS_DIR,  exist_ok=True)

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/123.0.0.0 Safari/537.36"
)

# ── Couleurs ──────────────────────────────────────────────────────────────────

R  = "\033[0m"; B  = "\033[1m"; DIM = "\033[2m"
CY = "\033[96m"; GR = "\033[92m"; YE = "\033[93m"
RE = "\033[91m"; BL = "\033[94m"; MG = "\033[95m"

def c(text, *styles): return "".join(styles) + str(text) + R
def sep():   print(c("-" * 54, DIM))
def ok(t):   print(c("  OK  " + t, GR))
def err(t):  print(c("  X   " + t, RE))
def warn(t): print(c("  !   " + t, YE))
def info(t): print(c("  .   " + t, BL))
def dl(t):   print(c("  v   " + t, CY))
def step(t): print(c("  ->  " + t, DIM))

RETOUR = "__RETOUR__"

def prompt(msg):
    try:
        val = input(msg).strip()
        if val in ("0", "r", "retour", "back", ""):
            return RETOUR
        return val
    except (KeyboardInterrupt, EOFError):
        return RETOUR

def choose_one(items, label_fn, prompt_txt="Choix"):
    if not items:
        warn("Aucun resultat.")
        return RETOUR
    print(c("   0. <- Retour", DIM))
    for i, item in enumerate(items, 1):
        print(f"  {c(str(i).rjust(3), B, CY)}. {label_fn(item)}")
    while True:
        val = prompt(f"\n{prompt_txt} (0=retour): ")
        if val == RETOUR:
            return RETOUR
        try:
            idx = int(val)
            if 1 <= idx <= len(items):
                return items[idx - 1]
        except ValueError:
            pass
        print(f"  Entrez un nombre entre 0 et {len(items)}.")

def choose_many(items, label_fn):
    if not items:
        warn("Aucun episode.")
        return []
    print(c("   0. <- Retour", DIM))
    for i, item in enumerate(items, 1):
        print(f"  {c(str(i).rjust(3), B, CY)}. {label_fn(item)}")
    print(c("\n  Exemples : '1'  '1 3 5'  '2-6'  'all'", DIM))
    while True:
        val = prompt("\n  Episodes a telecharger : ")
        if val == RETOUR:
            return []
        val = val.strip().lower()
        if val == "all":
            return items
        m = re.fullmatch(r"(\d+)-(\d+)", val)
        if m:
            a, b = int(m.group(1)), int(m.group(2))
            if 1 <= a <= b <= len(items):
                return items[a - 1:b]
        parts = re.split(r"[\s,]+", val)
        selected, valid = [], True
        for p in parts:
            try:
                idx = int(p)
                if 1 <= idx <= len(items):
                    selected.append(items[idx - 1])
                else:
                    valid = False; break
            except ValueError:
                valid = False; break
        if valid and selected:
            return selected
        print("  Format invalide.")

def slugify(text):
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '', text)
    # Never « . », « .. » nor a hidden name (a title from TMDB / the site)
    text = re.sub(r'\s+', ' ', text).strip().lstrip(".").strip()
    return text.replace(' ', '_') if text.strip(".") else "video"

# ── Session HTTP ──────────────────────────────────────────────────────────────

SESSION = requests.Session()
SESSION.headers.update({
    "User-Agent": UA,
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
    "Referer": MOVIX_SITE + "/",
    "Origin":  MOVIX_SITE,
})

# ── Adresse du site (elle change) ─────────────────────────────────────────────
# Nexus copy: movix moves from one domain to another (movix.college → movix.ninja). The address that
# works is kept in data/movix_site.json (out of Git: updates keep it; Nexus' Réglages can set it) with
# its API's, read in the site's own script. When the site stops answering, the script follows it: a
# redirect to its new domain, else the address movix's official page gives (movix.online, « Nos URLs »
# on the site) — never a domain that page lists as a clone or as blocked (clones copy movix's look).
# ok / why / down_since / lost: what Nexus tells the admins (« en panne », « nouvelle adresse »).

SITE_FILE    = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "movix_site.json")
OFFICIAL_URL = "https://movix.online"
_MAX_TRIES   = 8
_ALLOW_PRIVATE = False   # (tests: local servers)
_DOMAIN = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}"
_SITE_NAME = re.compile(r"""og:site_name["'][^>]*content=["']Movix["']|content=["']Movix["'][^>]*og:site_name""", re.I)
# « La seule adresse active de Movix est movix.ninja », « La bonne adresse de Movix en ce moment est … »,
# « Seul movix.ninja est actif »
_ACTIVE = (
    re.compile(rf"(?:adresse|url|domaine|lien)\s+(?:(?:officiel(?:le)?|active|actuelle)\s+)*(?:de\s+movix\s+)?"
               rf"(?:(?:active|actuelle)\s+)?(?:en\s+ce\s+moment\s+)?(?:est|:)\s+({_DOMAIN})", re.I),
    re.compile(rf"\bseul(?:e|ement)?\s+({_DOMAIN})\s+est\s+acti(?:f|ve)", re.I),
)
_DISOWNED = re.compile(r"prétend|usurp|faux|fake|clone|rabat|bloqu|expir|banni|fraud", re.I)


def _load_site():
    try:
        with open(SITE_FILE, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_site(data):
    try:
        os.makedirs(os.path.dirname(SITE_FILE), exist_ok=True)
        tmp = f"{SITE_FILE}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, SITE_FILE)
    except OSError:
        pass


def _origin(u):
    """https://<domain> of an address (movix lives at its domain's root), else None"""
    if not isinstance(u, str) or not u.strip():
        return None
    u = u.strip()
    if not re.match(r"https?://", u, re.I):
        u = "https://" + u
    p = urlparse(u)
    if p.scheme not in ("http", "https") or not p.hostname or "@" in p.netloc:
        return None
    return f"{p.scheme}://{p.netloc}".lower()


def _host(u):
    return (urlparse(u or "").hostname or "").lower()


def _public(u):
    """An address read on a page never sends the server to its own network: its host, or every address
    its name resolves to, is public (nexus_cli.public_host)"""
    if _ALLOW_PRIVATE:
        return True
    host = _host(u)
    return bool(host) and nexus_cli.public_host(host)


def _probe(url):
    """One try (an address that is gone must not cost three)"""
    try:
        return SESSION.get(url, timeout=15)
    except requests.RequestException:
        return None


def _is_movix(r):
    """movix itself: its page names it (og:site_name « Movix »)"""
    return bool(r is not None and r.status_code < 400 and _SITE_NAME.search(r.text or ""))


def _plain(fragment):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fragment or "")))


def official_address(page):
    """What movix's official page says: (its active address or None, the domains it disowns — clones,
    blocked or expired ones)."""
    page = page or ""
    bad = set()
    items = re.findall(r"<li[^>]*>(.*?)</li>", page, re.S | re.I)
    clones = re.findall(r"""<ul[^>]*class=["'][^"']*clones[^"']*["'][^>]*>(.*?)</ul>""", page, re.S | re.I)
    for li in items:
        if _DISOWNED.search(_plain(li)):
            bad.update(d.lower() for d in re.findall(_DOMAIN, _plain(li), re.I))
    for ul in clones:
        bad.update(d.lower() for d in re.findall(_DOMAIN, _plain(ul), re.I))
    # Its descriptions, its questions and answers (ld+json) and its text (without its scripts)
    said = re.findall(r"""<meta[^>]+content=["']([^"']+)""", page, re.I)
    said += re.findall(r"""<script[^>]+application/ld\+json[^>]*>(.*?)</script>""", page, re.S | re.I)
    said.append(re.sub(r"<(script|style)\b.*?</\1\s*>", " ", page, flags=re.S | re.I))
    votes = {}
    for chunk in said:
        text = _plain(chunk)
        for pattern in _ACTIVE:
            for m in pattern.finditer(text):
                d = m.group(1).lower()
                if d not in bad:
                    votes[d] = votes.get(d, 0) + 1
    best = max(votes, key=votes.get) if votes else None
    return (_origin(best) if best else None), bad


def _read_official(saved):
    """movix's official page (the address its site gives, else movix.online): what it says, or (None, ∅)"""
    for page in dict.fromkeys(filter(None, (_origin(saved.get("official")), _origin(OFFICIAL_URL)))):
        if not _public(page):
            continue
        r = _probe(page + "/")
        if r is not None and r.status_code < 400:
            named, bad = official_address(r.text)
            if named or bad:
                return named, bad
    return None, set()


def _site_script(r):
    """The site's main script (the addresses of its API and of its official page are written there):
    its module scripts, « index-… » first (polyfills come before it), the first one naming an API"""
    srcs = re.findall(r"""<script[^>]+type=["']module["'][^>]*\ssrc=["']([^"']+\.js)""", r.text or "", re.I)
    srcs.sort(key=lambda src: "/index" not in src)
    for src in srcs[:3]:
        try:
            s = SESSION.get(urljoin(r.url, src), timeout=30)
        except requests.RequestException:
            continue
        if s.status_code == 200 and "https://api." in s.text:
            return s.text
    return ""


def api_of(script, site):
    """movix's API, written in its script: api.<the site's domain> (https://api.movix.ninja → …/api), else
    the api.<domain> with the site's name it calls most — never another one (TMDB's is there too)"""
    hosts = [h.lower() for h in re.findall(rf"https://(api\.{_DOMAIN})", script or "", re.I)]
    domain = _host(site)
    if f"api.{domain}" in hosts:
        return f"https://api.{domain}/api"
    name = domain.split(".")[0]
    ours = [h for h in hosts if name and name in h.split(".")[1:-1]]
    return f"https://{max(set(ours), key=ours.count)}/api" if ours else None


def official_of(script):
    """The official page the site links to (« Nos URLs »)"""
    m = re.search(r"""ourUrls[`"'][^{}]{0,120}?(?:href|path)\s*:\s*[`"'](https?://[^`"']+)""", script or "")
    return _origin(m.group(1)) if m else None


_SITE = {}


def site_url(refresh=False):
    """The address of movix that answers now (see above), its API's in _SITE["api"]; remembered for
    next time. None when movix cannot be found. refresh: read the API's address again (Nexus' check)."""
    if "url" in _SITE:
        return _SITE["url"]
    saved = _load_site()
    trusted = list(dict.fromkeys(filter(None, (_origin(saved.get("url")), _origin(DEFAULT_SITE_URL)))))
    used = trusted[0]
    queue = list(trusted)
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    official = None    # (address, disowned), once read
    asked = False      # its address tried
    i = 0
    while i < len(queue) and i < _MAX_TRIES:
        u = queue[i]
        i += 1
        r = _probe(u)
        if _is_movix(r):
            now = _origin(r.url)
            if now not in trusted and official is None:      # taken elsewhere: not to a domain movix disowns
                official = _read_official(saved)
            if now in trusted or _host(now) not in official[1]:
                return _found(saved, now, u, used, r, stamp, refresh, from_official=u not in trusted)
        if i == len(queue) and not asked:
            # Nothing answers (or a domain movix disowns): where movix's official page says it is now
            asked = True
            official = official or _read_official(saved)
            if official[0] and official[0] not in queue and _public(official[0]):
                queue.append(official[0])
    _save_site(dict(saved, ok=False, why="site", checked=stamp, down_since=saved.get("down_since") or stamp,
                    url=saved.get("url") or used))
    _SITE["url"] = None
    return None


def _found(saved, now, tried, used, r, stamp, refresh, from_official):
    data = dict(saved, url=now, checked=stamp, ok=True)
    data.pop("down_since", None)
    data.pop("why", None)
    moved = now != _origin(saved.get("url"))
    if moved or refresh or not saved.get("api"):
        script = _site_script(r)
        data["api"] = api_of(script, now) or saved.get("api") or DEFAULT_API_URL
        data["official"] = official_of(script) or saved.get("official")
    if moved:
        data["previous"] = saved.get("url")
        data["found"] = stamp
        data["lost"] = used if used and tried != used else None     # the old address stopped answering
        data["how"] = ("redirect" if _host(tried) != _host(now) else "official" if from_official
                       else "default" if tried == _origin(DEFAULT_SITE_URL) else "saved")
        if saved.get("url"):
            info(f"Nouvelle adresse de movix : {_host(now)}")
    elif saved.get("ok") is False and saved.get("why") == "api":
        # Its API was refusing: down for Nexus until a call answers again (note_api)
        data.update(ok=False, why="api", down_since=saved.get("down_since") or stamp)
    _save_site(data)
    _SITE.update(url=now, api=data.get("api") or DEFAULT_API_URL)
    return now


# What movix's API answered during this run (note_api)
_API_SEEN = {"ok": 0, "bad": 0}


def note_api():
    """After a run: movix answers but its API refused every call (Cloudflare, gone) → down for Nexus;
    a call answering again → back."""
    saved = _load_site()
    if not saved.get("url") or (saved.get("ok") is False and saved.get("why") != "api"):
        return            # movix itself not found: that is what Nexus tells
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    if _API_SEEN["ok"]:
        if saved.get("ok") is False:
            data = dict(saved, ok=True, checked=stamp)
            data.pop("why", None)
            data.pop("down_since", None)
            _save_site(data)
    elif _API_SEEN["bad"] and saved.get("ok") is not False:
        _save_site(dict(saved, ok=False, why="api", checked=stamp, down_since=stamp))


def use_site(refresh=False):
    """Before a run: movix's address now (followed when it moved) and its API's, for every page and call"""
    global MOVIX_SITE, MOVIX_API
    if site_url(refresh):
        MOVIX_SITE, MOVIX_API = _SITE["url"], _SITE["api"]
    else:
        saved = _load_site()
        MOVIX_SITE = _origin(saved.get("url")) or DEFAULT_SITE_URL
        MOVIX_API = saved.get("api") or DEFAULT_API_URL
    SESSION.headers.update({"Referer": MOVIX_SITE + "/", "Origin": MOVIX_SITE})
    VODIX_HEADERS.update({"Referer": MOVIX_SITE + "/", "Origin": MOVIX_SITE})
    PAGE_API.site = MOVIX_SITE
    return _SITE.get("url")     # None: movix not found (the addresses kept are used all the same)

# Nexus copy: since December 2026 movix's API answers browsers only: Cloudflare refuses scripts
# (a 403 page, for its old address too) but serves movix's own page. The calls are made by a
# movix page in the headless browser the players already use: the same requests as the site's.
class PageApi:
    JS = "u => fetch(u).then(async r => [r.status, await r.text()]).catch(e => [0, String(e)])"

    def __init__(self, site):
        self.site = site
        self.lock = threading.Lock()
        self.ready = threading.Event()
        self.started = False
        self.failed = None      # « browser » (Chromium does not start here) / « site » (movix's page does not open)
        self.loop = self.page = self.browser = self.pw = None

    def _run(self):
        self.loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self.loop)
        self.loop.run_until_complete(self._open())
        self.ready.set()
        if self.page is not None:
            self.loop.run_forever()

    async def _open(self):
        try:
            self.pw = await async_playwright().start()
            self.browser = await self.pw.chromium.launch(headless=True, args=["--disable-blink-features=AutomationControlled"])
            ctx = await self.browser.new_context(locale="fr-FR", user_agent=UA)
            page = await ctx.new_page()
        except Exception as e:
            self.failed = "browser"
            print(f"movix : navigateur pour l'API : {e}")
            return
        try:
            await page.goto(self.site + "/robots.txt", wait_until="commit", timeout=30000)   # light page, the site's origin
            self.page = page
        except Exception as e:
            self.failed = "site"
            print(f"movix : page de {self.site} : {e}")

    def get(self, url, timeout=40):
        """(status, text) of url fetched by the page; (None, "") when the browser cannot run."""
        with self.lock:
            if not self.started:
                self.started = True
                threading.Thread(target=self._run, daemon=True, name="movix-api").start()
                atexit.register(self.close)
        self.ready.wait(90)
        if self.page is None:
            return None, ""
        try:
            status, text = asyncio.run_coroutine_threadsafe(self.page.evaluate(self.JS, url), self.loop).result(timeout)
            return (status or None), text or ""
        except Exception as e:
            print(f"movix api {url[:70]} : {e}")
            return None, ""

    def close(self):
        if self.page is None or self.loop is None:
            return

        async def stop():
            await self.browser.close()
            await self.pw.stop()
        try:
            asyncio.run_coroutine_threadsafe(stop(), self.loop).result(15)
        except Exception:
            pass
        self.page = None
        self.loop.call_soon_threadsafe(self.loop.stop)


PAGE_API = PageApi(MOVIX_SITE)


def movix_get(path, params=None):
    """(status, text) of a movix API call (path under MOVIX_API, or its whole address)."""
    url = path if path.startswith("http") else MOVIX_API + path
    if params:
        url += ("&" if "?" in url else "?") + urlencode(params)
    status, text = PAGE_API.get(url)
    # Refused (Cloudflare), unreachable, broken — not a title movix does not have (404)
    if status == 200:
        _API_SEEN["ok"] += 1
    elif (status in (None, 0, 403) or status >= 500) and PAGE_API.failed != "browser":
        _API_SEEN["bad"] += 1
    return status, text


def get_json(url, params=None):
    if url.startswith(MOVIX_API):         # Nexus copy: through movix's page (see PageApi)
        status, text = movix_get(url, params)
        try:
            return json.loads(text) if status == 200 else None
        except ValueError:
            return None
    for attempt in range(3):
        try:
            r = SESSION.get(url, params=params, timeout=15)
            r.raise_for_status()
            return r.json()
        except Exception as e:
            if attempt == 2:
                warn(f"  get_json echec : {url[:80]} -> {e}")
                return None
            time.sleep(1)

# ── TMDB ──────────────────────────────────────────────────────────────────────

def search_tmdb(query):
    step(f"Recherche TMDB : {query}...")
    data = get_json(f"{TMDB_BASE}/search/multi", params={
        "api_key":  TMDB_KEY,
        "query":    query,
        "language": "fr-FR",
    })
    if not data or not data.get("results"):
        return []

    results = []
    for r in data["results"][:15]:
        media_type = r.get("media_type", "")
        if media_type not in ("tv", "movie"):
            continue
        title = r.get("name") or r.get("title") or "?"
        year  = (r.get("first_air_date") or r.get("release_date") or "")[:4]
        label = "[SERIE]" if media_type == "tv" else "[FILM] "
        results.append({
            "title": title,
            "id":    r["id"],
            "year":  year,
            "type":  media_type,
            "label": label,
            "original": r.get("original_language"),
        })
    return results

def get_seasons(tmdb_id):
    data = get_json(f"{TMDB_BASE}/tv/{tmdb_id}", params={
        "api_key": TMDB_KEY,
        "language": "fr-FR",
    })
    if not data:
        return []
    seasons = []
    for s in data.get("seasons", []):
        if s.get("season_number", 0) == 0:
            continue
        seasons.append({
            "name":  f"Saison {s['season_number']}",
            "num":   s["season_number"],
            "count": s.get("episode_count", 0),
        })
    return sorted(seasons, key=lambda x: x["num"])

def get_episodes(tmdb_id, season_num):
    data = get_json(f"{TMDB_BASE}/tv/{tmdb_id}/season/{season_num}", params={
        "api_key": TMDB_KEY,
        "language": "fr-FR",
    })
    if not data:
        return []
    episodes = []
    for ep in data.get("episodes", []):
        num = ep.get("episode_number", 0)
        name = ep.get("name", f"Episode {num}")
        episodes.append({
            "title": f"E{num:02d} - {name}",
            "num":   num,
            "air_date": ep.get("air_date") or "",   # Nexus copy: to hide episodes not out yet
            "runtime": ep.get("runtime"),
        })
    return sorted(episodes, key=lambda x: x["num"])

# ── Movix API ─────────────────────────────────────────────────────────────────

# Nexus copy: the language asked is the one downloaded. When its players failed, any other
# source was taken (the first purstream one, every /links one, movix's own player): VF for VOSTFR.
def _lang_of(name):
    """VF / VOSTFR when a source's name says it, else None (« link_0_uqload.net », « MULTi » say nothing)."""
    n = (name or "").upper()
    if re.fullmatch(r"LINK_\d+(_.*)?", n):
        return None
    if re.search(r"VOST|SUB|\bVO\b", n):
        return "VOSTFR"
    if re.search(r"\bVF|FRENCH|\bFR\b", n):
        return "VF"
    return None


# Nexus copy: « data » is a list for an episode, one object for a film (December 2026: read as a list, it
# stopped every film there, and purstream was only asked when /links had something)
def _links(data):
    """The players of a /links answer: [{"name", "url"}]."""
    found = data.get("data") if isinstance(data, dict) and data.get("success") else None
    sources = []
    for item in found if isinstance(found, list) else [found]:
        for i, link in enumerate((item.get("links") or []) if isinstance(item, dict) else []):
            if isinstance(link, str) and link.startswith("http"):
                sources.append({"name": f"link_{i}_{link.split('/')[2]}", "url": link})
            elif isinstance(link, dict) and link.get("url"):
                sources.append({"name": link.get("name") or f"link_{i}", "url": link["url"]})
    return sources


def _coflix(data):
    """The players of a /tmdb answer (Coflix): a film's, or the episode's asked."""
    if not isinstance(data, dict):
        return []
    here = data.get("player_links") or (data.get("current_episode") or {}).get("player_links")
    urls = [l.get(k) for l in here if isinstance(l, dict) for k in ("decoded_url", "clone_url")] if isinstance(here, list) else []
    return [{"name": "", "url": u} for u in urls if isinstance(u, str) and u.startswith("http")]


def _purstream(data):
    """purstream's streams in its answer: [(« VF », « VOSTFR », « MULTI » or « ? », address, the picture its name says)]. Read without
    a page, they are the surest; nearly every title has one."""
    found = data.get("sources") if isinstance(data, dict) else None
    return [(_lang_or_multi(x.get("name")), x["url"], named_grade(x.get("name")))
            for x in (found if isinstance(found, list) else []) if isinstance(x, dict) and isinstance(x.get("url"), str) and x["url"]]


def _lang_or_multi(name):
    return _lang_of(name) or ("MULTI" if re.search(r"\bmulti", name or "", re.I) else "?")


MOVIE_LANG_SOURCES = ("fstream", "wiflix", "swiftflow", "cpasmal")    # players listed under vf / vostfr


def title_players(tmdb_id, season=None, episode=None):
    """The players of a film, or of an episode, in every source movix has, asked at the same time: {"VF", "VOSTFR",
    "MULTI": purstream's streams with several sounds (the one asked is chosen), "?": those that do not say their language
    (a French site's dub most of the time: for VF only, after the others), "streams": purstream's ones (_purstream)}."""
    found = {"VF": [], "VOSTFR": [], "MULTI": [], "?": []}

    def add(lang, url):
        if all(url not in urls for urls in found.values()):
            found[lang].append(url)
    film, kind = season is None, "movie" if season is None else "tv"
    part = None if film else {"season": season, "episode": episode}
    asked = [(f"/{name}/movie/{tmdb_id}", None) for name in MOVIE_LANG_SOURCES] if film else []
    asked += [(f"/purstream/{kind}/{tmdb_id}/stream", part), (f"/links/{kind}/{tmdb_id}", part), (f"/tmdb/{kind}/{tmdb_id}", part)]
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=len(asked)) as pool:
        *listed, streams, links, coflix = pool.map(lambda a: _api(*a), asked)
    by_lang = [_lang_links(d) for d in listed] + ([] if film else [_season_langs(tmdb_id, season).get(episode) or {}])
    for lang in ("VF", "VOSTFR", "?"):
        for d in by_lang:
            for url in d.get(lang) or []:
                add(lang, url)
    vostfr_only = bool(found["VOSTFR"]) and not found["VF"] and not found["?"]      # a player that says nothing is no VF then
    streams = _purstream(streams)
    for lang, url in [x[:2] for x in streams] + [(_lang_or_multi(x["name"]), x["url"]) for x in _links(links) + _coflix(coflix)]:
        if lang != "?" or not vostfr_only:
            add(lang, url)
    return {**found, "streams": streams}

# ── Téléchargement ────────────────────────────────────────────────────────────

def run_ffmpeg(m3u8_url, headers, output_file, **_):
    ua  = headers.get("user-agent", UA)
    ref = headers.get("referer", "")
    hdr = f"User-Agent: {ua}\r\n"
    if ref:
        hdr += f"Referer: {ref}\r\n"
    step("Conversion ffmpeg...")
    result = subprocess.run([
        "ffmpeg", "-headers", hdr,
        "-i", m3u8_url, "-c", "copy", "-y", output_file
    ])
    if result.returncode == 0:
        ok(f"Sauvegarde : {output_file}")
    else:
        err("ffmpeg a echoue.")

# Nexus copy: no such address, refused, a certificate that is not its own: nothing will come (a page slow to load may)
UNREACHABLE = re.compile(r"net::ERR_(?!ABORTED|TIMED_OUT|BLOCKED|NETWORK_CHANGED)|NS_ERROR_(?:UNKNOWN_HOST|CONNECTION_REFUSED)")


async def _player_gone(page, status, waited=False):
    """Why a player's page will never give its video (an error page, « File Not Found »), else None. Said at once:
    a film often has nine players of which seven are gone, each cost a minute. A page refused (403, 503) may only be
    looking at the browser and let it in by itself: given up once `waited` for."""
    try:
        text, videos = await page.evaluate(
            "() => [(document.body ? document.body.innerText : '').slice(0, 1500), document.querySelectorAll('video').length]")
    except Exception:           # the page is being replaced
        return None
    if videos:
        return None
    said = nexus_cli.PLAYER_GONE.search(text)
    dead = status in (404, 410) or (status >= 500 and status != 503) or (waited and status >= 400)
    return said.group(0) if said else f"HTTP {status}" if dead else None


# What a player's page says of its video's language in its title: « vf 15117836 », « vostfr 15119052 », a release's name
# (« Sonic.the.Hedgehog.3.2024.MULTi.TRUEFRENCH.1080p… »); « The French Dispatch » says nothing
PAGE_LANG = tuple((lang, re.compile(rf"(?<![a-z0-9])(?:{words})(?![a-z0-9])", re.I)) for lang, words in (
    ("MULTI", "multi"), ("VOSTFR", "vost(?:fr)?|subfrench"), ("VF", "vf[fqi]?|truefrench")))
PAGES = 3                        # players' pages open at the same time
PAGE_S, PAGE_FOUND_S = 63, 20    # how long one that says nothing is waited for; once another one has given the title
SILENT = 3                       # times in a row a host gives nothing: left out for the rest of the run (a season)
_SILENT = {}
# Never a video: what a player's page asks beside it
NO_VIDEO = ("api.movix.", "api.themoviedb.org", "google-analytics", "cloudflare", "analytics", "tracker", "beacon",
            ".png", ".jpg", ".svg", ".css", ".woff", ".ico", "thumbnail", "poster", "image", "font")


def _page_lang(title):
    return next((lang for lang, says in PAGE_LANG if says.search(title or "")), None)


def _heard(host, answered=True):
    """Counts the times in a row a host says nothing."""
    _SILENT[host] = 0 if answered else _SILENT.get(host, 0) + 1


async def _open_player(browser, embed_url, read, stop, patience):
    """Opens a player's page and has `read`(its address, a video it asks for, that request's headers, the page's title) look at each
    of its videos, until it has the title (something), or says to leave (False: another language); None: not the title (an advert
    comes first), the page goes on. Left as soon as `stop`(), and after `patience`() seconds."""
    # A player address from the API: Chromium never opens one of the server's network
    if not _public(embed_url) or not re.match(r"https?://", embed_url or "", re.I):
        err(f"Lecteur refusé : {str(embed_url)[:80]}")
        return
    host, seen, state = _host(embed_url), {}, {"status": 0}
    context = await browser.new_context(user_agent=UA, locale="fr-FR")
    try:
        def on_request(request):
            url = request.url
            if any(x in url for x in (".m3u8", ".mp4", "/manifest", "/playlist")) and not any(x in url for x in NO_VIDEO) and _public(url):
                seen.setdefault(url, dict(request.headers))

        context.on("request", on_request)
        page = await context.new_page()
        await nexus_cli.guard_browser_requests(page)     # its scripts never reach the server's network
        context.on("page", lambda p: None if p is page else asyncio.ensure_future(_shut(p)))

        def on_response(answer):        # the status of the page now shown (one refused may let in and open again)
            try:
                if answer.request.is_navigation_request() and answer.frame == page.main_frame:
                    state["status"] = answer.status
            except Exception:
                pass

        page.on("response", on_response)
        step(f"Lecteur : {host}")
        t0, looked_at = time.monotonic(), set()

        async def wait_video(seconds):
            """What read says of the videos the page asks for within `seconds`, as soon as it does."""
            end = time.monotonic() + seconds
            while time.monotonic() < end and not stop():
                for url in [u for u in seen if u not in looked_at]:
                    looked_at.add(url)
                    got = await read(embed_url, url, seen[url], await page.title())
                    if got is not None:
                        return got
                await page.wait_for_timeout(250)

        gone = None
        try:
            await page.goto(embed_url, wait_until="domcontentloaded", timeout=30000)
        except Exception as e:
            warn(f"Lecteur injoignable : {host} : {str(e).splitlines()[0]}")
            if UNREACHABLE.search(str(e)):
                _heard(host, False)
                return
        got, turn = await wait_video(3), 0
        while got is None and not stop() and time.monotonic() - t0 < patience():
            gone = await _player_gone(page, state["status"], waited=turn > 0)
            if gone:
                break
            if state["status"] < 400:            # a check of the site's is waited for, never clicked
                try:
                    dims = await page.evaluate("() => ({ w: window.innerWidth, h: window.innerHeight })")
                    await page.mouse.click(dims["w"] // 2, dims["h"] // 2)
                except Exception:
                    pass
            got, turn = await wait_video(min(10, max(1, patience() - (time.monotonic() - t0)))), turn + 1
        if got is None and not gone and not stop():
            src = await page.evaluate("() => [...document.querySelectorAll('video')].map(v => v.src).find(s => s && s.startsWith('http')) || null")
            if src and src not in looked_at and _public(src):
                got = await read(embed_url, src, {}, await page.title())
        if gone:
            warn(f"Lecteur mort ({gone}) : {host}")
        elif got is not None or not stop():
            _heard(host, got is not None)
            if got is None:
                warn(f"Rien à lire : {host}")
    finally:
        await context.close()


async def open_players(urls, read, stop, patience=lambda: PAGE_S):
    """Players' pages opened in this order, PAGES at a time, until `stop`() (_open_player). Those that were not."""
    left = [u for u in urls if _SILENT.get(_host(u), 0) < SILENT]
    for _ in range(3):                # (a browser that dies: the pages left are opened in another one)
        if not left or stop():
            break
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(headless=True, args=["--disable-blink-features=AutomationControlled"])

            async def pages():
                while left and not stop() and browser.is_connected():
                    url = left.pop(0)
                    try:
                        await _open_player(browser, url, read, stop, patience)
                    except Exception as e:
                        print(f"lecteur {url[:60]}: {e}")
            try:
                await asyncio.gather(*(pages() for _ in range(min(PAGES, len(left)))))
            finally:
                await browser.close()
    return left


# ── Main ──────────────────────────────────────────────────────────────────────

async def main():
    print()
    print(c("  +==================================================+", CY))
    print(c("  |  movix -- Films & Series Downloader                |", B, CY))
    print(c("  |  Films  → /media/films                           |", DIM))
    print(c("  |  Series → /media/series                          |", DIM))
    print(c("  +==================================================+", CY))
    print()
    if use_site():          # Nexus copy: movix's address now (it moves)
        info(f"movix : {_host(MOVIX_SITE)}")
    else:
        warn(f"movix ne répond pas ({_host(MOVIX_SITE)}) et sa nouvelle adresse n'a pas été trouvée")

    while True:
        print()
        query = prompt(c("  Rechercher (film ou serie, 0=quitter) : ", B))
        if query == RETOUR:
            break

        results = search_tmdb(query)
        if not results:
            warn("Aucun resultat TMDB.")
            continue

        print()
        media = choose_one(
            results,
            lambda s: f"{s['label']} {s['title']} ({s['year']})  [ID: {s['id']}]",
            "Choisir"
        )
        if media == RETOUR:
            continue

        print()
        print(c("  Langue :", B))
        print(f"  {c('1', B, CY)}. VF")
        print(f"  {c('2', B, CY)}. VOSTFR")
        print(f"  {c('3', B, CY)}. VOSTA (sous-titres anglais)")
        lc = prompt("  Choix (1/2/3) : ")
        lang = {"2": "VOSTFR", "3": "VOSTA"}.get(lc, "VF")

        if media["type"] == "movie":
            film_folder = os.path.join(FILMS_DIR, lang)
            os.makedirs(film_folder, exist_ok=True)
            filename = f"{slugify(media['title'])}_{media['year']}.mp4"
            output   = os.path.join(film_folder, filename)

            sep()
            dl(f"Film    : {media['title']} ({media['year']})")
            dl(f"Langue  : {c(lang, MG)}")
            dl(f"Dossier : {film_folder}")
            sep()

            if os.path.exists(output):
                warn(f"Deja telecharge : {filename}")
            else:
                why = await download_title(output, output, lang, (media["id"], None, None), media["original"], media["title"], both=True)
                if why:
                    err(why)

        else:
            step(f"Chargement des saisons de '{media['title']}'...")
            seasons = get_seasons(media["id"])
            if not seasons:
                warn("Aucune saison trouvee.")
                continue

            print()
            season = choose_one(
                seasons,
                lambda s: f"{s['name']} ({s['count']} episodes)",
                "Choisir la saison"
            )
            if season == RETOUR:
                continue

            print()
            step("Chargement des episodes...")
            episodes = get_episodes(media["id"], season["num"])
            if not episodes:
                warn("Aucun episode trouve.")
                continue

            print()
            chosen = choose_many(episodes, lambda e: e["title"])
            if not chosen:
                continue

            serie_folder = os.path.join(
                SERIES_DIR,
                slugify(media["title"]),
                lang,
                slugify(season["name"])
            )
            os.makedirs(serie_folder, exist_ok=True)

            for ep in chosen:
                print()
                sep()
                dl(f"Serie   : {media['title']}")
                dl(f"Saison  : {season['name']}")
                dl(f"Episode : {ep['title']}")
                dl(f"Langue  : {c(lang, MG)}")
                sep()

                filename = f"{slugify(ep['title'])}.mp4"
                output   = os.path.join(serie_folder, filename)

                if os.path.exists(output):
                    warn(f"Deja telecharge : {filename}")
                    continue

                why = await download_title(output, output, lang, (media["id"], season["num"], ep["num"]), media["original"], ep["title"])
                if why:
                    err(why)

            print()
            ok(f"Fichiers dans : {serie_folder}")

        again = prompt(c("\n  Telecharger autre chose ? (o / 0=quitter) : ", B)).lower()
        if again not in ("o", "oui", "y", "yes"):
            break

    print()
    ok("Au revoir !")


# ── Mode Nexus (--json) ───────────────────────────────────────────────────────
# Everything below is only used with --json; the menus above are unchanged.

TMDB_IMG = "https://image.tmdb.org/t/p/w342"


def _tmdb(path, **params):
    if not TMDB_KEY:
        nexus_cli.fail("Clé TMDB absente (TMDB_API_KEY)")
    return get_json(f"{TMDB_BASE}{path}", params={"api_key": TMDB_KEY, "language": "fr-FR", **params})


def _year(r):
    y = (r.get("first_air_date") or r.get("release_date") or "")[:4]
    return int(y) if y.isdigit() else None


def _short(text, n=280):
    text = (text or "").strip()
    return text if len(text) <= n else text[: n - 1].rsplit(" ", 1)[0] + "…"


def json_search(query, limit):
    data = _tmdb("/search/multi", query=query)
    results = [r for r in (data or {}).get("results", []) if r.get("media_type") in ("tv", "movie")][: (limit or 12)]

    def one(r):
        kind = "serie" if r["media_type"] == "tv" else "film"
        res = {
            "id": f"movix:{r['media_type']}:{r['id']}", "source": "movix", "kind": kind,
            "title": r.get("name") or r.get("title") or "?", "original_title": r.get("original_name") or r.get("original_title"),
            "year": _year(r), "poster_url": TMDB_IMG + r["poster_path"] if r.get("poster_path") else None,
            "description": _short(r.get("overview")), "langs": ["VF", "VOSTFR"],
        }
        if kind == "serie":
            res["seasons"] = [{"id": s["num"], "label": s["name"], "episodes_count": s["count"]} for s in get_seasons(r["id"])]
        return res

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=6) as pool:
        for res in pool.map(one, results):
            nexus_cli.emit("result", **res)


def _parse_id(id_):
    m = re.fullmatch(r"movix:(tv|movie):(\d{1,10})", id_ or "")
    if not m:
        nexus_cli.fail(f"Identifiant invalide : {id_}")
    return m.group(1), int(m.group(2))


def _media(kind, tmdb_id):
    d = _tmdb(f"/{kind}/{tmdb_id}")
    if not d:
        nexus_cli.fail("Titre introuvable sur TMDB")
    return {"title": d.get("name") or d.get("title") or "?", "year": _year(d),
            "poster_url": TMDB_IMG + d["poster_path"] if d.get("poster_path") else None,
            "description": _short(d.get("overview")), "original_language": d.get("original_language"), "runtime": d.get("runtime")}


def _movie_file(title, year, lang):
    # Same name as the menu: /media/films/VF/Titre_2020.mp4
    return os.path.join(FILMS_DIR, lang, f"{slugify(title)}_{year or ''}.mp4")


def _series_dir(title, tmdb_id, folder=None):
    """This series' folder: the library show's (--folder: Nexus found it), else the one already there
    if another download made it (OxTorrent, an earlier French title…), so new episodes never start a
    second copy of the series."""
    return str(nexus_cli.series_folder(SERIES_DIR, title, slugify(title), tmdb_id, folder=folder))


def _episode_file(series_dir, lang, season_num, ep):
    return os.path.join(series_dir, lang, slugify(f"Saison {season_num}"), f"{slugify(ep['title'])}.mp4")


def _film_files(m, tmdb_id):
    return film_files(FILMS_DIR, tmdb_id, [_movie_file(m["title"], m["year"], l) for l in LANGS])


def vodix_labels(tmdb_id, season=None, episode=None):
    """What Vodix, movix's own source, says it has of a title: {« MULTI », « VF », « VOSTFR » or « VO »: its pictures (GRADES)}."""
    d = _api(f"/vodix/movie/{tmdb_id}" if season is None else f"/vodix/tv/{tmdb_id}/{season}/{episode}")
    sources, out = d.get("sources") if isinstance(d, dict) else None, {}
    for x in sources if isinstance(sources, list) else []:
        if isinstance(x, dict):
            out.setdefault(str(x.get("language") or "").upper(), []).append(named_grade(str(x.get("quality") or "")))
    return out


def finer(streams, labels):
    """{language: « 4K » or « 1440p »} of a title movix says it has in more than 1080p (purstream's names, Vodix's sources): Nexus
    then lets choose, such a film weighs up to ten times more."""
    said = [(lang, g) for lang, _, g in streams] + [(l, g) for l, grades in labels.items() for g in grades]
    out = {}
    for langs, has in ((("VF",), _has_french), (("VOSTFR", "VOSTA"), _has_vo)):
        there = {g for l, g in said if has((l,))}
        most = next((g for g in ("4K", "1440p") if g in there), None)
        out.update({l: most for l in langs if most})
    return out


def finer_episode(tmdb_id, season, episode):
    return finer(_purstream(_api(f"/purstream/tv/{tmdb_id}/stream", {"season": season, "episode": episode})), vodix_labels(tmdb_id, season, episode))


def _has_french(labels):
    return any(re.search(r"MULTI|\bVF|FRENCH", l) for l in labels)


def _has_vo(labels):
    return any(re.search(r"MULTI|\bVO", l) for l in labels)


def film_langs(tmdb_id, original=None):
    """({language: whether movix has something for it} of a film, None when no source answers anything; finer()). A VO needs its
    subtitles: written on a VOSTFR player's picture, Vodix's own, else a file of the site movix takes them from."""
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=3) as pool:
        players, labels, subs = pool.submit(title_players, tmdb_id), pool.submit(vodix_labels, tmdb_id), pool.submit(subtitle_langs, tmdb_id)
        players, labels, subs = players.result(), labels.result(), subs.result()
    vostfr = bool(players["VOSTFR"]) or _has_vo(labels)
    if not vostfr and original != "fr" and "fr" not in subs:
        subs = subs | more_subtitles([(tmdb_id, None, None)]).get((tmdb_id, None, None), set())
    if not (any(players.values()) or labels or subs):
        return None, {}
    vostfr = vostfr or (original != "fr" and "fr" in subs)
    return {"VF": bool(players["VF"] or players["MULTI"] or players["?"]) or _has_french(labels), "VOSTFR": vostfr,
            "VOSTA": not vostfr and original != "fr" and "en" in subs}, finer(players.get("streams") or [], labels)


# Episodes whose subtitles are asked for one page of a series (one call each, 8 at a time): the last seasons first
MAX_SUBS_ASKED = 64
# …and those without a French one there, asked to Vidlink's player: it takes ten calls in ten seconds
MAX_MORE_SUBS = 9


def _more_french(tmdb_id, subs):
    """`subs` {(season, episode): {"fr", "en"}} with Vidlink's: a few episodes of each season asked, the first ones; the
    others of the season are taken for the same (when it was wrong, the download says why)."""
    lacking = sorted(x for x, langs in subs.items() if "fr" not in langs)
    seasons = [[x for x in lacking if x[0] == s] for s in dict(lacking)]
    asked = [x for row in itertools.zip_longest(*seasons) for x in row if x][:MAX_MORE_SUBS]
    more = {ref[1:]: langs for ref, langs in more_subtitles([(tmdb_id, *x) for x in asked]).items()}
    like = {s: set().union(*(langs for x, langs in more.items() if x[0] == s)) for s in dict(lacking)}
    return {x: langs if "fr" in langs else langs | (more.get(x, set()) if x in asked else like[x[0]]) for x, langs in subs.items()}


def json_details(id_):
    kind, tmdb_id = _parse_id(id_)
    m = _media(kind, tmdb_id)
    original, _ = m.pop("original_language", None), m.pop("runtime", None)
    if kind == "movie":
        real, more = film_langs(tmdb_id, original)
        # One file for every language: what the film's files there hold
        have = [film_versions(p) for p in _film_files(m, tmdb_id)]
        langs = [{"lang": l, "downloaded": any(v[l] for v in have), "available": real[l] if real else l != "VOSTA", "more": more.get(l)} for l in LANGS]
        # The VOSTA only when it is what there is (no VOSTFR), or there already
        nexus_cli.emit("details", id=id_, kind="film", **m,
                       langs=[l for l in langs if l["lang"] != "VOSTA" or l["available"] or l["downloaded"]])
        return
    seasons = get_seasons(tmdb_id)
    series_dir = _series_dir(m["title"], tmdb_id)   # also merges a second folder of this series
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=8) as pool:
        eps = list(pool.map(lambda s: get_episodes(tmdb_id, s["num"]), seasons))
        hosted = list(pool.map(lambda s: _season_langs(tmdb_id, s["num"]), seasons))
        # A season these say nothing of: what the others (/links, purstream, Coflix, Vodix) have of its first episode
        first = [(s["num"], next((e["num"] for e in ep_list if _aired(e)), None)) for s, ep_list, have in zip(seasons, eps, hosted) if not have]
        first = [x for x in first if x[1]]
        samples = {x[0]: found for x, found in zip(first, pool.map(lambda x: (title_players(tmdb_id, *x), vodix_labels(tmdb_id, *x)), first))}
        # Out, without a VOSTFR player: the subtitles there are for its VO
        alone = [(s["num"], e["num"]) for s, ep_list, have in zip(seasons, eps, hosted) for e in ep_list
                 if original != "fr" and _aired(e) and not (have.get(e["num"]) or {}).get("VOSTFR")]
        asked = sorted(alone, reverse=True)[:MAX_SUBS_ASKED]
        subs = _more_french(tmdb_id, dict(zip(asked, pool.map(lambda x: subtitle_langs(tmdb_id, *x), asked))))
        # More than 1080p? The first episodes of the first and the last season say it; those of the others when one has some
        firsts = [(s["num"], e["num"]) for s, ep_list in zip(seasons, eps) for e in [next(filter(_aired, ep_list), None)] if e and s["num"]]
        ends = firsts[:1] + firsts[1:][-1:]
        more = dict(zip(ends, pool.map(lambda x: finer_episode(tmdb_id, *x), ends)))
        if any(more.values()):
            more |= dict(zip(firsts[1:-1], pool.map(lambda x: finer_episode(tmdb_id, *x), firsts[1:-1])))
        more = {x[0]: langs for x, langs in more.items()}

    def episode(s, e, have):
        found, labels = (have.get(e["num"]), ()) if have or not _aired(e) else samples.get(s["num"], (None, ()))
        langs = _ep_langs(found, subs.get((s["num"], e["num"])), labels)
        return {"n": e["num"], "label": e["title"], "air_date": e.get("air_date") or None,
                # out = something found in some language, else TMDB says it was broadcast
                "available": bool(langs) or _aired(e), "langs": langs,
                "downloaded": [l for l in LANGS if os.path.exists(_episode_file(series_dir, l, s["num"], e))]}

    out = []
    for s, ep_list, have in zip(seasons, eps, hosted):
        episodes = [episode(s, e, have) for e in ep_list]
        # The VOSTA stands for the episodes without a VOSTFR; when every one has it, it is one choice too many
        if all("VOSTFR" in e["langs"] for e in episodes if "VOSTA" in (e["langs"] or [])):
            for e in episodes:
                e["langs"] = e["langs"] and [l for l in e["langs"] if l != "VOSTA"]
        known = [e["langs"] for e in episodes if e["langs"]]
        # Languages of the season: those of its episodes when a source knows them
        langs = [l for l in LANGS if any(l in k for k in known)] if known else ["VF", "VOSTFR"]
        out.append({"id": s["num"], "label": s["name"], "langs": langs, "more": more.get(s["num"]) or {}, "episodes": episodes})
    nexus_cli.emit("details", id=id_, kind="serie", **m, langs=[l for l in LANGS if any(l in s["langs"] for s in out)] or ["VF", "VOSTFR"],
                   seasons=out)


# Nexus copy: sources that say which language each player is in (what movix's own
# player uses). links / purstream do not know the language nor the recent episodes.
LANG_KEYS = {"vf": "VF", "vff": "VF", "vfq": "VF", "truefrench": "VF", "french": "VF", "vostfr": "VOSTFR", "default": "?"}


def _lang_links(obj):
    """{"VF": [urls], "VOSTFR": [urls], "?": [urls]} from any answer that lists players under vf / vostfr keys;
    "?": fstream's « Default », the players it knows no language for."""
    out = {"VF": [], "VOSTFR": [], "?": []}

    def urls(v):
        if isinstance(v, str):
            return [v] if v.startswith("http") else []
        if isinstance(v, dict):
            u = v.get("url") or v.get("link") or v.get("src") or ""
            return [u] if isinstance(u, str) and u.startswith("http") else []
        if isinstance(v, list):
            return [u for x in v for u in urls(x)]
        return []

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                lang = LANG_KEYS.get(str(k).lower())
                if lang:
                    for u in urls(v):
                        if u not in out[lang]:
                            out[lang].append(u)
                else:
                    walk(v)
        elif isinstance(o, list):
            for x in o:
                walk(x)
    walk(obj)
    return out


def _api(path, params=None):
    """JSON of a movix API call, or None (404, error, success:false) — no retries, no warning."""
    status, text = movix_get(path, params)
    if status != 200:
        return None
    try:
        d = json.loads(text)
    except ValueError:
        return None
    return None if isinstance(d, dict) and d.get("success") is False else d


_SEASON_CACHE = {}


def _season_langs(tmdb_id, season):
    """{episode: {"VF": [...], "VOSTFR": [...], "?": [...]}} from fstream then wiflix (one call each per season)."""
    key = (tmdb_id, season)
    if key in _SEASON_CACHE:
        return _SEASON_CACHE[key]
    found = {}
    for path in (f"/fstream/tv/{tmdb_id}/season/{season}", f"/wiflix/tv/{tmdb_id}/{season}"):
        d = _api(path)
        eps = d.get("episodes") if isinstance(d, dict) else None
        if isinstance(eps, list):
            eps = {str(e.get("number") or e.get("episode") or i + 1): e for i, e in enumerate(eps) if isinstance(e, dict)}
        if not isinstance(eps, dict):
            continue
        for num, ep in eps.items():
            try:
                n = int(float(num))
            except (TypeError, ValueError):
                continue
            links = _lang_links(ep)
            slot = found.setdefault(n, {"VF": [], "VOSTFR": [], "?": []})
            for lang in slot:
                slot[lang] += [u for u in links[lang] if u not in slot[lang]]
    _SEASON_CACHE[key] = found
    return found


def _ep_langs(info, subs=(), labels=()):
    """Languages that really exist for an episode, or None when no source knows it: those of its players (and of
    Vodix's sources, `labels`), and the VO's with the subtitles there are (`subs`: {"fr", "en"})."""
    info, subs = info or {}, subs or ()
    # What several sounds or none said count for VF in a sample of the season (title_players), not in a list by language
    untold = "MULTI" in info and (info["MULTI"] or info["?"])
    vostfr = bool(info.get("VOSTFR")) or _has_vo(labels)
    has = {"VF": info.get("VF") or untold or _has_french(labels), "VOSTFR": vostfr or "fr" in subs, "VOSTA": "en" in subs and not vostfr}
    return [l for l in LANGS if has[l]] or None


def _aired(ep):
    """TMDB lists announced episodes (« Épisode 3 », date to come): movix has nothing for them yet."""
    date = ep.get("air_date") or ""
    if date:
        return date <= time.strftime("%Y-%m-%d")
    return not re.fullmatch(r"E\d+ - [ÉE]pisode \d+", ep.get("title", ""))


# Nexus copy: movix's site lays subtitles from subs.wing.st over its VO players. A VO download keeps
# them in a file next to the video, « Titre.fr.default.srt », or « Titre.en.default.srt » for a VOSTA
# (Jellyfin's names: shown by themselves in Nexus' player and in Jellyfin).
SUBS_API = "https://subs.wing.st/subtitles"
SUBS_HOST = "https://subs.wing.st/"
SRT_TIMES = re.compile(r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})")


def _srt_text(raw):
    """Text of a .srt file: UTF-8, else Windows-1252 (most French ones)."""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")
    return text.lstrip("﻿")


def _srt_end(text):
    """Second at which the last line of a .srt ends; None for what is not one (an error page, a few lines)."""
    ends = [int(h) * 3600 + int(m) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000
            for *_, h, m, s, ms in SRT_TIMES.findall(text)]
    return max(ends) if len(ends) >= 10 else None


def _site_subtitles(tmdb_id, season=None, episode=None, fetch=None):
    """[{"language", "url", "type"…}]: every subtitle file subs.wing.st has for a film or an episode."""
    fetch = fetch or (lambda url, **kw: requests.get(url, headers={"User-Agent": UA}, timeout=30, **kw))
    params = ({"type": "movie", "tmdb": tmdb_id} if season is None
              else {"type": "tv", "tmdb": tmdb_id, "season": season, "episode": episode})
    try:
        listing = fetch(SUBS_API, params=params).json()
    except Exception as e:
        print(f"sous-titres: {e}")
        return []
    entries = listing.get("subtitles") if isinstance(listing, dict) else None
    return [x for x in entries if isinstance(x, dict) and isinstance(x.get("url"), str) and x["url"].startswith(SUBS_HOST)
            and str(x.get("type") or "srt").lower() == "srt"] if isinstance(entries, list) else []


def subtitle_langs(tmdb_id, season=None, episode=None, fetch=None):
    """{"fr", "en"}: the languages a film or an episode has subtitles in there."""
    return {x.get("language") for x in _site_subtitles(tmdb_id, season, episode, fetch)} & set(SUBS_NAME)


def site_subtitles(code, tmdb_id, season=None, episode=None, duration=None, fetch=None):
    """Subtitles (.srt text) in a language (« fr », « en ») of a film or an episode from subs.wing.st, or None. Among
    its files, the one made for the same cut: its last line ends before the video does, the closest."""
    fetch = fetch or (lambda url, **kw: requests.get(url, headers={"User-Agent": UA}, timeout=30, **kw))
    found = []
    # (« Leo » in English: thirteen files, the first ten are the other film's)
    for x in [x for x in _site_subtitles(tmdb_id, season, episode, fetch) if x.get("language") == code][:25]:
        try:
            r = fetch(x["url"])
            text = _srt_text(r.content) if r.status_code == 200 and len(r.content) < 4_000_000 else ""
        except Exception as e:
            print(f"sous-titres {x['url'][:60]}: {e}")
            continue
        end = _srt_end(text)
        if end and _same_title(end, duration):
            found.append((end, text))
        if len(found) >= 6:
            break
    return _same_cut(found, duration)


def _same_title(end, duration):
    """Whether subtitles that end there can be a video's (its length, None unknown): not those of its first disc, nor of another
    film of that name (« Leo »: they end at 0.62 of it; the earliest true ones seen, at 0.72, are WandaVision's)."""
    return not duration or duration * 0.66 <= end <= duration * 1.1


def _same_cut(found, duration):
    """Among subtitles [(second their last line ends at, text)], those made for the same cut of a video: they end before
    it does, the closest. None without any."""
    found = [f for f in found if _same_title(f[0], duration)]
    if not found or not duration:
        return found[0][1] if found else None
    fits = [f for f in found if f[0] <= duration + 30] or found
    return min(fits, key=lambda f: abs(duration - f[0]))[1]


def subtitles_file(video, code="fr"):
    """The subtitles' file next to a video: shown by itself (« .default »)."""
    return os.path.splitext(video)[0] + f".{code}.default.srt"


# ── VOSTFR from the VO (Vodix) ────────────────────────────────────────────────
# Nexus copy, December 2026: many films have no VOSTFR player any more; movix's site plays them in
# VO (« Lecteurs VO/VOSTFR ») with French subtitles over the picture. Its own source, Vodix
# (« MULTi »), has the French and the original audio side by side and subtitles as text: movix's page
# asks Vodix for the stream (a small calculation the page does by itself), Nexus keeps the video with
# the sound asked, and the subtitles go in a file next to it.

VODIX_API = re.compile(r"/api/vodix/(?:movie|tv)\b")
VODIX_SOURCE = re.compile(r"/e/([A-Za-z0-9_-]+)/source(?:$|\?)")
VODIX_HEADERS = {"User-Agent": UA, "Referer": MOVIX_SITE + "/", "Origin": MOVIX_SITE}
FRENCH_AUDIO = {"fr", "fre", "fra"}
ISO_639_2 = {"en": ("eng",), "ja": ("jpn",), "ko": ("kor",), "es": ("spa",), "it": ("ita",), "de": ("ger", "deu"),
             "zh": ("chi", "zho", "cmn"), "cn": ("chi", "zho", "yue"), "pt": ("por",), "ru": ("rus",), "nl": ("dut", "nld"),
             "sv": ("swe",), "da": ("dan",), "no": ("nor",), "fi": ("fin",), "is": ("ice", "isl"), "pl": ("pol",), "tr": ("tur",),
             "th": ("tha",), "vi": ("vie",), "ar": ("ara",), "he": ("heb",), "fa": ("per", "fas"), "id": ("ind",), "tl": ("tgl", "fil"),
             "cs": ("cze", "ces"), "sk": ("slo", "slk"), "el": ("gre", "ell"), "hu": ("hun",), "ro": ("rum", "ron"), "bg": ("bul",),
             "sr": ("srp",), "hr": ("hrv",), "uk": ("ukr",), "ca": ("cat",), "hi": ("hin",), "te": ("tel",), "ta": ("tam",),
             "ml": ("mal",), "kn": ("kan",), "bn": ("ben",), "mr": ("mar",), "pa": ("pan",), "gu": ("guj",), "ur": ("urd",),
             "or": ("ori", "ory"), "as": ("asm",)}
# An Indian film is dubbed in the country's other languages for its first day, and a stream often has its Hindi sound
# only (Vodix: Kalki, Baahubali, both Telugu): that is its VO here, when its own language is not there
INDIAN = ("hi", "te", "ta", "ml", "kn", "bn", "mr", "pa", "gu", "ur", "or", "as")


def _stream_ok(url):
    """An address given by a page never sends the server to its own network: https, on a host whose
    every address is public (the name is resolved; each redirect is checked again: _vodix_fetch)."""
    if _ALLOW_PRIVATE:
        return True
    return nexus_cli.public_url(url, ("https",))


def _audio_code(a):
    return (a.get("LANGUAGE") or "").strip().lower().split("-")[0]


def _french(a):
    return _audio_code(a) in FRENCH_AUDIO or re.match(r"\s*(vf|vff|vfq|vfi|truefrench|fran[cç])", (a.get("NAME") or "").lower())


def _fr_audio(tracks):
    """The French audio among a stream's audio tracks, France's dub before Québec's, or None."""
    fr = [a for a in tracks if _french(a)]
    return next((a for a in fr if not re.search(r"\bvfq\b|qu[ée]b", a.get("NAME") or "", re.I)), fr[0] if fr else None)


def _vo_audio(tracks, original=None):
    """The original audio among a stream's audio tracks (#EXT-X-MEDIA attributes), or None. Never a
    French one; when the film's language is known, only that one (an English dub of an anime is no VO),
    or another of India's for an Indian film."""
    def named_vo(a):
        return re.match(r"\s*(vo|original)\b", (a.get("NAME") or "").lower())

    def spoken(code):
        want = {code, *ISO_639_2.get(code, ())}
        return next((a for a in others if _audio_code(a) in want), None)
    others = [a for a in tracks if not _french(a)]
    if original:
        original = original.lower()
        return (spoken(original) or next((a for a in others if _audio_code(a) in ("", "und") and named_vo(a)), None)
                or next(filter(None, map(spoken, INDIAN if original in INDIAN else ())), None))
    return next((a for a in others if named_vo(a)), None) or (others[0] if len(others) == 1 else None)


def _lang3(a):
    """ISO 639-2 code of an audio track, for the file (« eng »), « und » when unknown."""
    code = _audio_code(a)
    if len(code) == 3 and code.isalpha():
        return code
    return ISO_639_2.get(code, ("und",))[0]


# ── The best picture ─────────────────────────────────────────────────────────
# Nexus copy, January 2027: a title has a dozen sources, from 360p to 4K, and the first one that answered was taken: « The Big
# Bang Theory » in 360p (uqload) where a 1080p was. Now each one's picture is read, and the best is taken: 1080p, or the finest
# there is when it was asked for (--quality max, « Qualité » in Nexus: a 4K film weighs from 7 to 35 GB).

GRADES = (("4K", 1800), ("1440p", 1300), ("1080p", 1000), ("720p", 675), ("480p", 440), ("360p", 0))      # the lines each one shows
WANTED = ("1080p", "1440p", "720p", "4K", "480p", None, "360p")                 # (None: not known)
WANTED_TOP = ("4K", "1440p", "1080p", "720p", "480p", None, "360p")
POOR = (None, "360p")
LEAST_WEIGHT = 0.7               # bits for a pixel each second (H.264) under which a picture shows less than its size says
WORTH = {None: 1, "h264": 1, "mpeg4": 0.6, "mpeg2video": 0.5}       # what a bit shows in the others: 1.7 (HEVC, AV1, VP9)


def named_grade(name):
    """The picture a source's name says: « 2160p », « pulse | 1440p | MULTI »; None when it says nothing."""
    m = re.search(r"(?<!\d)(2160|1440|1080|720|480|360)p|\b(?:4k|uhd)\b", name or "", re.I)
    return m and ("4K" if m.group(1) in (None, "2160") else f"{m.group(1)}p")


def shown(t):
    """The lines a picture shows: a wide one's by its width (1920 × 804: 1080), fewer when it weighs too little for its size. 0: not known."""
    width, height = t.get("width") or 0, t.get("height") or 0
    weight = (t.get("bandwidth") or 0) * WORTH.get(t.get("codec"), 1.7)
    share = (weight / (LEAST_WEIGHT * width * height)) ** 0.5 if weight and width and height else 1
    return int(max(height, width * 9 // 16) * min(1, share))


def grade(t):
    """« 1080p », « 720p »… of a stream's or a file's picture, None when it is not known."""
    lines = shown(t)
    return next(name for name, least in GRADES if lines >= least) if lines else None


def finer_picture(new, old):
    """Whether a picture is of a higher grade than another one: not known, it is not, and any is than one that is not."""
    names = [name for name, _ in GRADES]
    return bool(grade(new)) and (not grade(old) or names.index(grade(new)) < names.index(grade(old)))


VIDEO_CODECS = {"hvc1": "hevc", "hev1": "hevc", "avc1": "h264", "avc3": "h264", "av01": "av1", "vp09": "vp9"}
# What is known of a video without a playlist: its sound is in it
NO_TRACKS = {"width": None, "height": None, "codec": None, "bandwidth": 0, "fr": None, "vo": None, "alone": (None, "und"), "default": (None, "und")}


def master_tracks(text, base, original=None, wanted=WANTED):
    """A master playlist's best video (the first of `wanted` it has) and, among its audio tracks, the French and the original one:
    {"video", "width", "height", "codec", "bandwidth" (its average one when it says it, the sizes come from it),
    "fr": (url, "fre") | None, "vo": (url, lang3) | None, "alone": (url, lang3) of the only sound there is, "default": of
    the one played by itself}; the url is None for a sound that is in the video itself. A playlist of segments is one video with its sound."""
    lines = [l.strip() for l in text.splitlines()]
    audio, videos = {}, []
    if any(l.startswith("#EXTINF:") for l in lines):
        return {**NO_TRACKS, "video": base}

    def number(x):
        return int(x) if (x or "").isdigit() else 0
    for i, line in enumerate(lines):
        if line.startswith("#EXT-X-MEDIA:"):
            a = nexus_cli._hls_attrs(line)
            if a.get("TYPE") == "AUDIO":
                audio.setdefault(a.get("GROUP-ID"), []).append(a)
        elif line.startswith("#EXT-X-STREAM-INF:"):
            a = nexus_cli._hls_attrs(line)
            uri = next((l for l in lines[i + 1:] if l and not l.startswith("#")), None)
            size = re.fullmatch(r"(\d+)x(\d+)", a.get("RESOLUTION") or "")
            codec = next((VIDEO_CODECS[c.strip()[:4]] for c in (a.get("CODECS") or "").split(",") if c.strip()[:4] in VIDEO_CODECS), None)
            if uri:
                videos.append({"video": uri, "width": size and int(size.group(1)), "height": size and int(size.group(2)), "codec": codec,
                               "bandwidth": number(a.get("AVERAGE-BANDWIDTH")) or number(a.get("BANDWIDTH")), "sounds": a.get("AUDIO")})
    if not videos:
        return None
    # (a sound alone among videos says no size)
    best = min([v for v in videos if v["width"]] or videos,
               key=lambda v: (wanted.index(grade(v)), v["codec"] not in (None, "h264"), -shown(v), -v["bandwidth"]))
    # Only addresses on the playlist's own host, or checked ones: a playlist chooses what ffmpeg reads
    home = urlparse(base)

    def allowed(uri):
        u = urlparse(urljoin(base, uri or ""))
        return bool(uri) and u.scheme in ("https", home.scheme) and (u.netloc == home.netloc or _stream_ok(u.geturl()))
    if not allowed(best["video"]):
        return None
    group = [a for a in audio.get(best.pop("sounds"), []) if not a.get("URI") or allowed(a["URI"])]
    vo, fr = _vo_audio(group, original), _fr_audio(group)

    def track(a, lang=None):
        return a and (a.get("URI") and urljoin(base, a["URI"]), lang or _lang3(a))
    return {**best, "video": urljoin(base, best["video"]), "fr": track(fr, "fre"), "vo": track(vo),
            "alone": track(group[0]) if len(group) == 1 else None if group else (None, "und"),
            "default": track(next((a for a in group if a.get("DEFAULT") == "YES"), group[0])) if group else (None, "und")}


VTT_TIME = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})")


def vtt_to_srt(text):
    """WebVTT → SubRip (what Jellyfin, Nexus and every player read), None for fewer than 10 lines."""
    def stamp(m):
        h, mi, s, ms = m.groups()
        return f"{int(h or 0):02d}:{int(mi):02d}:{int(s):02d},{ms}"
    cues = []
    for block in re.split(r"\r?\n[ \t]*\r?\n", text.replace("\ufeff", "")):
        lines = block.strip("\r\n").splitlines()
        i = next((k for k, l in enumerate(lines) if "-->" in l), None)
        if i is None:                     # WEBVTT header, NOTE, STYLE, REGION
            continue
        start, _, end = lines[i].partition("-->")
        a, b = VTT_TIME.match(start.strip()), VTT_TIME.match(end.strip())
        # Only <i> <b> <u> (SubRip's), never voices / classes / karaoke times
        body = [html.unescape(re.sub(r"<(?!/?[ibu]>)[^>]*>", "", l)).strip() for l in lines[i + 1:]]
        body = [l for l in body if l]
        if a and b and body:
            cues.append(f"{len(cues) + 1}\n{stamp(a)} --> {stamp(b)}\n" + "\n".join(body) + "\n")
    return "\n".join(cues) if len(cues) >= 10 else None


def _vodix_fetch(url, headers=None, timeout=30, schemes=("https",), **kw):
    headers = headers or VODIX_HEADERS
    if _ALLOW_PRIVATE:
        return requests.get(url, headers=headers, timeout=timeout, **kw)
    return nexus_cli.safe_get(requests, url, schemes=schemes, headers=headers, timeout=timeout, **kw)


def _subtitles_at(url, fetch):
    """The subtitles (SubRip text) of a .vtt / .srt address, or None."""
    try:
        r = fetch(url)
        text = _srt_text(r.content) if r.status_code == 200 and len(r.content) < 4_000_000 else ""
    except Exception as e:
        print(f"sous-titres {url[:80]}: {e}")
        return None
    if "WEBVTT" in text[:20] or re.search(r"\d\d:\d\d\.\d{3}\s*-->", text):
        return vtt_to_srt(text)
    return text if _srt_end(text) else None


def _listed_subtitles(text):
    """The full subtitles a master playlist lists, as {language: [address]} (not the forced ones: signs only)."""
    out = {}
    for line in text.splitlines():
        a = nexus_cli._hls_attrs(line) if line.strip().startswith("#EXT-X-MEDIA:") else {}
        if a.get("TYPE") == "SUBTITLES" and a.get("URI") and a.get("FORCED") != "YES" and not re.search(r"forc[ée]", a.get("NAME") or "", re.I):
            code = "fr" if _french(a) else _audio_code(a)[:2]
            out.setdefault(code, []).append(a["URI"])
    return out


def playlist_subtitles(code, text, base, fetch=None):
    """The subtitles in a language a master playlist has beside its sounds (purstream's), or None: made for this very
    video. ffmpeg does not take them."""
    fetch = fetch or _vodix_fetch
    for uri in _listed_subtitles(text).get(code, []):
        url = urljoin(base, uri)
        if urlparse(url).netloc != urlparse(base).netloc and not _stream_ok(url):
            continue
        if ".m3u8" in uri:              # a playlist of one file
            try:
                files = [l.strip() for l in fetch(url).text.splitlines() if l.strip() and not l.startswith("#")]
            except Exception as e:
                print(f"sous-titres {url[:80]}: {e}")
                continue
            url = urljoin(url, files[0]) if len(files) == 1 else None
            if not url or (urlparse(url).netloc != urlparse(base).netloc and not _stream_ok(url)):
                continue
        srt = _subtitles_at(url, fetch)
        if srt:
            return srt
    return None


def _vodix_list(listing, where):
    """[(language, address)] of a list of subtitles of Vodix's (subtitles.json). It also has them as pictures (« bitmap ») and
    forced ones: only full text ones."""
    for s in listing if isinstance(listing, list) else []:
        if (isinstance(s, dict) and isinstance(s.get("url"), str) and not s.get("forced")
                and str(s.get("format") or "").lower() in ("text", "vtt", "webvtt", "srt")):
            url = urljoin(where, s["url"])
            if urlparse(url).netloc == urlparse(where).netloc or _stream_ok(url):
                yield str(s.get("language") or "").lower()[:2], url


def vodix_subtitles(code, master, fetch=None):
    """The subtitles (SubRip text) in a language (« fr », « en ») Vodix keeps next to a stream, or None."""
    fetch = fetch or _vodix_fetch
    where = urljoin(master, "subtitles.json")
    try:
        r = fetch(where)
        listing = r.json() if r.status_code == 200 else None
    except Exception as e:
        print(f"vodix sous-titres : {e}")
        return None
    for url in [url for lang, url in _vodix_list(listing, where) if lang == code]:
        srt = _subtitles_at(url, fetch)
        if srt:
            return srt
    return None


READ_IN_PAGE = "u => fetch(u).then(async r => r.ok ? (await r.text()).slice(0, 4000000) : '').catch(() => '')"


async def _page_texts(frame, master, original, wanted):
    """{address: text} of the playlists and subtitles of a stream of Vodix's that will be read, as the page that plays it reads
    them: its host may refuse them to anybody else (403 « Lien de lecture expiré », January 2027)."""
    texts = {}

    async def read(url):
        try:
            texts[url] = await asyncio.wait_for(frame.evaluate(READ_IN_PAGE, url), 20)
        except Exception as e:            # the page is gone, or does not answer
            print(f"vodix : {url[:60]} : {type(e).__name__}")
        return texts.get(url) or ""
    t = master_tracks(await read(master), master, original, wanted)
    if not t:
        return {}
    for url in dict.fromkeys(x for x in (t["video"], *(a[0] for a in (t["fr"], t["vo"], t["default"]) if a)) if x):
        await read(url)
    where = urljoin(master, "subtitles.json")
    try:
        listing = json.loads(await read(where))
    except ValueError:
        listing = None
    for _, url in [x for x in _vodix_list(listing, where) if x[0] in SUB_WORDS][:6]:
        await read(url)
    return {url: text for url, text in texts.items() if text}


async def vodix_streams(watch_url, wait_s=45, original=None, wanted=WANTED):
    """The Vodix streams movix's page asks for, in its order ([Stream], labelled « MULTI », « VF », « VO »…); [] without any."""
    found, labels, state = {}, {}, {"vodix": None}
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--disable-blink-features=AutomationControlled"])
        try:
            ctx = await browser.new_context(user_agent=UA, locale="fr-FR", viewport={"width": 1280, "height": 800})
            page = await ctx.new_page()

            async def seen(r):
                try:
                    if VODIX_API.search(r.url):     # movix: what Vodix has for this title
                        d = await r.json() if r.status < 400 else {}
                        state["vodix"] = not (r.status >= 400 or isinstance(d, dict) and (
                            d.get("success") is False or d.get("sources") == []))
                        for x in (d.get("sources") if isinstance(d, dict) else None) or []:
                            if isinstance(x, dict):
                                labels[str(x.get("code"))] = str(x.get("language") or "").upper()
                    elif r.request.method == "POST" and VODIX_SOURCE.search(r.url):
                        d = await r.json()
                        u = urljoin(r.url, d["url"]) if isinstance(d, dict) and isinstance(d.get("url"), str) else ""
                        if ".m3u8" in u and _stream_ok(u):
                            found.setdefault(u, (VODIX_SOURCE.search(r.url).group(1), r.request.frame))
                except Exception:
                    pass
            page.on("response", lambda r: asyncio.ensure_future(seen(r)))
            try:
                await page.goto(watch_url, wait_until="domcontentloaded", timeout=40000)
            except Exception as e:
                print(f"vodix : {watch_url} : {e}")
            t0 = time.monotonic()
            # Until the page has its stream; not long when movix says Vodix has nothing
            while not found and time.monotonic() - t0 < wait_s and state["vodix"] is not False:
                if state["vodix"] is None and time.monotonic() - t0 > 20:
                    break
                await page.wait_for_timeout(500)
            if found:
                await page.wait_for_timeout(1500)      # its other Vodix sources come at once
            return [Stream(u, labels.get(source, ""), VODIX_HEADERS, await _page_texts(frame, u, original, wanted))
                    for u, (source, frame) in list(found.items())]
        finally:
            await browser.close()


def _written(path):
    return os.path.exists(path) and os.path.getsize(path) > 0


class Stream(NamedTuple):
    """A stream to read: its address (a playlist, or a file), what its source says of its sounds (« MULTI », « VF »,
    « VO »…), the headers of the page that plays it, and the texts that page read of it already, by address."""
    url: str
    label: str = ""
    headers: dict = VODIX_HEADERS
    texts: dict = {}


# What a VO player plays is the VO, but for a sound said to be another (an English dub of an Indian film)
VO_PLAYER = "VO (lecteur)"
VIDEO_FILE = re.compile(r"\.(?:mp4|mkv|m4v)$", re.I)


def _right_length(url, seconds, runtime, film):
    """Whether a player's video can be the title, by its length against TMDB's (minutes, 0 unknown): far shorter, it is an
    advert; and a film lasts what it lasts, but for its long versions (« Das Boot »: 1.4 times; « Apocalypse Now »: 1.33).
    « Leo », 2023: a player that goes by the name gave the other one, 107 minutes for 164."""
    least, most = (0.75, 1.5) if film else (0.5, 1e6)
    if (seconds or 0) >= max(runtime * 60 * least, 120) and (not runtime or seconds <= runtime * 60 * most):
        return True
    print(f"flux {url[:60]}: " + (f"{seconds:.0f} s, pas le titre ({runtime} min)" if seconds else "ne répond pas"))
    return False


def _lines(headers):
    """Headers as ffmpeg takes them."""
    return "".join(f"{k}: {v}\r\n" for k, v in headers.items())


def _stream_seconds(stream):
    """How long a stream lasts, None when it does not answer (soon: a player's page is waiting, with its other servers)."""
    if VIDEO_FILE.search(urlparse(stream.url).path):
        return nexus_cli.probe_duration(stream.url, _lines(stream.headers))
    ask = functools.partial(_vodix_fetch, headers=stream.headers, timeout=10)
    try:
        r = ask(stream.url)
        t = master_tracks(r.text, r.url) if r.status_code == 200 else None
        return _pieces(t["video"], ask)[0] if t else None
    except Exception as e:
        print(f"flux {stream.url[:60]}: {e}")
        return None


def _right_stream(stream, runtime, film):
    return _right_length(stream.url, _stream_seconds(stream), runtime, film)


def _asked_sound(t, label, lang):
    """The sound asked among a stream's (master_tracks): (address, ISO 639-2), address None when it is in the video itself;
    None when the stream does not have it. An only sound is what the stream's label says: Hindi on a « VOSTFR » of
    Vodix's is the VO, whatever TMDB says of the film; a « VF » marked « eng » is the VF."""
    if lang == "VF":
        return t["fr"] or ((t["alone"][0], "fre") if t["alone"] and _has_french((label,)) and not _has_vo((label,)) else None)
    if t["vo"]:
        return t["vo"]
    if label == VO_PLAYER and t["alone"] and t["alone"][1] != "und":
        return None
    return t["alone"] if t["alone"] and not t["fr"] and _has_vo((label,)) and not _has_french((label,)) else None


def _asker(stream, fetch):
    """What reads a stream's addresses: with its page's headers, and not again what that page has read."""
    def ask(url):
        if url not in stream.texts:
            return fetch(url, headers=stream.headers)
        text = stream.texts[url]
        return SimpleNamespace(status_code=200, url=url, text=text, content=text.encode(), json=lambda: json.loads(text))
    return ask


def _own_subtitles(code, stream, playlist, base, ask):
    """The subtitles a stream has itself, or None: beside its sounds in its playlist, Vodix's list."""
    return playlist and (playlist_subtitles(code, playlist, base, ask) or (
        vodix_subtitles(code, stream.url, ask) if stream.headers is VODIX_HEADERS else None)) or None


async def _find_subtitles(code, stream, playlist, base, ref, seconds, ask):
    """The subtitles of a stream's VO: its own, else those movix lays over its VO players (subs.wing.st's), else those
    Vidlink's player has. None when nobody has them in this language."""
    own = _own_subtitles(code, stream, playlist, base, ask)
    if own or not ref:
        return own
    return site_subtitles(code, *ref, duration=seconds) or await player_subtitles(code, ref, seconds)


# Purstream's host, since January 2027: 403 to whatever says it comes from a page (a Referer, an Origin: movix's own page is refused
# too), and it answers a request that says nothing of it
PLAIN = {"User-Agent": UA}
_PLAIN_HOSTS = set()                    # those that did


def _read(stream, original, wanted, fetch):
    """What a stream is: (itself, with the headers its host takes, master_tracks, its playlist's text, "" for a file, and its address, how
    long it lasts); None when it does not answer. Three times in a row, and its host is not asked again."""
    host = _host(stream.url)
    if _SILENT.get(host, 0) >= SILENT:
        return None
    plain = stream._replace(headers=PLAIN)
    if host in _PLAIN_HOSTS:
        stream = plain
    probe = lambda url: nexus_cli.probe_picture(url, _lines(stream.headers)) or {}
    if VIDEO_FILE.search(urlparse(stream.url).path):
        if stream is not plain and nexus_cli.refused(stream.url, stream.headers) and not nexus_cli.refused(stream.url, PLAIN):
            _PLAIN_HOSTS.add(host)
            stream = plain
        seen = probe(stream.url)
        _heard(host, bool(seen))
        return (stream, {**NO_TRACKS, **seen, "video": stream.url}, "", stream.url, seen["duration"]) if seen else None
    ask, t, text = _asker(stream, fetch), None, ""
    try:
        r = ask(stream.url)
        if r.status_code in (401, 403) and stream is not plain:
            again = _asker(plain, fetch)(stream.url)
            if again.status_code == 200:
                _PLAIN_HOSTS.add(host)
                stream, ask, r = plain, _asker(plain, fetch), again
        text = r.text
        t = master_tracks(text, r.url, original, wanted) if r.status_code == 200 else None
        if not t:
            print(f"flux {stream.url[:60]}: HTTP {r.status_code}")
    except Exception as e:
        print(f"flux {stream.url[:60]}: {e}")
    _heard(host, bool(t))
    if not t:
        return None
    seconds, piece = _pieces(t["video"], ask)
    if not seconds and nexus_cli.signed_like(t["video"], r.url):     # refused without the signature of the first playlist
        signed = nexus_cli.signed_playlist(text, r.url)
        again = master_tracks(signed, r.url, original, wanted)
        seconds, piece = _pieces(again["video"], ask)
        if seconds:
            t, text = again, signed
    # (ffprobe passes no signature on: it reads one piece then)
    signed = piece and nexus_cli.signed_like(piece, t["video"])
    t["probe"] = signed if signed and nexus_cli.refused(piece, stream.headers) else t["video"]
    if not t["width"]:                  # its playlist does not say its picture
        seen = probe(t["probe"])
        t.update({k: seen[k] for k in ("width", "height", "codec", "bandwidth") if seen.get(k)})
        seconds = seconds or seen.get("duration")
    return stream, t, text, r.url, seconds


class Found(NamedTuple):
    """What a stream has of a title: read, not taken yet."""
    stream: Stream
    t: dict                             # master_tracks
    text: str
    base: str
    sound: tuple                        # the one asked (_asked_sound)
    other: tuple = None                 # the other one, for a film that keeps both
    seconds: float = None
    told: bool = True                   # something says it is in the language asked
    doubt: bool = False                 # not the title's length, or a sound taken at random: when there is nothing else
    page: str = ""                      # a player's page: a VOSTFR's subtitles are written on its picture

    def host(self):
        return _host(self.page or self.stream.url)


PLAYERS_S = 90                          # the players' pages are left after that, once one has a decent picture
# What the last episode of a season was taken from: the same is good enough for the next ones
_GAVE = {"of": None, "host": None, "grade": None}
# The players in the order of what they showed of 36 titles (January 2027), "" the others: uqload never more than 360p
HOSTS = ("vidzy", "voe", "", "fsvid", "uqload")


def _rank(url):
    host = _host(url)
    return 0 if host == _GAVE["host"] else 1 + next((i for i, name in enumerate(HOSTS) if name and name in host), HOSTS.index(""))


class Title:
    """One film or episode asked: what was found of it, the best of which is taken.
    both (films): the other sound too, after the one asked (one file for both: asked later, it is already there), and the
    subtitles then not shown by themselves (« .fr.srt »). runtime: the minutes TMDB gives, None unknown. top: more than 1080p too.
    beat: the file to replace (nexus_cli.probe_picture, « both » when it has the two sounds): only a finer picture is kept."""

    def __init__(self, part, final, lang, original=None, ref=(), item="", both=False, runtime=None, top=False, beat=None, fmt="mp4", fetch=None):
        self.part, self.final, self.lang, self.original, self.ref, self.item = part, final, lang, original, ref, item
        self.both, self.runtime, self.top, self.beat, self.fmt = both, runtime, top, beat, fmt
        self.fetch = fetch or _vodix_fetch
        self.page_fetch = fetch or functools.partial(_vodix_fetch, schemes=("http", "https"), timeout=15)
        self.code, self.wanted = SUBS_IN.get(lang), WANTED_TOP if top else WANTED        # (code: its subtitles, None for VF)
        self.found, self.passed = [], []                    # (passed: no finer than the file to replace)
        self.tries = 0                  # downloads begun, or that would have been with more room
        self.why = self.full = None     # why the last one was not taken; the disk is too small for a decent one

    # What there is

    def read(self, stream, timed=False):
        """What a stream whose sound can be chosen (Vodix's, purstream's, a VO player's) has of the title, or None. timed: a
        player's, that goes by the name: its length says whether it is this title."""
        stream = Stream(*stream)
        stream, t, text, base, seconds = _read(stream, self.original, self.wanted, self.fetch) or (stream, None, "", "", None)
        sound = t and _asked_sound(t, stream.label, self.lang)
        if not sound or (timed and not _right_length(stream.url, seconds, self.runtime or 0, self.ref[1:2] == (None,))):
            return None
        return Found(stream, t, text, base, sound, self.beside(t, sound), seconds, doubt=not seconds)

    def read_page(self, page, url, headers, name, listed):
        """What a player's page plays (open_players' read): None when it is no title (an advert), False when it is in another
        language. listed: it is among the players of the language asked; else its page (`name`), or its sound, may say so."""
        said = _page_lang(name)
        if said and said not in (self.lang, "MULTI"):
            print(f"lecteur {page[:60]}: « {name[:40]} », pas en {self.lang}")
            return False
        names = {k.lower(): k for k in VODIX_HEADERS}
        stream = Stream(url, "", {"User-Agent": UA, **{names[k.lower()]: v for k, v in headers.items() if k.lower() in names}})
        got = _read(stream, self.original, self.wanted, self.page_fetch)
        if not got:                     # refused to the script: ffmpeg may be let in
            seen = nexus_cli.probe_picture(url, _lines(stream.headers))
            if not seen:
                return None
            got = stream, {**NO_TRACKS, **seen, "video": url}, "", url, seen["duration"]
        stream, t, text, base, seconds = got
        if seconds and seconds < (self.runtime * 15 if self.runtime else 60):       # not a quarter of it
            return None
        own = t["fr"] if self.lang == "VF" else t["vo"]
        sound = own or t["alone"] or t["default"]
        told = listed or bool(said or (self.lang == "VF" and own))
        if not told:
            spoken = {_iso3(x) for x in ([sound[1]] if sound[0] else
                                         (nexus_cli.probe_picture(t.get("probe") or url, _lines(stream.headers)) or {}).get("audio") or [])}
            if spoken - {None, "fre"}:
                print(f"lecteur {page[:60]}: en {', '.join(sorted(spoken - {None}))}, pas en {self.lang}")
                return False
            told = "fre" in spoken
        right = _right_length(url, seconds, self.runtime or 0, self.ref[1:2] == (None,))
        return Found(stream, t, text, base, sound, self.beside(t, sound), seconds, told, not right or not (own or t["alone"]), page)

    def beside(self, t, sound):
        return (t["vo"] if self.lang == "VF" else t["fr"]) if self.both and sound[0] else None

    def add(self, found):
        if found:
            (self.passed if self.beat and not self.finer(found) else self.found).append(found)

    async def look(self, streams, timed=False):
        """Reads streams, all at the same time."""
        for found in await asyncio.gather(*(asyncio.to_thread(self.read, x, timed) for x in streams)):
            self.add(found)

    async def look_at(self, streams):
        """Reads the streams given without a page, {address: what is said of its language}: « MULTI », the sound is chosen."""
        for found in await asyncio.gather(*(
                asyncio.to_thread(self.read, Stream(url, lang)) if lang == "MULTI" else
                asyncio.to_thread(self.read_page, url, url, VODIX_HEADERS, "", lang == self.lang) for url, lang in streams.items())):
            self.add(found)

    async def open(self, pages):
        """Opens the players' pages, {address: whether it is listed in the language asked}, the likeliest to have a fine picture first,
        until one has it; PLAYERS_S once a decent one is there, longer for one that does not say its language, or a poor one.
        Those that were not opened."""
        t0 = time.monotonic()

        def spent(found):
            return time.monotonic() - t0 > PLAYERS_S * (1 + (grade(found.t) in POOR) + (not found.told))

        def stop():
            return any(map(self.enough, self.found)) or any(spent(f) for f in (*self.found, *self.passed) if not f.doubt)

        async def read(page, url, headers, name):
            found = await asyncio.to_thread(self.read_page, page, url, headers, name, pages[page])
            self.add(found)
            return found
        left = await open_players(sorted(pages, key=lambda url: (_rank(url), not pages[url])), read, stop,
                                  lambda: PAGE_FOUND_S if any(f.told and not f.doubt for f in self.found) else PAGE_S)
        return {url: pages[url] for url in left}

    # The best of it

    def place(self, found):
        return self.wanted.index(grade(found.t))

    def order(self, found):
        """The best first: the title for sure, a decent picture, the language said, then the picture asked; both sounds (a film),
        no subtitles written on the picture, a format every device plays, and the finest."""
        return (found.doubt, grade(found.t) in POOR, not found.told, self.place(found), not found.other, bool(self.code and found.page),
                found.t["codec"] not in (None, "h264"), -shown(found.t), -(found.t["bandwidth"] or 0))

    def finer(self, found):
        """Finer than the file to replace, for sure, with the sounds it has."""
        return (found.told and not found.doubt and bool(found.other or not self.beat.get("both"))
                and finer_picture(found.t, self.beat) and self.place(found) < self.wanted.index(grade(self.beat)))

    def enough(self, found):
        """Nothing better is looked for: what was asked, or as good as the last episode from the same place."""
        return found.told and not found.doubt and (
            self.place(found) <= self.wanted.index("1080p" if self.top else "1440p")
            or (_GAVE["of"] == self.ref[:2] and _GAVE["host"] == found.host() and self.place(found) <= self.wanted.index(_GAVE["grade"])))

    def no_better(self):
        """Why nothing was taken, when what there is is no finer than the file to replace."""
        return NO_BETTER if self.passed and not (self.tries or self.why) else None

    def best(self):
        """How good (place) the best that was found for sure is."""
        return min((self.place(f) for f in self.found if f.told and not f.doubt), default=len(self.wanted))

    # Taking it

    async def take(self, good=lambda found: True):
        """Downloads the best of what was found (and is `good`), the next one when it fails. Whether the title is written."""
        while True:
            left = [f for f in self.found if good(f) and not (self.full and self.place(f) > self.wanted.index("720p"))]
            if not left:
                return False
            if len(self.found) > 1:
                print("images : " + ", ".join(f"{f.host()} {grade(f.t) or '?'}" for f in sorted(self.found, key=self.order)))
            found = min(left, key=self.order)
            self.found.remove(found)
            try:
                if await self.download(found):
                    _GAVE.update(of=self.ref[:2], host=found.host(), grade=grade(found.t))
                    return True
            except nexus_cli.NoRoom as e:
                _remove(self.part)
                self.full = str(e)

    async def download(self, found):
        stream, t, sound, other, code = found.stream, found.t, found.sound, found.other, self.code
        ask, srt, self.why = _asker(stream, self.fetch), None, None
        if found.page:
            srt = code and _own_subtitles(code, stream, found.text, found.base, ask)
        elif code or other:
            srt = await _find_subtitles(code or "fr", stream, found.text, found.base, self.ref, found.seconds, ask)
            if code and not srt:
                self.why = f"VO sur movix, mais sans sous-titres {SUBS_NAME[code]}"
                return False
        self.tries += 1
        need = (t["bandwidth"] or 0) / 8 * (found.seconds or 0)
        if need and not _room(self.final, need):
            raise nexus_cli.NoRoom(need)
        step(f"{self.lang} ({sound[1]}){' + ' + other[1] if other else ''}, {grade(t) or 'image ?'} : {found.host()}")
        how = {"fmt": self.fmt, "source": f"{found.host()} {t['width']}x{t['height']} {t['bandwidth']}", "texts": stream.texts}
        if sound[0]:
            sounds = [sound, *([other] if other else [])]
            written = _save(t["video"], self.part, self.item, stream.headers, more_inputs=[u for u, _ in sounds], output_args=[
                "-map", "0:v:0", *_audio_args([(i, 0, l) for i, (_, l) in enumerate(sounds, 1)])], **how)
            if not written:
                _remove(self.part)
        else:
            run_ffmpeg(t["video"], {k.lower(): v for k, v in stream.headers.items()}, self.part, **how)
        if not _written(self.part):
            return False                # « Aucune source… »
        if srt:
            write_subtitles(self.final, code or "fr", srt, shown=bool(code) and not other)
        elif code:                      # written on the picture: those of a file replaced are not shown over them
            _hide_subtitles(self.final)
        return True


def _save(url, output, item, headers, source=None, texts=None, **how):
    """A stream in a file: its pieces several at a time (ffmpeg alone reads them one by one: films took hours), plain ffmpeg for
    what that cannot take (a file, a live…) or when it fails."""
    fast = nexus_cli.hls_download(url, output, item, headers, source=source, texts=texts, **how)
    if fast is False:
        print("hls: parallel download failed, plain ffmpeg")
    return bool(fast) or nexus_cli.ffmpeg_download(url, output, item, _lines(headers), **how)


async def take_streams(streams, part, final, lang, original=None, ref=(), item="", fetch=None, both=False, runtime=None, **how):
    """The language asked out of `streams` [Stream], the one with the best picture: the French sound for VF; for VOSTFR / VOSTA the
    original one, its subtitles in a file next to `final`. runtime (players' pages): the minutes TMDB gives, 0 unknown
    (`_right_length`). None when written, else why not (shown in Nexus). how: Title's."""
    title = Title(part, final, lang, original, ref, item, both, runtime, fetch=fetch, **how)
    await title.look(streams, timed=runtime is not None)
    return None if await title.take() else title.full or title.why or title.no_better()


# ── The VO players of movix's page ───────────────────────────────────────────
# Nexus copy, December 2026: what no French source has (Panchayat, KGF 2, Taare Zameen Par: many Indian titles) movix's
# page still plays in VO (« Lecteurs VO/VOSTFR »), with the subtitles of subs.wing.st over it. Each player's page is
# opened like the others, the stream it asks for is taken. When one gives nothing the next one is tried, and Nexus says
# so. Never those that first check for a person (111Movies, vidsrc.wtf); vidsrc.io plays nothing.

# The best picture first (Vidy 1080p, Vidlink 480p)
VO_PLAYERS = {"Vidy": "https://www.vidy.st/fr/{}?color=DC2626", "Vidlink": "https://vidlink.pro/{}",
              "Videasy": "https://player.videasy.net/{}"}
VO_TRIES = 3                     # titles in a row a player gives nothing for: left out for the rest of the run
_VO_EMPTY = {name: 0 for name in VO_PLAYERS}
VIDLINK = "https://vidlink.pro"
CAPTIONS = (("fr", re.compile(r"\s*(?:fran[cç]ais|french)\b", re.I)), ("en", re.compile(r"\s*(?:english|anglais)\b", re.I)))


def _title_path(ref):
    tmdb_id, season, episode = ref
    return f"movie/{tmdb_id}" if season is None else f"tv/{tmdb_id}/{season}/{episode}"


async def _shut(page):
    try:
        await page.close()
    except Exception:
        pass


async def _json_of(response):
    """The object a page's call was answered, None for anything else (an empty body, an error page)."""
    try:
        d = await response.json()
    except Exception:
        return None
    return d if isinstance(d, dict) else None


# Vidy's page takes a title's facts (its original name, its year) from a copy of TMDB of its own, which stops for minutes
# at a time: 504 after 7 s, and nothing plays. TMDB itself answers in its place (Nexus asks it already), at once.
TMDB_COPY = re.compile(r"^https://(?!api\.themoviedb\.org/)[^/]+/3/((?:movie|tv)/\d+(?:/season/\d+(?:/episode/\d+)?)?)(?:\?(.*))?$")


def _tmdb_answer(path, query):
    """What TMDB answers to what a player's page asks its copy, or None."""
    asked = {k: v[0] for k, v in parse_qs(query or "").items() if k in ("append_to_response", "language")}
    try:
        r = SESSION.get(f"{TMDB_BASE}/{path}", params={**asked, "api_key": TMDB_KEY}, timeout=10)
        return r.json() if r.status_code == 200 else None
    except Exception as e:
        print(f"TMDB {path} : {type(e).__name__}")       # (never the address: the key is in it)
        return None


async def _player_page(pw):
    """(browser, page) of a player: its windows (adverts) closed, never an address of the server's network."""
    browser = await pw.chromium.launch(headless=True, args=["--disable-blink-features=AutomationControlled"])
    ctx = await browser.new_context(user_agent=UA, locale="fr-FR", viewport={"width": 1280, "height": 720})
    page = await ctx.new_page()
    await nexus_cli.guard_browser_requests(page)

    async def facts(route):
        told = await asyncio.to_thread(_tmdb_answer, *TMDB_COPY.match(route.request.url).groups())
        try:
            await (route.fulfill(json=told, headers={"Access-Control-Allow-Origin": "*"}) if told else route.fallback())
        except Exception:           # the page closed meanwhile
            pass
    await page.route(TMDB_COPY, facts)
    ctx.on("page", lambda p: None if p is page else asyncio.ensure_future(_shut(p)))
    return browser, page


# Vidy asks its servers one after the other, and waits for ever for one that says nothing (Reno, December 2026). Its menu
# (« SERVEUR ») has them all: « Original audio » under the American flag, the dubs under others (Paris, Delhi, Berlin…).
# Phoenix had what the first ones had not: Stree 2, Mirzapur, Panchayat's S4E5–E8
SERVER_CALL = re.compile(r"^https?://[^/]+/([a-z]+)/sources\?")
NEXT_SERVER = """([tried, first]) => {
    const left = [...document.querySelectorAll('button')].map(b => [b.querySelector('img[src*="/flags/us."]'), b])
        .filter(([flag]) => flag && !tried.includes(flag.title.toLowerCase()));
    const [flag, button] = left.find(([f]) => f.title === first) || left[0] || [];
    if (button) button.click();
    return flag ? flag.title.toLowerCase() : null;
}"""
SERVER_S = 3                     # silent that long: the next one (each is asked twice, less than two seconds apart)
TAP_S = 15                       # nothing played by then: some pages wait for a tap
PLAYED = re.compile(r"\.m3u8$|/(?!init)[^/]+\.mp4$", re.I)        # (« init….mp4 »: the head of a playlist's pieces)


async def vo_streams(url, wait_s=40, is_it=None):
    """What a VO player's page plays, as [Stream]: [] when it has not got the title, or does not answer today. `is_it`: whether
    a stream is the title (asked in a thread); when it is not, the page goes on: Vidy's next server is picked."""
    found, refused, home = {}, set(), "{0.scheme}://{0.netloc}".format(urlparse(url))
    state, tried, picked = {"last": 0.0, "none": False, "server": 0.0}, set(), []
    async with async_playwright() as pw:
        browser, page = await _player_page(pw)
        t0 = time.monotonic()
        try:
            def asked(r):
                if PLAYED.search(urlparse(r.url).path) and _stream_ok(r.url):
                    seen_on = "{0.scheme}://{0.netloc}".format(urlparse(r.headers.get("referer") or url))
                    found.setdefault(r.url, {"User-Agent": UA, "Referer": seen_on + "/", "Origin": seen_on})

            def server_call(r):
                if server := SERVER_CALL.match(r.url):
                    tried.add(server[1])
                    state["server"] = time.monotonic()

            def ended(r):
                if r.resource_type in ("xhr", "fetch"):
                    state["last"] = time.monotonic()
                server_call(r)

            async def answered(r):
                if r.url.startswith(home + "/api/b/"):       # Vidlink: an empty answer, it has not got it
                    state["none"] = not (await _json_of(r) or {}).get("stream")
            page.context.on("request", asked)
            page.on("response", lambda r: asyncio.ensure_future(answered(r)))
            page.on("request", server_call)
            page.on("requestfinished", ended)
            page.on("requestfailed", ended)
            try:
                await page.goto(url, wait_until="domcontentloaded", timeout=25000)
            except Exception as e:
                print(f"lecteur VO {url[:60]}: {e}")
                state["none"] = bool(UNREACHABLE.search(str(e)))
            clicked = False
            while not state["none"]:
                for u in [u for u in found if u not in refused] if is_it else ():
                    if await asyncio.to_thread(is_it, Stream(u, VO_PLAYER, found[u])):
                        break
                    refused.add(u)
                if len(found) > len(refused):
                    break
                now = time.monotonic()
                if now - t0 > wait_s or (state["last"] and now - t0 > 20 and now - state["last"] > 10):
                    break                # its servers have all said no
                if (len(tried) > 1 or tried and refused) and now - state["server"] > SERVER_S:      # (the first one has said no)
                    again = picked if len(picked) == 1 else ()       # twice: the page's own search may undo it
                    server = await page.evaluate(NEXT_SERVER, [sorted(tried.difference(again)), "Phoenix"])
                    if not server:
                        break
                    picked.append(server)
                    tried.add(server)
                    state.update(server=now, last=now)
                if not clicked and not tried and now - t0 > TAP_S:      # (never Vidy's: it stops the server just picked)
                    clicked = True
                    await page.mouse.click(640, 360)
                await page.wait_for_timeout(250)
            for _ in range(16):          # a file alone may be an advert's: a playlist is waited for a little
                if is_it or not found or any(not VIDEO_FILE.search(urlparse(u).path) for u in found):
                    break
                await page.wait_for_timeout(250)
            if len(found) > len(refused):
                await page.wait_for_timeout(1000)
        finally:
            await browser.close()
    found = {u: h for u, h in found.items() if u not in refused}
    return [Stream(u, VO_PLAYER, h) for u, h in sorted(found.items(), key=lambda x: bool(VIDEO_FILE.search(urlparse(x[0]).path)))]


def _captions(answer):
    """{"fr": [addresses], "en": […]} in an answer of Vidlink's."""
    stream = answer.get("stream") if isinstance(answer, dict) else None
    out = {}
    for x in (stream.get("captions") if isinstance(stream, dict) else None) or []:
        if isinstance(x, dict) and isinstance(x.get("url"), str) and str(x.get("type") or "srt").lower() in ("srt", "vtt"):
            for code, name in CAPTIONS:
                if name.match(str(x.get("language") or "")) and _stream_ok(x["url"]):
                    out.setdefault(code, []).append(x["url"])
    return out


# The page's own call, for other episodes of the series (its limit: ten calls in ten seconds)
VIDLINK_MORE = """([u, eps]) => Promise.all(eps.map(([s, e]) =>
    fetch(u.replace(/\\/\\d+\\/\\d+(?=\\?|$)/, `/${s}/${e}`)).then(r => r.json()).catch(() => null)))"""


async def vidlink_captions(refs, wait_s=12):
    """{ref: {"fr": [addresses], "en": […]}}: the subtitles Vidlink's player has for a film, or for episodes of one series
    (asked by one page of it); nothing for those it has not got."""
    first, *others = refs
    answers = []
    async with async_playwright() as pw:
        browser, page = await _player_page(pw)
        try:
            async def answered(r):
                if r.url.startswith(VIDLINK + "/api/b/"):
                    answers.append((r.url, await _json_of(r)))
            page.on("response", lambda r: asyncio.ensure_future(answered(r)))
            await page.goto(f"{VIDLINK}/{_title_path(first)}", wait_until="domcontentloaded", timeout=20000)
            for _ in range(wait_s * 5):
                if answers:
                    break
                await page.wait_for_timeout(200)
            if not answers:
                return {}
            address, answer = answers[0]
            more = await page.evaluate(VIDLINK_MORE, [address, [[s, e] for _, s, e in others]]) if others else []
        finally:
            await browser.close()
    return {ref: found for ref, a in zip(refs, [answer, *more]) if (found := _captions(a))}


_CAPTIONS = {}


async def _vidlink_for(ref):
    if ref not in _CAPTIONS:
        try:
            _CAPTIONS[ref] = (await vidlink_captions([ref])).get(ref, {})
        except Exception as e:
            print(f"sous-titres Vidlink : {e}")
            _CAPTIONS[ref] = {}
    return _CAPTIONS[ref]


async def player_subtitles(code, ref, duration=None, fetch=None):
    """Subtitles (SubRip text) of Vidlink's player for a film or an episode, or None: some that subs.wing.st has not got
    (Panchayat's first season in French)."""
    fetch = fetch or (lambda url: _vodix_fetch(url, headers={"User-Agent": UA}))
    texts = [t for t in (_subtitles_at(u, fetch) for u in (await _vidlink_for(ref)).get(code, [])[:4]) if t]
    return _same_cut([(_srt_end(t) or 0, t) for t in texts], duration)


def more_subtitles(refs):
    """{ref: {"fr", "en"}}: the languages Vidlink's player has subtitles in, for a title's page: {} when it does not answer."""
    async def ask():
        return await asyncio.wait_for(vidlink_captions(refs), 25)
    try:
        return {ref: set(found) for ref, found in asyncio.run(ask()).items()} if refs else {}
    except Exception as e:
        print(f"sous-titres Vidlink : {e}")
        return {}


async def take_vo(part, final, lang, ref, original, item="", runtime=None, **how):
    """The VO from the players of movix's page. None when written, else why not (shown in Nexus). how: Title's."""
    code, there = SUBS_IN[lang], subtitle_langs(*ref)
    if code not in there and code not in await _vidlink_for(ref):
        english = lang == "VOSTFR" and ("en" in there or "en" in await _vidlink_for(ref))
        return f"Pas de sous-titres {SUBS_NAME[code]} pour ce titre" + (" : prends-le en VOSTA (sous-titres anglais)" if english else "")
    nexus_cli.emit("progress", item=item, percent=None, note="Recherche d’un lecteur VO…")
    is_it, passed = functools.partial(_right_stream, runtime=runtime or 0, film=ref[1] is None), None
    for name in VO_PLAYERS:
        if _VO_EMPTY[name] >= VO_TRIES:
            continue
        step(f"Lecteur VO : {name}")
        try:
            streams = await vo_streams(VO_PLAYERS[name].format(_title_path(ref)), is_it=is_it)
        except Exception as e:
            print(f"lecteur VO {name}: {e}")
            streams = []
        why = await take_streams(streams, part, final, lang, original, ref, item, runtime=runtime or 0, **how)
        if _written(part):
            _VO_EMPTY[name] = 0
            return None
        if why == NO_BETTER:
            passed = why
        elif why:                        # its subtitles: the same with the other players
            return why
        _VO_EMPTY[name] += 1
    return passed or f"Aucun lecteur VO de movix n'a pu donner ce titre ({', '.join(VO_PLAYERS)}) : réessaie plus tard"


# ── One file per film: the French and the original sound together ─────────────
# Nexus copy, December 2026: a film asked in VF when its VOSTFR is there (or the other way round)
# does not become a second film in the library. The sound missing joins the file there, like a
# « MULTi » release (the player's « Langue » switches; the subtitles show with the original sound
# only). Vodix, movix's own source, and purstream's « MULTI » have both sounds of one video: when the file
# there is that video (same picture, same length), only the sound missing is downloaded (a few hundred MB)
# and put in; otherwise the film is taken again with both sounds, in its place, unless its picture would be
# poorer. Same path either way: the same film in Nexus, its progress kept.

FILM_EXTS = (".mp4", ".mkv", ".m4v", ".mov", ".avi", ".webm")
SUB_EXTS = (".srt", ".vtt", ".ass", ".ssa")
SUB_WORDS = {"fr": {"fr", "fre", "fra", "french", "francais", "français", "vf", "vff", "vostfr"},
             "en": {"en", "eng", "english", "anglais", "vosta"}}


def plain_subtitles(path):
    """« Film.fr.default.srt » → « Film.fr.srt »: with both sounds, French subtitles are not shown by
    themselves (the player shows them with the original sound, Jellyfin as its settings say)."""
    return re.sub(r"\.default(\.[a-z]+)$", r"\1", path)


def write_subtitles(video, code, srt, shown=True):
    """Subtitles in a file next to a video; shown: by themselves, then alone to be (the others wait to be chosen)."""
    path = subtitles_file(video, code)
    if shown:
        _hide_subtitles(video, but=path)
    with open(path if shown else plain_subtitles(path), "w", encoding="utf-8") as f:
        f.write(srt)


def _hide_subtitles(video, but=None):
    """The subtitles next to a video are not shown by themselves any more."""
    for old in [x for code in SUB_WORDS for x in sidecars(video, code)]:
        if old != but and plain_subtitles(old) != old:
            os.replace(old, plain_subtitles(old))


def _audio_args(tracks):
    """-map, language and default of sound tracks [(input, index, ISO 639-2)], the first played by itself."""
    args = []
    for k, (i, a, lang) in enumerate(tracks):
        args += ["-map", f"{i}:a:{a}", f"-metadata:s:a:{k}", f"language={lang}", f"-disposition:a:{k}", "default" if k == 0 else "0"]
    return args


def _iso3(code):
    """A sound / subtitle track's language as ISO 639-2 (« fre », « eng »), None when unknown."""
    code = (code or "").strip().lower().split("-")[0]
    if not code or code in ("und", "unk", "mis", "zxx", "mul"):
        return None
    if code in FRENCH_AUDIO or code == "french":
        return "fre"
    return ISO_639_2.get(code, (code,))[0] if len(code) == 2 else code


def _film_hint(path):
    """TMDB id in a film's hint (« .Film.mp4.nexus.json », written by Nexus after a download)."""
    try:
        with open(os.path.join(os.path.dirname(path), f".{os.path.basename(path)}.nexus.json"), encoding="utf-8") as f:
            hint = json.load(f)
        return int(hint["tmdb_id"]), hint.get("lang")
    except (OSError, ValueError, KeyError, TypeError):
        return None, None


def film_files(root, tmdb_id, legacy=()):
    """This film's files in `root`: movix's own names (`legacy`: VF/, VOSTFR/), the folder Nexus
    renamed for Jellyfin (« Titre (Année) [tmdbid-N] ») and any file whose hint names the film."""
    found = [p for p in legacy if os.path.isfile(p)]
    tag = f"[tmdbid-{int(tmdb_id)}]"
    try:
        dirs = [root] + sorted(e.path for e in os.scandir(root) if e.is_dir() and not e.name.startswith("."))
    except OSError:
        dirs = [root]
    for d in dirs:
        try:
            names = sorted(os.listdir(d))
        except OSError:
            continue
        for n in names:
            p = os.path.join(d, n)
            if n.startswith(".") or not n.lower().endswith(FILM_EXTS) or p in found or not os.path.isfile(p):
                continue
            if tag in os.path.basename(d) or tag in n or _film_hint(p)[0] == int(tmdb_id):
                found.append(p)
    return found


def probe_film(path):
    """What ffprobe says of a film file: {"duration", "codec", "width", "height", "audio": [ISO 639-2 or
    None], "subs": [« fre », « eng »…], not the forced ones}; None when it cannot read it."""
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                            "format=duration:stream=codec_type,codec_name,width,height:stream_tags=language:stream_disposition=forced",
                            "-of", "json", path], capture_output=True, text=True, timeout=60)
        d = json.loads(r.stdout or "{}")
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    streams = d.get("streams") or []
    if not streams:
        return None
    v = next((s for s in streams if s.get("codec_type") == "video"), {})

    def lang(s):
        return _iso3((s.get("tags") or {}).get("language"))
    try:
        duration = float((d.get("format") or {}).get("duration"))
    except (TypeError, ValueError):
        duration = None
    return {"duration": duration, "codec": v.get("codec_name"), "width": v.get("width"), "height": v.get("height"),
            "audio": [lang(s) for s in streams if s.get("codec_type") == "audio"],
            "subs": [lang(s) for s in streams if s.get("codec_type") == "subtitle" and not (s.get("disposition") or {}).get("forced")]}


def subtitles_beside(video):
    """Every subtitle file next to a video, as what its name adds to the video's (« .fr.srt », « .en.default.srt », « .fr.forced.srt »…)."""
    d, base = os.path.dirname(video), os.path.splitext(os.path.basename(video))[0]
    try:
        return [n[len(base):] for n in sorted(os.listdir(d)) if n.startswith(base + ".") and n.lower().endswith(SUB_EXTS)]
    except OSError:
        return []


def sidecars(video, code):
    """Subtitle files in a language next to a video, not forced ones."""
    ends = [(end, set(end[1:].lower().split(".")[:-1])) for end in subtitles_beside(video)]
    return [os.path.splitext(video)[0] + end for end, words in ends if SUB_WORDS[code] & words and "forced" not in words]


def film_versions(path, info=None, told=None):
    """What a film's or an episode's file holds: {"VF": a French sound, "VOSTFR" / "VOSTA": the original sound with French /
    English subtitles, "vo": the original sound}. From its sound tracks' languages, else from the language
    the download asked (hint), else from its name (« VF/ », « - VOSTFR »…): French by default. told: what Nexus knows of an
    episode's file (its folders, the download that made it): surer than what an only sound says of itself."""
    info = info if info is not None else (probe_film(path) or {})
    words = set(re.findall(r"[a-z]+", "/".join(path.lower().replace("\\", "/").split("/")[-2:]))) if not told else {told.lower()}
    asked = told or _film_hint(path)[1]
    burned = "vostfr" in words or asked == "VOSTFR"         # a VOSTFR player's video: the subtitles are in the picture
    audio = info.get("audio") or []
    known = [a for a in audio if a] if len(audio) > 1 or told in (None, "MULTi") else []
    if known:
        fr, vo = "fre" in known, any(a != "fre" for a in known)
    elif "multi" in words and len(audio) > 1:
        fr = vo = True
    else:
        vo = burned or asked in ("VOSTA", "VO") or "vosta" in words
        fr = not vo
    subs = info.get("subs") or []
    return {"VF": fr, "VOSTFR": vo and (bool(sidecars(path, "fr")) or "fre" in subs or (burned and not known)),
            "VOSTA": vo and (bool(sidecars(path, "en")) or "eng" in subs), "vo": vo}


def _sounds(info, have, original):
    """The language of each sound of a file (ISO 639-2): of one that holds a single language, that one, whatever they say."""
    def one(said):
        if have["VF"] != have["vo"]:
            return "fre" if have["VF"] else said if said and said != "fre" else original
        return said or original
    return [one(said) for said in info.get("audio") or []]


def _looks_same(info, t, duration):
    """A file may be this video (same size, same length): two copies of a title often are, nexus_cli.same_video says it for sure."""
    return bool(info and t.get("width") and info.get("width") == t["width"] and info.get("height") == t["height"]
                and (not t.get("codec") or info.get("codec") == t["codec"])
                and info.get("duration") and duration and abs(info["duration"] - duration) <= 2)


def _pieces(url, fetch):
    """A playlist of pieces: (how long it lasts, the first of them); (None, None) when it is not given."""
    try:
        lines = [l.strip() for l in fetch(url).text.splitlines()]
        return (sum(float(l[8:].split(",")[0]) for l in lines if l.startswith("#EXTINF:")) or None,
                next((urljoin(url, l) for l in lines if l and not l.startswith("#")), None))
    except Exception:
        return None, None


def _room(path, need):
    try:
        return shutil.disk_usage(os.path.dirname(path) or ".").free > need + nexus_cli.SPARE_ROOM
    except OSError:
        return True


def _remove(*paths):
    for p in paths:
        try:
            os.remove(p)
        except OSError:
            pass


def _vodix_both(ref, wanted):
    """How good (its place in `wanted`) the picture Vodix says it has with both sounds is: its page is opened for it only."""
    labels = vodix_labels(*ref) if ref and _SILENT.get("vodix", 0) < SILENT else {}
    return min((wanted.index(g or "1080p") for l, grades in labels.items() if _has_french((l,)) and _has_vo((l,)) for g in grades), default=len(wanted))


def _put_together(existing, part, tracks, other, late, fmt, item, theirs=False):
    """A file with the sounds of another one added, all it has kept (the subtitles and fonts inside it too; theirs: the other's subtitles)."""
    inside = ["-map", "0:s?", *(["-map", "0:t?"] if fmt == "matroska" else []), *(["-map", "1:s?"] if theirs else [])]
    return nexus_cli.ffmpeg_download(existing, part, item, None, more_inputs=[other], fmt=fmt, late=late,
                                     output_args=["-map", "0:v:0", *_audio_args(tracks), *inside])


async def add_language(watch_url, existing, lang, original=None, query=(), item="", fetch=None, more=(), top=False, told=None, beside=None):
    """The language asked added to the file there of a film or an episode, which has another one: only its sound when a source has this very
    video, else the whole again with both. The finest picture first, never a poorer one than the file's, nor another cut.
    query: (TMDB id, season, episode); more: streams with several sounds, looked at before Vodix's page; told: film_versions'; beside:
    (path, told) of the title's file in that language, put in this one without a download when both are the same video.
    (path of the file, None) when done, (None, why not) when it could not be, (None, None) when nothing there has both of them,
    with as good a picture (it is downloaded apart then)."""
    nexus_cli.emit("progress", item=item, percent=None, note="Recherche d'une vidéo avec les deux langues…")
    fetch = fetch or _vodix_fetch
    info = probe_film(existing) or {}
    have = film_versions(existing, info, told)
    picture = nexus_cli.probe_picture(existing) or {}
    wanted = WANTED_TOP if top or grade(picture) in ("4K", "1440p") else WANTED
    code = SUBS_IN.get(lang)              # its subtitles; None: VF
    want_vo = bool(code)
    orig3, length = _iso3(original) or "und", info.get("duration")
    streams = []                          # [(may be the file's video, its stream, master_tracks, its text and address, seconds)]

    def place(t):
        return wanted.index(grade(t))

    def look(there):
        for stream in there:
            got = _read(Stream(*stream), original, wanted, fetch)
            if got:
                stream, t, text, base, seconds = got
                streams.append((_looks_same(info, t, seconds), stream, t, text, base, seconds))

    def both(t, seconds):
        """Both sounds, apart from the picture, of the same cut (a file may hold two episodes)."""
        return bool(t["vo"] and t["fr"] and t["vo"][0] and t["fr"][0]) and not (length and seconds and abs(seconds - length) > length * 0.1)

    only_subtitles = want_vo and have["vo"]
    look(more)
    fine = [place(t) for looks, _, t, _, _, seconds in streams
            if (looks if only_subtitles else both(t, seconds) and (looks or not finer_picture(picture, t)))]
    if not (only_subtitles and fine) and _vodix_both(query, wanted) < min(fine, default=len(wanted)):
        there = await vodix_streams(watch_url, original=original, wanted=wanted)
        _heard("vodix", bool(there))
        look(there)
    streams.sort(key=lambda x: (place(x[2]), not x[0], -shown(x[2])))

    if only_subtitles:
        # The original sound is there, only its subtitles are missing: the stream's own when the file is its
        # video, else subs.wing.st's for the file's length
        srt = next((x for x in (_own_subtitles(code, stream, text, base, _asker(stream, fetch))
                                for looks, stream, _, text, base, _ in streams if looks) if x), None) \
            or (site_subtitles(code, *query, duration=length) if query else None)
        if not srt:
            return None, f"La VO est là, mais pas de sous-titres {SUBS_NAME[code]} pour elle"
        write_subtitles(existing, code, srt, shown=not have["VF"])
        return existing, None

    final, fmt = _in_place(existing)
    part = str(nexus_cli.part_path(final))
    own = [(0, i, l) for i, l in enumerate(_sounds(info, have, orig3))]
    ahead = not query or query[1] is None         # a film plays the language just asked by itself; an episode goes on in the one it had

    def done(srts):
        """The file made takes the place of the one there. Its subtitles are beside it, none shown by itself: it has the French sound."""
        os.replace(part, final)
        _forget_old(existing, final)
        for c in SUB_WORDS:
            subs = plain_subtitles(subtitles_file(final, c))
            if srts.get(c):
                write_subtitles(final, c, srts[c], shown=False)
            for old in sidecars(final, c):
                if old != subs:
                    if os.path.exists(subs):
                        _remove(old)
                    else:
                        os.replace(old, subs)
        return final, None

    def join(path, said):
        """The title's other file put in this one when both are one video."""
        seen = probe_film(path) or {}
        added = [(1, i, l) for i, l in enumerate(_sounds(seen, film_versions(path, seen, said), orig3)) if (l != "fre") == want_vo]
        alike = os.path.splitext(path)[1].lower() == os.path.splitext(final)[1].lower()      # (subtitles inside go in no other kind of file)
        late = nexus_cli.same_film(existing, path) if added and _looks_same(info, seen, seen.get("duration")) and (alike or not seen.get("subs")) else None
        if late is None or not _room(final, os.path.getsize(existing)):
            return False
        step("Les deux fichiers sont la même vidéo : réunis, sans rien télécharger")
        if not _put_together(existing, part, [*added, *own] if ahead else [*own, *added], path, late, fmt, item, theirs=True):
            _remove(part)
            return False
        for end in subtitles_beside(path):
            new = os.path.splitext(final)[0] + end
            if not os.path.exists(new):
                os.replace(os.path.splitext(path)[0] + end, new)
        return True

    reason = None
    for looks, stream, t, text, base, seconds in [*streams, (False, None, None, "", "", None)]:
        if beside and (not t or place(t) >= place(picture)):       # nothing finer is left
            if join(*beside):
                return done({})
            beside = None
        if not t or not both(t, seconds):
            continue
        ask, host, asked = _asker(stream, fetch), _host(stream.url), t["vo"] if want_vo else t["fr"]
        late = nexus_cli.same_video(existing, t["video"], asked[0], stream.headers, stream.texts) if looks else None
        same = late is not None
        if not same and finer_picture(picture, t):
            continue
        # Subtitles made for this video: those asked, and those there again when it is not the same
        need = [c for l, c in SUBS_IN.items() if c == code or (have[l] and not same)]
        srts = {c: await _find_subtitles(c, stream, text, base, query, seconds, ask) for c in need}
        if not all(srts.values()):
            print(f"{host} : la VO, mais sans les sous-titres qu'il lui faut")
            continue
        sound, how = None, {"texts": stream.texts, "source": f"{host} {t['width']}x{t['height']} {t['bandwidth']}"}
        try:
            if same:
                # Only the sound missing: downloaded apart, then put in the file with the sound there
                if not _room(final, os.path.getsize(existing)):
                    return None, "Pas assez de place sur le disque pour ajouter la langue"
                step(f"{'VO' if want_vo else 'VF'} ajoutée au fichier déjà là : {host}")
                sound = str(nexus_cli.part_path(os.path.splitext(final)[0] + f".{asked[1]}.m4a"))
                tracks = [(1, 0, asked[1]), *own] if ahead else [*own, (1, 0, asked[1])]
                written = _save(asked[0], sound, item, stream.headers, **how) and _put_together(existing, part, tracks, sound, late, fmt, item)
            else:
                # Another video: the whole again with both sounds, in place of the file there
                if t["bandwidth"] and seconds and not _room(final, t["bandwidth"] / 8 * seconds):
                    return None, "Pas assez de place sur le disque pour reprendre la vidéo avec les deux langues"
                step(f"Reprise avec la VF et la VO, {grade(t) or 'image ?'} : {host}")
                sounds = [t["vo"], t["fr"]] if want_vo == ahead else [t["fr"], t["vo"]]
                written = _save(t["video"], part, item, stream.headers, more_inputs=[u for u, _ in sounds], fmt=fmt,
                                output_args=["-map", "0:v:0", *_audio_args([(i, 0, l) for i, (_, l) in enumerate(sounds, 1)])], **how)
        except nexus_cli.NoRoom as e:
            _remove(part)
            return None, str(e)
        finally:
            _remove(*([sound] if sound else []))
        if written:
            return done(srts)
        _remove(part)
        reason = "La source a cessé de répondre pendant le téléchargement"
    return None, reason


def forget_file(path, root):
    """A file another one has taken the languages of goes: with its hint, its subtitles, and its folders once nothing is left in them."""
    _remove(path, os.path.join(os.path.dirname(path), f".{os.path.basename(path)}.nexus.json"),
            *(os.path.splitext(path)[0] + end for end in subtitles_beside(path)))
    d, root = os.path.dirname(os.path.realpath(path)), os.path.realpath(root)
    while d.startswith(root + os.sep):
        try:
            os.rmdir(d)
        except OSError:                 # not empty
            break
        d = os.path.dirname(d)


def _in_place(existing):
    """(path, ffmpeg's container) of what takes the place of a file there: its own name, so the same title in Nexus (its progress);
    an .mkv (OxTorrent) stays one, what is neither that nor an MP4 becomes one."""
    ext = os.path.splitext(existing)[1].lower()
    return (existing if ext in (".mp4", ".m4v", ".mov", ".mkv") else os.path.splitext(existing)[0] + ".mp4"), "matroska" if ext == ".mkv" else "mp4"


def _forget_old(existing, final):
    """The file replaced by one of another name goes, with its hint."""
    if final != existing:
        _remove(existing, os.path.join(os.path.dirname(existing), f".{os.path.basename(existing)}.nexus.json"))


# ── One title, with the best picture there is ────────────────────────────────

NOTHING = "Pas encore disponible sur movix"
NO_BETTER = "Rien de mieux sur movix"
PLAYS = re.compile(r"\.(?:m3u8|mp4|mkv|m4v)$", re.I)       # a stream, not a player's page


def _watch_page(ref):
    tmdb_id, season, episode = ref
    return f"{MOVIX_SITE}/watch/movie/{tmdb_id}" if season is None else f"{MOVIX_SITE}/watch/tv/{tmdb_id}/s/{season}/e/{episode}"


async def download_title(part, final, lang, ref, original=None, item="", both=False, runtime=None, out=True, **how):
    """One film or episode, `ref` = (TMDB id, season, episode), in the language asked, with the best picture movix has (Title). Looked at
    from what is read at once to what is not: purstream's streams; Vodix through movix's watch page, when it says it has better; the
    players' pages, those that do not say their language too for VF; the VO players of movix's page for VOSTFR / VOSTA (`out`: it was
    broadcast). It stops as soon as the picture asked is there; else the best of all that is taken.
    None once `part` is written, else why not (shown in Nexus). how: Title's."""
    players, labels = title_players(*ref), vodix_labels(*ref)
    title = Title(part, final, lang, original, ref, item, both, runtime, **how)
    nexus_cli.emit("progress", item=item, percent=None, note="Recherche de la meilleure image…")
    fits = ("VF", "MULTI", "?") if lang == "VF" else (lang, "MULTI")
    streams = {u: l for l, u, _ in players.get("streams") or [] if l in fits}
    streams |= {u: l for l in fits for u in players.get(l) or [] if PLAYS.search(urlparse(u).path) and u not in streams}
    # (a page with several sounds has no French subtitles on its picture: for VF only)
    pages = {u: l == lang for l in fits if l != "MULTI" or lang == "VF" for u in players.get(l) or [] if u not in streams}
    decent, nowhere = title.wanted.index("720p"), len(title.wanted)
    has = _has_french if lang == "VF" else _has_vo
    vodix = {"place": min((title.wanted.index(g or "1080p") for l, grades in labels.items() if has((l,)) for g in grades), default=nowhere), "tried": False}

    def better_there():
        """Vodix says it has a better picture than what was found."""
        return vodix["place"] < title.best() and _SILENT.get("vodix", 0) < SILENT

    async def watch_page():
        there, vodix["place"] = [], nowhere
        try:
            there = await vodix_streams(_watch_page(ref), original=original, wanted=title.wanted)
        finally:
            _heard("vodix", bool(there))
        vodix["tried"] = bool(there)
        await title.look(there)

    async def open_pages():
        nonlocal pages
        try:
            pages = await title.open(pages)
        except BaseException:
            pages = {}
            raise

    async def settled(look):
        """One more look: whether the title is there, with the picture asked."""
        try:
            await look
        except Exception as e:
            print(f"{item}: {e}")
        return any(map(title.enough, title.found)) and not better_there() and await title.take(title.enough)

    if streams and await settled(title.look_at(streams)):
        return None
    if better_there() and vodix["place"] <= decent and await settled(watch_page()):
        return None
    tries, tried = -1, bool(streams or pages)
    while pages and title.tries > tries:           # again when the one chosen stopped on the way: the pages left
        tries = title.tries
        if await settled(open_pages()):
            return None
    if better_there() and title.best() > decent and await settled(watch_page()):       # (its 4K only, when 1080p is asked)
        return None
    why = None
    if lang != "VF" and original != "fr" and out and title.best() > decent and not (title.why or title.full):
        # Finer than what was found, or nothing was
        beat = {**min(title.found, key=title.order).t, "both": (title.beat or {}).get("both")} if title.found else title.beat
        why = await take_vo(part, final, lang, ref, original, item, runtime, **{**how, "beat": beat})
        if _written(part):
            return None
    if await title.take():
        return None
    if title.full or title.no_better():
        return title.full or title.no_better()
    nothing = not (any(players.values()) or labels)
    if lang == "VF":
        return None if tried or vodix["tried"] else NOTHING if nothing else "Pas de VF sur movix pour ce titre"
    why = title.why or why or (NOTHING if nothing else None)
    # (of 26 Indian films, December 2026, 25 have a VOSTFR; Andhadhun its VF only)
    return f"{why}, ou prends-le en VF" if why and why.endswith("plus tard") and (players["VF"] or players["?"]) else why


_CURRENT_ITEM = {"name": ""}


def _ffmpeg_json(m3u8_url, headers, output_file, **how):
    """Replaces run_ffmpeg() in --json mode: several pieces at a time, and its progress (_save)."""
    item = _CURRENT_ITEM["name"]
    # The stream an API answer or a player page gave: never an address of the server's network
    if not _public(m3u8_url) or not re.match(r"https?://", m3u8_url or "", re.I):
        nexus_cli.emit("error", message="Adresse du flux refusée", item=item, fatal=False)
        return
    said = {"User-Agent": headers.get("user-agent", UA), "Referer": headers.get("referer"), "Origin": headers.get("origin")}
    if not _save(m3u8_url, output_file, item, {k: v for k, v in said.items() if v}, **how):
        _remove(output_file)            # a failed source must not leave a half file that would look finished


def _drop_lone_subtitles(final):
    """Subtitles written for a video that did not end up there (its file failed at the last step)."""
    if not os.path.exists(final):
        _remove(*(f(subtitles_file(final, c)) for c in SUB_WORDS for f in (str, plain_subtitles)))


def quality(path):
    """The picture of a file that is there, by its size (« 1080p »), None when it is not known."""
    seen = nexus_cli.probe_picture(path) or {}
    return grade({k: seen.get(k) for k in ("width", "height")})


async def _download_one(item, final, coro_factory, lang=None, old=None, joined=False):
    """old: the file there, which stays until a better one is complete. joined: another file of it has just gone, this one has its languages."""
    if os.path.exists(final) and final != old:
        nexus_cli.emit("item_skipped", name=item, reason="exists", path=final)
        return "skipped"
    os.makedirs(os.path.dirname(final), exist_ok=True)
    part = str(nexus_cli.part_path(final))
    _CURRENT_ITEM["name"] = item
    reason = None
    try:
        reason = await coro_factory(part)     # a text: why nothing was found (shown in Nexus)
    except Exception as e:
        print(f"{item}: {e}")
    if nexus_cli.finish(part, final):
        if old:
            _forget_old(old, final)
        nexus_cli.emit("item_done", name=item, path=final, quality=quality(final), **({"joined": True} if joined else {}))
        return "ok"
    if joined and reason == NO_BETTER:
        nexus_cli.emit("item_done", name=item, path=old, quality=quality(old), joined=True)
        return "ok"
    if old and reason == NO_BETTER:
        nexus_cli.emit("item_skipped", name=item, reason="best", path=old)
        return "skipped"
    nexus_cli.emit("error", message=reason if isinstance(reason, str) else
                   (f"Aucune source en {lang} n'a fonctionné" if lang else "Aucune source n'a fonctionné"),
                   item=item, fatal=False)
    return "failed"


def _in_library(path, root):
    """Whether a path given is the one of a video of the folder downloaded to."""
    return isinstance(path, str) and os.path.realpath(path).startswith(os.path.realpath(root) + os.sep) and path.lower().endswith(FILM_EXTS)


def _to_replace(text, root):
    """--replace: {episode number, or "film": the file there a better picture replaces}, only files of the folder downloaded to."""
    try:
        asked = json.loads(text or "{}")
    except ValueError:
        asked = None
    if not isinstance(asked, dict) or not all((key == "film" or key.isdigit()) and _in_library(p, root) for key, p in asked.items()):
        nexus_cli.fail("Fichiers à remplacer invalides")
    return {key if key == "film" else int(key): p for key, p in asked.items() if os.path.isfile(p)}         # (as the library has it)


class There(NamedTuple):
    """A file there of an episode: its language as Nexus says it (film_versions' `told`), whether it may go once another has its languages."""
    path: str
    told: str
    goes: bool = False


def _others(text, root):
    """--others: {episode number: [[the file there in another language, that language, whether it may be deleted]]}, like --replace."""
    try:
        asked = json.loads(text or "{}")
        out = {int(n): [There(path, told, goes is True) for path, told, goes in files] for n, files in asked.items()}
    except (ValueError, TypeError, AttributeError):
        out = None
    if out is None or not all(_in_library(x.path, root) and (x.told is None or isinstance(x.told, str)) for files in out.values() for x in files):
        nexus_cli.fail("Fichiers déjà là invalides")
    return {n: [x for x in files if os.path.isfile(x.path)] for n, files in out.items()}


def _beating(old, told=None):
    """Title's options to replace a file: its picture, whether it has both sounds (then kept), the container."""
    has = film_versions(old, told=told)
    return {"beat": {**(nexus_cli.probe_picture(old) or {}), "both": has["VF"] and has["vo"]}, "fmt": _in_place(old)[1]}


async def _join(ref, file, lang, original, item, top, beside=None):
    """add_language for an episode's file (There)."""
    more = [Stream(u, l) for l, u, _ in _purstream(_api(f"/purstream/tv/{ref[0]}/stream", {"season": ref[1], "episode": ref[2]})) if l == "MULTI"]
    return await add_language(_watch_page(ref), file.path, lang, original, ref, item, more=more, top=top, told=file.told,
                              beside=beside and (beside.path, beside.told))


async def merge_files(ref, files, original, item, top, root):
    """« Remplacer » on an episode that has a file for each language (There): the finest takes the languages of the others, which go then.
    (the file they are in, None when they stay apart; whether the finest picture there is was looked for; why not)."""
    seen = {x.path: nexus_cli.probe_picture(x.path) or {} for x in files}
    keep, *rest = sorted(files, key=lambda x: (WANTED_TOP.index(grade(seen[x.path])), -shown(seen[x.path])))
    gone = looked = False
    for x in rest:
        holds = film_versions(x.path, told=x.told)

        def lacking():
            kept = film_versions(keep.path, told=keep.told)
            return [what for what, there in holds.items() if there and not kept[what]]
        lang = next((l for l in lacking() if l in LANGS), None)
        if lang:
            path, why = await _join(ref, keep, lang, original, item, top, beside=x)
            if why:
                return None, False, why
            if path:
                keep, looked = There(path, "MULTi"), True
        if not lacking():
            forget_file(x.path, root)
            gone = True
    return keep.path if gone else None, looked, None


def _fine_already(how, top):
    """The file to replace has the picture asked, or a finer one: nothing is looked for."""
    return grade(how.get("beat") or {}) in (("4K",) if top else ("4K", "1440p", "1080p"))


async def json_download(args):
    global FILMS_DIR, SERIES_DIR, run_ffmpeg
    run_ffmpeg = _ffmpeg_json   # used by Title.download
    kind, tmdb_id = _parse_id(args.download)
    lang = (args.lang or "VF").upper()
    if lang not in LANGS:
        nexus_cli.fail("Langue invalide (VF, VOSTFR ou VOSTA)")
    m = _media(kind, tmdb_id)
    stats = {"ok": 0, "failed": 0, "skipped": 0}
    top = args.quality == "max"
    replace = _to_replace(args.replace, args.dest or (FILMS_DIR if kind == "movie" else SERIES_DIR))
    if kind == "movie":
        if args.dest:
            FILMS_DIR = args.dest
        item = f"{m['title']} ({m['year']})" if m["year"] else m["title"]
        nexus_cli.emit("item_start", name=item, index=1, total=1)
        ref, final = (tmdb_id, None, None), _movie_file(m["title"], m["year"], lang)
        old, how = replace.get("film"), {}
        have = [(p, film_versions(p)) for p in _film_files(m, tmdb_id)] if not old else []
        there = next((p for p, v in have if v[lang]), None)
        other = next((p for p, v in have if v["VF"] or v["VOSTFR"] or v["vo"]), None)
        handled = bool(there)
        if old:
            final, how = _in_place(old)[0], _beating(old)
        if there:
            nexus_cli.emit("item_skipped", name=item, reason="exists", path=there)
            stats["skipped"] += 1
        elif other:
            # The other language is there: this one joins its file (no second film)
            more = [Stream(u, l) for l, u, _ in _purstream(_api(f"/purstream/movie/{tmdb_id}/stream")) if l == "MULTI"]
            joined, why = await add_language(_watch_page(ref), other, lang, m["original_language"], ref, item, more=more, top=top)
            handled = bool(joined or why)
            if joined:
                nexus_cli.emit("item_done", name=item, path=joined, quality=quality(joined))
                stats["ok"] += 1
            elif why:
                nexus_cli.emit("error", message=why, item=item, fatal=False)
                stats["failed"] += 1
            else:
                print(f"{item}: rien n'a les deux langues avec une image aussi bonne, film à part")
        if not handled:
            async def get_movie(part):
                return NO_BETTER if _fine_already(how, top) else await download_title(
                    part, final, lang, ref, m["original_language"], item, both=True, runtime=m.get("runtime"), top=top, **how)
            result = await _download_one(item, final, get_movie, lang, old)
            _drop_lone_subtitles(final)
            stats[result] += 1
    else:
        if args.dest:
            SERIES_DIR = args.dest
        try:
            season_num = int(args.season or 1)
        except ValueError:
            nexus_cli.fail("Saison invalide")
        episodes = get_episodes(tmdb_id, season_num)
        if not episodes:
            nexus_cli.fail("Aucun épisode trouvé pour cette saison")
        series_dir = _series_dir(m["title"], tmdb_id, getattr(args, "folder", None))
        by_num = {e["num"]: e for e in episodes}
        wanted = nexus_cli.parse_selection(args.episodes, list(by_num))
        others = _others(getattr(args, "others", None), SERIES_DIR)
        for i, n in enumerate(wanted, 1):
            ep, item, ref = by_num[n], f"S{season_num:02d}E{n:02d}", (tmdb_id, season_num, n)
            old, told = replace.get(n), lang
            final = _in_place(old)[0] if old else _episode_file(series_dir, lang, season_num, ep)
            # Its files in other languages: the library's, and what this script has just made
            there = others.get(n, [])
            known = {os.path.realpath(p) for p in (old, *(x.path for x in there)) if p}
            there = there + [There(p, l) for l in LANGS for p in [_episode_file(series_dir, l, season_num, ep)]
                             if l != lang and os.path.isfile(p) and os.path.realpath(p) not in known]
            has = None if old else final if os.path.exists(final) else next(
                (x.path for x in there if film_versions(x.path, told=x.told)[lang]), None)
            if has:
                nexus_cli.emit("item_skipped", name=item, reason="exists", path=has)
                stats["skipped"] += 1
                continue
            nexus_cli.emit("item_start", name=item, index=i, total=len(wanted))
            _CURRENT_ITEM["name"] = item
            # One file for all its languages
            path, looked, why = None, True, None
            if old and any(x.goes for x in there):
                path, looked, why = await merge_files(ref, [There(old, lang, True), *(x for x in there if x.goes)], m["original_language"], item, top, series_dir)
            elif there and not old:
                keep = min(there, key=lambda x: bool(SUBS_IN.get(lang)) and not film_versions(x.path, told=x.told)["vo"])      # (only subtitles to find)
                path, why = await _join(ref, keep, lang, m["original_language"], item, top)
            if why:
                nexus_cli.emit("error", message=why, item=item, fatal=False)
                stats["failed"] += 1
                continue
            if path and looked:
                nexus_cli.emit("item_done", name=item, path=path, quality=quality(path), joined=True)
                stats["ok"] += 1
                continue
            if path:
                old, told, final = path, "MULTi", _in_place(path)[0]
            how = _beating(old, told) if old else {}

            async def get_ep(part, ep=ep, final=final, item=item, how=how, ref=ref):
                if _fine_already(how, top):
                    return NO_BETTER
                why = await download_title(part, final, lang, ref, m["original_language"], item, both=True, runtime=ep.get("runtime"),
                                           out=_aired(ep), top=top, **how)
                return f"{why} (sortie le {ep['air_date']})" if why == NOTHING and ep.get("air_date") and not _aired(ep) else why
            result = await _download_one(item, final, get_ep, lang, old, joined=bool(path))
            _drop_lone_subtitles(final)
            stats[result] += 1
    nexus_cli.emit("done", **stats)
    return 0 if stats["failed"] == 0 else 2


def json_main():
    args = nexus_cli.parser("movix.py — mode Nexus").parse_args()
    try:
        if args.site:
            check_site()
            nexus_cli.emit("done")
            return
        use_site()
        if args.search is not None:
            json_search(args.search, args.limit)
            nexus_cli.emit("done")
        elif args.details:
            json_details(args.details)
            nexus_cli.emit("done")
        else:
            sys.exit(asyncio.run(json_download(args)))
    except ValueError as e:
        nexus_cli.fail(str(e))
    finally:
        note_api()       # what Nexus tells the admins (the end of the run is read by Nexus)


# A film movix has (its API answers for it when it works): the check every 6 hours
CHECK_PATH = "/links/movie/155"


def check_site():
    """--site (Nexus, every 6 hours and when an admin pastes a link): where movix is now, and whether
    its API answers through its page."""
    if use_site(refresh=True):
        movix_get(CHECK_PATH)
        note_api()
        PAGE_API.close()
    data = _load_site()
    nexus_cli.emit("site", ok=bool(data.get("ok")), url=data.get("url"), api=data.get("api"), why=data.get("why"))


if __name__ == "__main__" and JSON_MODE:
    json_main()
elif __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n\nAu revoir !")
    except Exception as e:
        print()
        print("\033[91m  X  Erreur fatale :\033[0m", e)
        import traceback
        traceback.print_exc()
