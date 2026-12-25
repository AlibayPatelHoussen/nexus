# -*- coding: utf-8 -*-
#!/usr/bin/env python3
"""
movix.py - Téléchargeur de séries/films pour movix (movix.ninja)
  - Séries → /media/series
  - Films  → /media/films
"""

import asyncio
import atexit
import html
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from urllib.parse import urlencode, urljoin, urlparse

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


def _for_lang(sources, lang):
    """The sources of the asked language, then, for VF only, those that do not say theirs (a French
    site's untold language is its French dub). Never one of the other language."""
    lang = (lang or "VF").upper()
    tagged = [x for x in sources if _lang_of(x.get("name")) == lang]
    return tagged + ([x for x in sources if _lang_of(x.get("name")) is None] if lang == "VF" else [])


def get_purstream_url(tmdb_id, season, episode, lang="vf"):
    data = get_json(f"{MOVIX_API}/purstream/tv/{tmdb_id}/stream", params={
        "season": season,
        "episode": episode,
    })
    if not data:
        return None

    sources = data.get("sources", [])
    if not sources:
        return None

    picked = _for_lang([s for s in sources if isinstance(s, dict) and s.get("url")], lang)
    return picked[0]["url"] if picked else None


def get_sources(tmdb_id, season, episode):
    step(f"Recuperation des sources (TMDB {tmdb_id} S{season}E{episode})...")
    data = get_json(f"{MOVIX_API}/links/tv/{tmdb_id}", params={
        "season": season,
        "episode": episode,
    })
    if not data:
        return []

    sources = []
    if isinstance(data, dict) and data.get("success"):
        for item in data.get("data", []):
            for i, link in enumerate(item.get("links", [])):
                if isinstance(link, str) and link.startswith("http"):
                    domain = link.split("/")[2] if "//" in link else "source"
                    sources.append({"name": f"link_{i}_{domain}", "url": link})
                elif isinstance(link, dict) and link.get("url"):
                    sources.append({"name": link.get("name", f"link_{i}"), "url": link["url"]})

    info(f"{len(sources)} source(s) trouvee(s)")
    return sources

# ── Téléchargement ────────────────────────────────────────────────────────────

def run_ffmpeg(m3u8_url, headers, output_file):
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

async def download_from_embed(embed_url, output_file):
    m3u8_url     = None
    m3u8_headers = {}
    # A player address from the API: Chromium never opens one of the server's network
    if not _public(embed_url) or not re.match(r"https?://", embed_url or "", re.I):
        err(f"Lecteur refusé : {str(embed_url)[:80]}")
        return

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(
            headless=True,  # headless sur serveur
            args=["--disable-blink-features=AutomationControlled"]
        )
        context = await browser.new_context(user_agent=UA, locale="fr-FR")

        async def on_request(request):
            nonlocal m3u8_url, m3u8_headers
            if m3u8_url is not None:
                return
            url = request.url
            skip = [
                "api.movix.", "api.themoviedb.org", "google-analytics",
                "cloudflare", "analytics", "tracker", "beacon",
                ".png", ".jpg", ".svg", ".css", ".woff", ".ico",
                "thumbnail", "poster", "image", "font",
            ]
            if any(s in url for s in skip):
                return
            if any(x in url for x in [".m3u8", ".mp4", "/manifest", "/playlist"]) and _public(url):
                m3u8_url     = url
                m3u8_headers = dict(request.headers)
                ok(f"Flux video intercepte : {url[:80]}")

        context.on("request", on_request)
        page = await context.new_page()

        async def on_new_page(new_page):
            if new_page is page:
                return
            await asyncio.sleep(0.3)
            try:
                await new_page.close()
            except Exception:
                pass

        context.on("page", on_new_page)

        # Nexus copy: every wait ends as soon as the stream is seen (before: 5 s lost on
        # every player, even when the stream came at once); a player that needs a click
        # is clicked again now and then
        async def wait_stream(ms):
            for _ in range(max(1, ms // 250)):
                if m3u8_url:
                    return
                await page.wait_for_timeout(250)

        async def click_center():
            try:
                dims = await page.evaluate("() => ({ w: window.innerWidth, h: window.innerHeight })")
                await page.mouse.click(dims["w"] // 2, dims["h"] // 2)
            except Exception:
                pass

        step(f"Ouverture embed : {embed_url[:80]}")
        try:
            await page.goto(embed_url, wait_until="domcontentloaded", timeout=30000)
        except Exception as e:
            warn(f"Embed injoignable : {e}")
        await wait_stream(3000)

        step("Attente du flux video (max 60s)...")
        for _ in range(6):
            if m3u8_url:
                break
            await click_center()
            await wait_stream(10000)

        if not m3u8_url:
            found = await page.evaluate("""() => {
                for (const v of document.querySelectorAll('video')) {
                    if (v.src && v.src.startsWith('http')) return v.src;
                }
                return null;
            }""")
            if found:
                m3u8_url = found

        await browser.close()

    if m3u8_url:
        dl(f"Fichier : {output_file}")
        sep()
        run_ffmpeg(m3u8_url, m3u8_headers, output_file)
        # Nexus copy: success only if ffmpeg really wrote the file, else try the next source
        return os.path.exists(output_file) and os.path.getsize(output_file) > 0
    else:
        err("Aucun m3u8 trouve pour cet embed.")
        return False


def get_movie_sources(tmdb_id):
    data = get_json(f"{MOVIX_API}/links/movie/{tmdb_id}")
    if not data:
        return []

    sources = []
    if isinstance(data, dict) and data.get("success"):
        for item in data.get("data", []):
            for i, link in enumerate(item.get("links", [])):
                if isinstance(link, str) and link.startswith("http"):
                    domain = link.split("/")[2] if "//" in link else "source"
                    sources.append({"name": f"link_{i}_{domain}", "url": link})
                elif isinstance(link, dict) and link.get("url"):
                    sources.append({"name": link.get("name", f"link_{i}"), "url": link["url"]})

    pdata = get_json(f"{MOVIX_API}/purstream/movie/{tmdb_id}/stream")
    if pdata and isinstance(pdata, dict):
        for s in pdata.get("sources", []):
            url = s.get("url", "")
            if url:
                sources.insert(0, {"name": s.get("name", "purstream"), "url": url})

    return sources


async def download_movie(tmdb_id, title, lang_filter, output_file):
    sources = get_movie_sources(tmdb_id)
    lang_upper = lang_filter.upper()
    ordered = _for_lang(sources, lang_upper)

    for source in ordered:
        step(f"Tentative : {source['name']}...")
        url = source["url"]
        if ".m3u8" in url:
            run_ffmpeg(url, {}, output_file)
            if os.path.exists(output_file) and os.path.getsize(output_file) > 0:
                return
        else:
            success = await download_from_embed(url, output_file)
            if success:
                return

    if lang_upper == "VF":       # movix's own player plays the French dub
        movix_url = f"{MOVIX_SITE}/watch/movie/{tmdb_id}"
        await download_from_embed(movix_url, output_file)


async def download_episode(tmdb_id, season, episode, lang_filter, output_file):
    step(f"Tentative purstream ({lang_filter})...")
    purstream_url = get_purstream_url(
        tmdb_id, season, episode,
        lang="vf" if lang_filter == "VF" else "vostfr"
    )

    if purstream_url:
        if ".m3u8" in purstream_url:
            run_ffmpeg(purstream_url, {}, output_file)
            if os.path.exists(output_file) and os.path.getsize(output_file) > 0:
                return
        else:
            success = await download_from_embed(purstream_url, output_file)
            if success:
                return

    sources = get_sources(tmdb_id, season, episode)
    for source in sources:
        step(f"Tentative : {source['name']}...")
        url = source["url"]
        if ".m3u8" in url:
            run_ffmpeg(url, {}, output_file)
            if os.path.exists(output_file) and os.path.getsize(output_file) > 0:
                return
        else:
            success = await download_from_embed(url, output_file)
            if success:
                return

    if lang_filter.upper() == "VF":       # movix's own player plays the French dub (VOSTFR: vo_with_subtitles)
        movix_url = f"{MOVIX_SITE}/watch/tv/{tmdb_id}/s/{season}/e/{episode}"
        await download_from_embed(movix_url, output_file)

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
        lc = prompt("  Choix (1/2) : ")
        lang = "VOSTFR" if lc == "2" else "VF"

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
                await download_movie(media["id"], media["title"], lang, output)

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

                await download_episode(
                    tmdb_id=media["id"],
                    season=season["num"],
                    episode=ep["num"],
                    lang_filter=lang,
                    output_file=output,
                )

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
            "description": _short(d.get("overview")), "original_language": d.get("original_language")}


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
    return film_files(FILMS_DIR, tmdb_id, [_movie_file(m["title"], m["year"], l) for l in ("VF", "VOSTFR")])


def _vodix_vo(tmdb_id):
    """True when movix's own source (Vodix) has the film with several audio tracks (« MULTi »: the VO
    too), what a VOSTFR download takes when no VOSTFR player is left (vo_with_subtitles)."""
    d = _api(f"/vodix/movie/{tmdb_id}")
    sources = d.get("sources") if isinstance(d, dict) else None
    if not isinstance(sources, list):
        return False
    return any(isinstance(s, dict) and re.search(r"multi|\bvo", str(s.get("language") or ""), re.I) for s in sources)


def json_details(id_):
    kind, tmdb_id = _parse_id(id_)
    m = _media(kind, tmdb_id)
    m.pop("original_language", None)
    if kind == "movie":
        langs = _movie_langs(tmdb_id)
        # One file for both languages: what the film's files there hold
        have = [film_versions(p) for p in _film_files(m, tmdb_id)]
        vodix = langs is not None and (not langs["VOSTFR"] or (not langs["VF"] and bool(have))) and _vodix_vo(tmdb_id)
        nexus_cli.emit("details", id=id_, kind="film", **m, langs=[
            {"lang": l, "downloaded": any(v[l] for v in have),
             # VF from Vodix too when it joins a VOSTFR there
             "available": langs is None or bool(langs[l]) or bool(vodix and (l == "VOSTFR" or any(v["VOSTFR"] for v in have)))}
            for l in ("VF", "VOSTFR")])
        return
    seasons = get_seasons(tmdb_id)
    series_dir = _series_dir(m["title"], tmdb_id)   # also merges a second folder of this series
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=6) as pool:
        eps = list(pool.map(lambda s: get_episodes(tmdb_id, s["num"]), seasons))
        hosted = list(pool.map(lambda s: _season_langs(tmdb_id, s["num"]), seasons))

    def episode(s, e, have):
        langs = _ep_langs(have.get(e["num"]))
        return {"n": e["num"], "label": e["title"], "air_date": e.get("air_date") or None,
                # out = links found in some language, else TMDB says it was broadcast
                "available": bool(langs) or _aired(e), "langs": langs,
                "downloaded": [l for l in ("VF", "VOSTFR") if os.path.exists(_episode_file(series_dir, l, s["num"], e))]}

    out = []
    for s, ep_list, have in zip(seasons, eps, hosted):
        episodes = [episode(s, e, have) for e in ep_list]
        known = [e["langs"] for e in episodes if e["langs"]]
        # Languages of the season: those of its episodes when a source knows them
        langs = [l for l in ("VF", "VOSTFR") if any(l in k for k in known)] if known else ["VF", "VOSTFR"]
        out.append({"id": s["num"], "label": s["name"], "langs": langs, "episodes": episodes})
    nexus_cli.emit("details", id=id_, kind="serie", **m, langs=["VF", "VOSTFR"], seasons=out)


# Nexus copy: sources that say which language each player is in (what movix's own
# player uses). links / purstream do not know the language nor the recent episodes.
LANG_KEYS = {"vf": "VF", "vff": "VF", "vfq": "VF", "truefrench": "VF", "french": "VF", "vostfr": "VOSTFR"}


def _lang_links(obj):
    """{"VF": [urls], "VOSTFR": [urls]} from any answer that lists players under vf / vostfr keys."""
    out = {"VF": [], "VOSTFR": []}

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
    """{episode: {"VF": [...], "VOSTFR": [...]}} from fstream then wiflix (one call each per season)."""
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
            slot = found.setdefault(n, {"VF": [], "VOSTFR": []})
            for lang in slot:
                slot[lang] += [u for u in links[lang] if u not in slot[lang]]
    _SEASON_CACHE[key] = found
    return found


MOVIE_LANG_SOURCES = ("fstream", "wiflix", "swiftflow", "cpasmal")    # players listed under vf / vostfr


def _movie_langs(tmdb_id):
    """{"VF": [...], "VOSTFR": [...]} for a film, or None when no source says it."""
    from concurrent.futures import ThreadPoolExecutor
    found, known = {"VF": [], "VOSTFR": []}, False
    with ThreadPoolExecutor(max_workers=4) as pool:
        answers = list(pool.map(lambda name: _api(f"/{name}/movie/{tmdb_id}"), MOVIE_LANG_SOURCES))
    for d in answers:
        if d is None:
            continue
        links = _lang_links(d)
        known = known or any(links.values())
        for lang in found:
            found[lang] += [u for u in links[lang] if u not in found[lang]]
    return found if known else None


def _ep_langs(info):
    """Languages that really exist for an episode, or None when no source knows it."""
    if not info or not any(info.values()):
        return None
    return [l for l in ("VF", "VOSTFR") if info.get(l)]


async def _try_embeds(urls, output_file):
    """Each player of the right language, until one gives a complete file."""
    # Hosts that gave a stream in tests first; fsvid (Premium) often has none
    order = ("uqload", "vidzy", "voe", "netu")
    rank = lambda u: next((i for i, h in enumerate(order) if h in u), len(order) + ("fsvid" in u))
    for url in sorted(urls, key=rank):
        step(f"Tentative : {url.split('/')[2] if '//' in url else url}...")
        try:
            if ".m3u8" in url:
                run_ffmpeg(url, {}, output_file)
                ok_ = os.path.exists(output_file) and os.path.getsize(output_file) > 0
            else:
                ok_ = await download_from_embed(url, output_file)
        except Exception as e:
            print(f"embed {url[:60]}: {e}")
            ok_ = False
        if ok_:
            return True
    return False


def _aired(ep):
    """TMDB lists announced episodes (« Épisode 3 », date to come): movix has nothing for them yet."""
    date = ep.get("air_date") or ""
    if date:
        return date <= time.strftime("%Y-%m-%d")
    return not re.fullmatch(r"E\d+ - [ÉE]pisode \d+", ep.get("title", ""))


def _movix_missing(path, params=None):
    """True when movix answers 404 « not found » (nothing hosted), not on network errors."""
    return movix_get(path, params)[0] == 404


def _episode_missing(tmdb_id, season, episode):
    p = {"season": season, "episode": episode}
    return _movix_missing(f"/links/tv/{tmdb_id}", p) and _movix_missing(f"/purstream/tv/{tmdb_id}/stream", p)


# Nexus copy: movix's site lays French subtitles from subs.wing.st over its VO players. A VO
# download keeps them in a file next to the video, « Titre.fr.default.srt » (Jellyfin's name:
# shown by itself in Nexus' player and in Jellyfin).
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


def french_subtitles(tmdb_id, season=None, episode=None, duration=None, fetch=None):
    """French subtitles (.srt text) of a film or an episode from subs.wing.st, or None. Among its
    files, the one made for the same cut: its last line ends before the video does, the closest."""
    fetch = fetch or (lambda url, **kw: requests.get(url, headers={"User-Agent": UA}, timeout=30, **kw))
    params = ({"type": "movie", "tmdb": tmdb_id} if season is None
              else {"type": "tv", "tmdb": tmdb_id, "season": season, "episode": episode})
    try:
        listing = fetch(SUBS_API, params=params).json()
    except Exception as e:
        print(f"sous-titres: {e}")
        return None
    entries = listing.get("subtitles") if isinstance(listing, dict) else None
    found = []
    for s in entries if isinstance(entries, list) else []:
        url = s.get("url") if isinstance(s, dict) else None
        if (not isinstance(url, str) or not url.startswith(SUBS_HOST) or s.get("language") != "fr"
                or str(s.get("type") or "srt").lower() != "srt"):
            continue
        try:
            r = fetch(url)
            text = _srt_text(r.content) if r.status_code == 200 and len(r.content) < 4_000_000 else ""
        except Exception as e:
            print(f"sous-titres {url[:60]}: {e}")
            continue
        end = _srt_end(text)
        if end:
            found.append((end, text))
        if len(found) >= 6:
            break
    if not found:
        return None
    if not duration:
        return found[0][1]
    fits = [f for f in found if f[0] <= duration + 30] or found
    return min(fits, key=lambda f: abs(duration - f[0]))[1]


def subtitles_file(video):
    """The French subtitles' file next to a video: shown by itself (« .default »)."""
    return os.path.splitext(video)[0] + ".fr.default.srt"


# ── VOSTFR from the VO (Vodix) ────────────────────────────────────────────────
# Nexus copy, December 2026: many films have no VOSTFR player any more; movix's site plays them in
# VO (« Lecteurs VO/VOSTFR ») with French subtitles over the picture. Its own source, Vodix
# (« MULTi »), has the French and the original audio side by side and French subtitles as text:
# movix's page asks Vodix for the stream (a small calculation the page does by itself), Nexus keeps
# the video with the original audio, and the French subtitles go in a file next to it.

VODIX_API = re.compile(r"/api/vodix/(?:movie|tv)\b")
VODIX_SOURCE = re.compile(r"/e/[A-Za-z0-9_-]+/source(?:$|\?)")
VODIX_HEADERS = {"User-Agent": UA, "Referer": MOVIX_SITE + "/", "Origin": MOVIX_SITE}
FRENCH_AUDIO = {"fr", "fre", "fra"}
ISO_639_2 = {"en": ("eng",), "ja": ("jpn",), "ko": ("kor",), "es": ("spa",), "it": ("ita",), "de": ("ger", "deu"),
             "zh": ("chi", "zho"), "cn": ("chi", "zho"), "pt": ("por",), "ru": ("rus",), "hi": ("hin",),
             "nl": ("dut", "nld"), "sv": ("swe",), "da": ("dan",), "no": ("nor",), "fi": ("fin",), "pl": ("pol",),
             "tr": ("tur",), "th": ("tha",), "ar": ("ara",), "he": ("heb",), "id": ("ind",), "ta": ("tam",),
             "te": ("tel",), "cs": ("cze", "ces"), "el": ("gre", "ell"), "hu": ("hun",), "uk": ("ukr",)}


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
    fr = [a for a in tracks if a.get("URI") and _french(a)]
    return next((a for a in fr if not re.search(r"\bvfq\b|qu[ée]b", a.get("NAME") or "", re.I)), fr[0] if fr else None)


def _vo_audio(tracks, original=None):
    """The original audio among a stream's audio tracks (#EXT-X-MEDIA attributes), or None. Never a
    French one; when the film's language is known, only that one (an English dub of an anime is no VO)."""
    def named_vo(a):
        return re.match(r"\s*(vo|original)\b", (a.get("NAME") or "").lower())
    others = [a for a in tracks if a.get("URI") and not _french(a)]
    if original:
        want = {original.lower(), *ISO_639_2.get(original.lower(), ())}
        return (next((a for a in others if _audio_code(a) in want), None)
                or next((a for a in others if _audio_code(a) in ("", "und") and named_vo(a)), None))
    return next((a for a in others if named_vo(a)), None) or (others[0] if len(others) == 1 else None)


def _lang3(a):
    """ISO 639-2 code of an audio track, for the file (« eng »), « und » when unknown."""
    code = _audio_code(a)
    if len(code) == 3 and code.isalpha():
        return code
    return ISO_639_2.get(code, ("und",))[0]


VIDEO_CODECS = {"hvc1": "hevc", "hev1": "hevc", "avc1": "h264", "avc3": "h264", "av01": "av1", "vp09": "vp9"}


def master_tracks(text, base, original=None):
    """A master playlist's best video and, among its audio tracks, the French and the original one:
    {"video", "width", "height", "codec", "bandwidth", "fr": (url, "fre") | None, "vo": (url, lang3) | None}."""
    lines = [l.strip() for l in text.splitlines()]
    audio, best = {}, None
    for i, line in enumerate(lines):
        if line.startswith("#EXT-X-MEDIA:"):
            a = nexus_cli._hls_attrs(line)
            if a.get("TYPE") == "AUDIO":
                audio.setdefault(a.get("GROUP-ID"), []).append(a)
        elif line.startswith("#EXT-X-STREAM-INF:"):
            a = nexus_cli._hls_attrs(line)
            uri = next((l for l in lines[i + 1:] if l and not l.startswith("#")), None)
            try:
                bw = int(a.get("BANDWIDTH") or 0)
            except ValueError:
                bw = 0
            if uri and (best is None or bw > best[0]):
                best = (bw, uri, a.get("AUDIO"), a)
    if not best:
        return None
    # Only addresses on the playlist's own host, or checked ones: a playlist chooses what ffmpeg reads
    home = urlparse(base).netloc

    def allowed(uri):
        u = urljoin(base, uri or "")
        return bool(uri) and urlparse(u).scheme in ("https",) + (("http",) if _ALLOW_PRIVATE else ()) \
            and (urlparse(u).netloc == home or _stream_ok(u))
    if not allowed(best[1]):
        return None
    group = [a for a in audio.get(best[2], []) if allowed(a.get("URI"))]
    vo, fr = _vo_audio(group, original), _fr_audio(group)
    size = re.fullmatch(r"(\d+)x(\d+)", best[3].get("RESOLUTION") or "")
    codec = next((VIDEO_CODECS[c.strip()[:4]] for c in (best[3].get("CODECS") or "").split(",") if c.strip()[:4] in VIDEO_CODECS), None)
    return {"video": urljoin(base, best[1]), "width": int(size.group(1)) if size else None,
            "height": int(size.group(2)) if size else None, "codec": codec, "bandwidth": best[0],
            "fr": (urljoin(base, fr["URI"]), "fre") if fr else None,
            "vo": (urljoin(base, vo["URI"]), _lang3(vo)) if vo else None}


def vo_tracks(text, base, original=None):
    """(video playlist, original audio playlist, its ISO code) of a master playlist, or None without the VO."""
    t = master_tracks(text, base, original)
    return (t["video"], t["vo"][0], t["vo"][1]) if t and t["vo"] else None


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


def _vodix_fetch(url, **kw):
    if _ALLOW_PRIVATE:
        return requests.get(url, headers=VODIX_HEADERS, timeout=30, **kw)
    return nexus_cli.safe_get(requests, url, schemes=("https",), headers=VODIX_HEADERS, timeout=30, **kw)


def vodix_french_subtitles(master, fetch=None):
    """The French subtitles (SubRip text) Vodix keeps next to a stream, or None. Its list
    (subtitles.json) also has them as pictures (« bitmap ») and forced ones: only full text ones."""
    fetch = fetch or _vodix_fetch
    where = urljoin(master, "subtitles.json")
    try:
        r = fetch(where)
        listing = r.json() if r.status_code == 200 else None
    except Exception as e:
        print(f"vodix sous-titres : {e}")
        return None
    for s in listing if isinstance(listing, list) else []:
        if (not isinstance(s, dict) or not isinstance(s.get("url"), str) or s.get("forced")
                or str(s.get("language") or "").lower()[:2] != "fr"
                or str(s.get("format") or "").lower() not in ("text", "vtt", "webvtt", "srt")):
            continue
        url = urljoin(where, s["url"])
        if urlparse(url).netloc != urlparse(where).netloc and not _stream_ok(url):
            continue
        try:
            r = fetch(url)
            text = _srt_text(r.content) if r.status_code == 200 and len(r.content) < 4_000_000 else ""
        except Exception as e:
            print(f"vodix sous-titres {s['url']}: {e}")
            continue
        srt = vtt_to_srt(text) if "WEBVTT" in text[:20] or re.search(r"\d\d:\d\d\.\d{3}\s*-->", text) else (
            text if _srt_end(text) else None)
        if srt:
            return srt
    return None


async def vodix_streams(watch_url, wait_s=45):
    """The Vodix streams (index.m3u8 addresses) movix's page asks for, in its order; [] without any."""
    found, state = [], {"vodix": None}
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
                    elif r.request.method == "POST" and VODIX_SOURCE.search(r.url):
                        d = await r.json()
                        u = urljoin(r.url, d["url"]) if isinstance(d, dict) and isinstance(d.get("url"), str) else ""
                        if ".m3u8" in u and _stream_ok(u) and u not in found:
                            found.append(u)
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
        finally:
            await browser.close()
    return found


def _written(path):
    return os.path.exists(path) and os.path.getsize(path) > 0


async def vo_with_subtitles(watch_url, part, subs_path, original=None, query=(), item="", fetch=None, keep_french=False):
    """VOSTFR without a VOSTFR player: the video with its original audio (Vodix) into `part`, the
    French subtitles into subs_path. None when both are written, else why not (shown in Nexus).
    keep_french (films): the French audio kept too, after the original one (one file for both: a VF
    asked later is already there), its subtitles then not shown by themselves (« .fr.srt »)."""
    fetch = fetch or _vodix_fetch
    reason = "Pas de VOSTFR sur movix, ni de VO avec des sous-titres français"
    for master in await vodix_streams(watch_url):
        try:
            r = fetch(master)
            t = master_tracks(r.text, r.url, original) if r.status_code == 200 else None
        except Exception as e:
            print(f"vodix {master[:60]}: {e}")
            continue
        if not t or not t["vo"]:
            continue
        video, (audio, lang3) = t["video"], t["vo"]
        both = keep_french and t["fr"]
        srt = vodix_french_subtitles(master, fetch)
        if not srt:                      # subs.wing.st's, the ones movix lays over its VO players
            try:
                v = fetch(video).text
                duration = sum(float(l[8:].split(",")[0]) for l in v.splitlines() if l.startswith("#EXTINF:"))
            except Exception:
                duration = None
            srt = french_subtitles(*query, duration=duration) if query else None
        if not srt:
            reason = "VO sur movix, mais sans sous-titres français"
            continue
        step(f"VO ({lang3}){' + VF' if both else ''} + sous-titres français : {master.split('/')[2]}")
        headers = "".join(f"{k}: {v}\r\n" for k, v in VODIX_HEADERS.items())
        if both:
            more, args = [audio, t["fr"][0]], ["-map", "0:v:0", *_audio_args([(1, 0, lang3), (2, 0, "fre")])]
        else:
            more, args = [audio], ["-map", "0:v:0", "-map", "1:a:0", "-metadata:s:a:0", f"language={lang3}"]
        if nexus_cli.ffmpeg_download(video, part, item, headers, more_inputs=more, output_args=args):
            with open(plain_subtitles(subs_path) if both else subs_path, "w", encoding="utf-8") as f:
                f.write(srt)
            return None
        try:
            os.remove(part)
        except OSError:
            pass
        reason = None                    # the stream failed: « Aucune source… »
    return reason


# ── One file per film: the French and the original sound together ─────────────
# Nexus copy, December 2026: a film asked in VF when its VOSTFR is there (or the other way round)
# does not become a second film in the library. The sound missing joins the file there, like a
# « MULTi » release (the player's « Langue » switches; the subtitles show with the original sound
# only). Vodix, movix's own source, has both sounds of one video: when the file there is that video
# (same picture, same length), only the sound missing is downloaded (a few hundred MB) and put in;
# otherwise the film is taken again from Vodix with both sounds, in its place. Same path either way:
# the same film in Nexus, its progress kept.

FILM_EXTS = (".mp4", ".mkv", ".m4v", ".mov", ".avi", ".webm")
SUB_EXTS = (".srt", ".vtt", ".ass", ".ssa")
FRENCH_WORDS = {"fr", "fre", "fra", "french", "francais", "français", "vf", "vff", "vostfr"}


def plain_subtitles(path):
    """« Film.fr.default.srt » → « Film.fr.srt »: with both sounds, French subtitles are not shown by
    themselves (the player shows them with the original sound, Jellyfin as its settings say)."""
    return re.sub(r"\.default(\.[a-z]+)$", r"\1", path)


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
    None], "fr_subs"}; None when it cannot read it."""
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
            "fr_subs": any(s.get("codec_type") == "subtitle" and lang(s) == "fre"
                           and not (s.get("disposition") or {}).get("forced") for s in streams)}


def french_sidecars(video):
    """French subtitle files next to a video (« Film.fr.srt », « Film.fr.default.srt »…), not forced ones."""
    d, base = os.path.dirname(video), os.path.splitext(os.path.basename(video))[0]
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return []
    out = []
    for n in names:
        if n.startswith(base + ".") and n.lower().endswith(SUB_EXTS):
            parts = n[len(base) + 1:].lower().split(".")[:-1]
            if FRENCH_WORDS & set(parts) and "forced" not in parts:
                out.append(os.path.join(d, n))
    return out


def film_versions(path, info=None):
    """What a film file holds: {"VF": a French sound, "VOSTFR": the original sound with French
    subtitles, "vo": the original sound}. From its sound tracks' languages, else from the language
    the download asked (hint), else from its name (« VF/ », « - VOSTFR »…): French by default."""
    info = info if info is not None else (probe_film(path) or {})
    words = set(re.findall(r"[a-z]+", "/".join(path.lower().replace("\\", "/").split("/")[-2:])))
    asked = _film_hint(path)[1]
    burned = "vostfr" in words or asked == "VOSTFR"         # a VOSTFR player's video: the subtitles are in the picture
    audio = info.get("audio") or []
    known = [a for a in audio if a]
    if known:
        fr, vo = "fre" in known, any(a != "fre" for a in known)
    elif "multi" in words and len(audio) > 1:
        fr = vo = True
    else:
        vo = burned
        fr = not vo
    subs = bool(french_sidecars(path)) or bool(info.get("fr_subs")) or (burned and not known)
    return {"VF": fr, "VOSTFR": vo and subs, "vo": vo}


def _same_video(info, t, duration):
    """The file there is this stream's video (same picture, same length): only its sound is missing."""
    return bool(info and t.get("width") and info.get("width") == t["width"] and info.get("height") == t["height"]
                and (not t.get("codec") or info.get("codec") == t["codec"])
                and info.get("duration") and duration and abs(info["duration"] - duration) <= 2)


def _playlist_duration(url, fetch):
    try:
        return sum(float(l[8:].split(",")[0]) for l in fetch(url).text.splitlines() if l.startswith("#EXTINF:")) or None
    except Exception:
        return None


def _room(path, need):
    try:
        return shutil.disk_usage(os.path.dirname(path) or ".").free > need + 512 * 1024 * 1024
    except OSError:
        return True


def _remove(*paths):
    for p in paths:
        try:
            os.remove(p)
        except OSError:
            pass


async def add_language(watch_url, existing, lang, original=None, query=(), item="", fetch=None):
    """The language asked (VF or VOSTFR) added to the film file there, which has the other one.
    (path of the film, None) when done, (None, why not) when it could not be, (None, None) when Vodix
    has nothing for this film (it is downloaded apart then, as before)."""
    fetch = fetch or _vodix_fetch
    info = probe_film(existing) or {}
    have = film_versions(existing, info)
    want_vo = lang == "VOSTFR"
    orig3 = _iso3(original) or "und"
    streams = []
    for master in await vodix_streams(watch_url):
        try:
            r = fetch(master)
            t = master_tracks(r.text, r.url, original) if r.status_code == 200 else None
        except Exception as e:
            print(f"vodix {master[:60]}: {e}")
            continue
        if t:
            t["master"], t["duration"] = master, _playlist_duration(t["video"], fetch)
            t["same"] = _same_video(info, t, t["duration"])
            streams.append(t)

    if want_vo and have["vo"]:
        # The original sound is there, only French subtitles are missing: Vodix's when the file is its
        # video, else subs.wing.st's for the file's length
        srt = next((x for x in (vodix_french_subtitles(t["master"], fetch) for t in streams if t["same"]) if x), None) \
            or (french_subtitles(*query, duration=info.get("duration")) if query else None)
        if not srt:
            return None, "La VO est là, mais pas de sous-titres français pour elle"
        with open(plain_subtitles(subtitles_file(existing)) if have["VF"] else subtitles_file(existing), "w", encoding="utf-8") as f:
            f.write(srt)
        return existing, None

    headers = "".join(f"{k}: {v}\r\n" for k, v in VODIX_HEADERS.items())
    # Same file name, so the same film in Nexus (its progress): an .mkv (OxTorrent) stays one
    ext = os.path.splitext(existing)[1].lower()
    final = existing if ext in (".mp4", ".m4v", ".mov", ".mkv") else os.path.splitext(existing)[0] + ".mp4"
    fmt = "matroska" if ext == ".mkv" else "mp4"
    part = str(nexus_cli.part_path(final))
    reason = None
    for t in streams:
        if not t["vo"] or not t["fr"]:              # both sounds of one video, or nothing to join
            continue
        srt = None
        if want_vo or (have["VOSTFR"] and not t["same"]):     # subtitles made for this video
            srt = vodix_french_subtitles(t["master"], fetch) or (
                french_subtitles(*query, duration=t["duration"]) if query else None)
            if not srt:
                reason = "VO sur movix, mais sans sous-titres français"
                continue
        host = t["master"].split("/")[2]
        if t["same"]:
            # Only the sound missing: downloaded apart, then put in the file with the sound there
            url, lang3 = t["vo"] if want_vo else t["fr"]
            if not _room(final, os.path.getsize(existing)):
                return None, "Pas assez de place sur le disque pour ajouter la langue au film"
            step(f"{'VO' if want_vo else 'VF'} ajoutée au film déjà là : {host}")
            sound = str(nexus_cli.part_path(os.path.splitext(final)[0] + f".{lang3}.m4a"))
            done = nexus_cli.ffmpeg_download(url, sound, item, headers)
            if done:
                own = [(0, i, a or (orig3 if have["vo"] else "fre")) for i, a in enumerate(info.get("audio") or [])]
                done = nexus_cli.ffmpeg_download(existing, part, item, None, more_inputs=[sound], fmt=fmt,
                                                 output_args=["-map", "0:v:0", *_audio_args([(1, 0, lang3), *own])])
            _remove(sound)
        else:
            # Another video: the film again from Vodix with both sounds, in place of the file there
            if t["bandwidth"] and t["duration"] and not _room(final, t["bandwidth"] / 8 * t["duration"]):
                return None, "Pas assez de place sur le disque pour reprendre le film avec les deux langues"
            step(f"Film repris depuis Vodix avec la VF et la VO : {host}")
            asked, other = (t["vo"], t["fr"]) if want_vo else (t["fr"], t["vo"])
            done = nexus_cli.ffmpeg_download(t["video"], part, item, headers, more_inputs=[asked[0], other[0]], fmt=fmt,
                                             output_args=["-map", "0:v:0", *_audio_args([(1, 0, asked[1]), (2, 0, other[1])])])
        if not done:
            _remove(part)
            reason = "Vodix a cessé de répondre pendant le téléchargement"
            continue
        os.replace(part, final)
        if final != existing:
            _remove(existing, os.path.join(os.path.dirname(existing), f".{os.path.basename(existing)}.nexus.json"))
        subs = plain_subtitles(subtitles_file(final))
        if srt:
            with open(subs, "w", encoding="utf-8") as f:
                f.write(srt)
        for old in french_sidecars(final):          # with the French sound, none shown by themselves
            if old != subs:
                if os.path.exists(subs):
                    _remove(old)
                else:
                    os.replace(old, subs)
        return final, None
    return None, reason


_CURRENT_ITEM = {"name": ""}


def _ffmpeg_json(m3u8_url, headers, output_file):
    """Replaces run_ffmpeg() in --json mode: the HLS segments are fetched several at a
    time (ffmpeg alone reads them one by one: films took hours); plain ffmpeg for
    what that cannot take (direct MP4, live…) or when it fails."""
    ua = headers.get("user-agent", UA)
    ref = headers.get("referer", "")
    origin = headers.get("origin", "")
    item = _CURRENT_ITEM["name"]
    # The stream an API answer or a player page gave: never an address of the server's network
    if not _public(m3u8_url) or not re.match(r"https?://", m3u8_url or "", re.I):
        nexus_cli.emit("error", message="Adresse du flux refusée", item=item, fatal=False)
        return
    http_headers = {"User-Agent": ua, **({"Referer": ref} if ref else {}), **({"Origin": origin} if origin else {})}
    fast = nexus_cli.hls_download(m3u8_url, output_file, item, http_headers)
    if fast:
        return
    if fast is False:
        print("hls: parallel download failed, plain ffmpeg")
    hdr = f"User-Agent: {ua}\r\n" + (f"Referer: {ref}\r\n" if ref else "") + (f"Origin: {origin}\r\n" if origin else "")
    if not nexus_cli.ffmpeg_download(m3u8_url, output_file, item, hdr):
        # A failed source must not leave a half file that would look finished
        try:
            os.remove(output_file)
        except OSError:
            pass


def _drop_lone_subtitles(final):
    """Subtitles written for a video that did not end up there (its file failed at the last step)."""
    if not os.path.exists(final):
        _remove(subtitles_file(final), plain_subtitles(subtitles_file(final)))


async def _download_one(item, final, coro_factory, lang=None):
    if os.path.exists(final):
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
        nexus_cli.emit("item_done", name=item, path=final)
        return "ok"
    nexus_cli.emit("error", message=reason if isinstance(reason, str) else
                   (f"Aucune source en {lang} n'a fonctionné" if lang else "Aucune source n'a fonctionné"),
                   item=item, fatal=False)
    return "failed"


async def json_download(args):
    global FILMS_DIR, SERIES_DIR, run_ffmpeg
    run_ffmpeg = _ffmpeg_json   # used by download_movie / download_episode / download_from_embed
    kind, tmdb_id = _parse_id(args.download)
    lang = (args.lang or "VF").upper()
    if lang not in ("VF", "VOSTFR"):
        nexus_cli.fail("Langue invalide (VF ou VOSTFR)")
    m = _media(kind, tmdb_id)
    stats = {"ok": 0, "failed": 0, "skipped": 0}
    if kind == "movie":
        if args.dest:
            FILMS_DIR = args.dest
        item = f"{m['title']} ({m['year']})" if m["year"] else m["title"]
        nexus_cli.emit("item_start", name=item, index=1, total=1)
        langs = _movie_langs(tmdb_id)
        final = _movie_file(m["title"], m["year"], lang)
        none_here = langs is not None and not langs[lang]
        have = [(p, film_versions(p)) for p in _film_files(m, tmdb_id)]
        there = next((p for p, v in have if v[lang]), None)
        other = next((p for p, v in have if v["VF"] or v["VOSTFR"] or v["vo"]), None)
        handled = bool(there)
        if there:
            nexus_cli.emit("item_skipped", name=item, reason="exists", path=there)
            stats["skipped"] += 1
        elif other:
            # The other language is there: this one joins its file (no second film)
            joined, why = await add_language(f"{MOVIX_SITE}/watch/movie/{tmdb_id}", other, lang, m["original_language"],
                                             (tmdb_id, None, None), item)
            handled = bool(joined or why)
            if joined:
                nexus_cli.emit("item_done", name=item, path=joined)
                stats["ok"] += 1
            elif why:
                nexus_cli.emit("error", message=why, item=item, fatal=False)
                stats["failed"] += 1
            else:
                print(f"{item}: Vodix n'a pas les deux langues, film à part")
        if handled:
            pass
        elif none_here and lang == "VF" and not os.path.exists(final):
            other = [l for l in langs if langs[l]]
            nexus_cli.emit("error", message=f"Pas disponible en {lang} sur movix (seulement {', '.join(other)})",
                           item=item, fatal=False)
            stats["failed"] += 1
        else:
            async def get_movie(part, urls=list((langs or {}).get(lang) or [])):
                if urls and await _try_embeds(urls, part):
                    return
                if not none_here:
                    await download_movie(tmdb_id, m["title"], lang, part)
                if lang == "VOSTFR" and not _written(part):     # the VO with French subtitles (and the VF: one file)
                    return await vo_with_subtitles(f"{MOVIX_SITE}/watch/movie/{tmdb_id}", part, subtitles_file(final),
                                                   m["original_language"], (tmdb_id, None, None), item, keep_french=True)
            result = await _download_one(item, final, get_movie, lang)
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
        for i, n in enumerate(wanted, 1):
            ep = by_num[n]
            item = f"S{season_num:02d}E{n:02d}"
            final = _episode_file(series_dir, lang, season_num, ep)
            if not os.path.exists(final):
                nexus_cli.emit("item_start", name=item, index=i, total=len(wanted))
                hosted = _season_langs(tmdb_id, season_num).get(n) or {}
                langs = _ep_langs(hosted)
                if langs and lang not in langs and lang == "VF":
                    nexus_cli.emit("error", message=f"Pas disponible en {lang} sur movix (seulement {', '.join(langs)})",
                                   item=item, fatal=False)
                    stats["failed"] += 1
                    continue
                if not langs and _episode_missing(tmdb_id, season_num, n):
                    # No need to wait 60 s for the web player: movix has no link at all
                    when = f" (sortie le {ep['air_date']})" if ep.get("air_date") and not _aired(ep) else ""
                    nexus_cli.emit("error", message=f"Épisode pas encore disponible sur movix{when}", item=item, fatal=False)
                    stats["failed"] += 1
                    continue
            else:
                hosted = {}

            async def get_ep(part, ep=ep, final=final, urls=list(hosted.get(lang) or []),
                             none_here=bool(hosted and _ep_langs(hosted) and lang not in _ep_langs(hosted))):
                # Players of the asked language first (fstream / wiflix), then the original sources
                if urls and await _try_embeds(urls, part):
                    return
                if not none_here:
                    await download_episode(tmdb_id=tmdb_id, season=season_num, episode=ep["num"], lang_filter=lang, output_file=part)
                if lang == "VOSTFR" and not _written(part):     # the VO with French subtitles
                    return await vo_with_subtitles(f"{MOVIX_SITE}/watch/tv/{tmdb_id}/s/{season_num}/e/{ep['num']}", part,
                                                   subtitles_file(final), m["original_language"],
                                                   (tmdb_id, season_num, ep["num"]), item)
            result = await _download_one(item, final, get_ep, lang)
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
