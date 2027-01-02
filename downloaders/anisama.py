#!/usr/bin/env python3
"""
anisama.py — CLI tout-en-un pour anime-sama (anime-sama.tv depuis le 13/12/2026)
  • Streaming anime  (VF / VOSTFR) via mpv
  • Téléchargement scans / manhwa / webtoon

Dépendances : pip install requests beautifulsoup4
Optionnel    : mpv, yt-dlp
"""

import html
import re
import sys
import json
import time
import subprocess
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed

# Nexus: --json mode (no menu, JSON Lines on stdout). Must run before the
# domain lookup below, which prints.
import nexus_cli
JSON_MODE = nexus_cli.early_json()

# ── Couleurs ANSI ────────────────────────────────────────────────────────────
R  = "\033[0m"
B  = "\033[1m"
DIM= "\033[2m"
CY = "\033[96m"
GR = "\033[92m"
YE = "\033[93m"
RE = "\033[91m"
BL = "\033[94m"
MA = "\033[95m"

def c(text, *styles):
    return "".join(styles) + str(text) + R

def sep(char="─", width=54):
    return c(char * width, DIM)

def header(text):
    print()
    print(c("  " + text, B, CY))
    print(sep())

def ok(text):    print(c("  ✅ " + text, GR))
def skip(text):  print(c("  ✓  " + text, DIM))
def err(text):   print(c("  ✗  " + text, RE))
def warn(text):  print(c("  ⚠  " + text, YE))
def info(text):  print(c("  •  " + text, BL))
def dl(text):    print(c("  ⬇  " + text, CY))


import requests
from bs4 import BeautifulSoup

# ── Config ────────────────────────────────────────────────────────────────────

PIVOT_URL    = "https://anime-sama.to"
FALLBACK_URL = "https://anime-sama.tv"

# ── Dossiers serveur ──────────────────────────────────────────────────────────
ANIME_DL_DIR = Path("/media/animes")
DOWNLOAD_DIR = Path("/media/scans")
ANIME_DL_DIR.mkdir(parents=True, exist_ok=True)
DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/123.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
}

SESSION = requests.Session()
SESSION.headers.update(HEADERS)


def _host(url: str) -> str:
    m = re.match(r"https?://(?:www\.)?([^/:?#]+)", url or "")
    return m.group(1).lower() if m else ""


def _domain_works(base: str) -> bool:
    """Nexus copy: the domain announced by the pivot page can be dead (404), or moved: its
    catalogue then sends to another site or to its « transfert » page (anime-sama.to → .tv,
    13/12/2026), which answers 200 but holds no catalogue."""
    try:
        r = SESSION.get(f"{base}/catalogue/", timeout=10, headers={"Referer": base + "/"})
        return r.status_code < 400 and _host(r.url) == _host(base) and "/transfert" not in r.url
    except Exception:
        return False


def _announced_domains(page_url: str, html: str) -> list:
    """The anime-sama addresses a pivot / transfer page points to: where it sent us, its links,
    then the ones its scripts name (« var TV = 'https://anime-sama.tv' »)."""
    found = []
    def add(url):
        base = "https://" + _host(url)
        if _host(url).startswith("anime-sama.") and base not in found:
            found.append(base)
    if page_url:
        add(page_url)
    soup = BeautifulSoup(html or "", "html.parser")
    for a in soup.find_all("a", href=True):
        if re.match(r"https://(?:www\.)?anime-sama\.\w+/?$", a["href"]):
            add(a["href"])
    for m in re.finditer(r"https://(?:www\.)?anime-sama\.[a-z]{2,10}\b", html or ""):
        add(m.group(0))
    return found


def resolve_base_url() -> str:
    try:
        r = SESSION.get(PIVOT_URL, timeout=10)
        for base in _announced_domains(r.url, r.text):
            if base != PIVOT_URL and _domain_works(base):
                print(c(f"  Domaine : {base}", DIM))
                return base
        if _domain_works(PIVOT_URL):
            print(c(f"  Domaine : {PIVOT_URL}", DIM))
            return PIVOT_URL
    except Exception:
        pass
    print(c(f"  Fallback : {FALLBACK_URL}", DIM))
    return FALLBACK_URL


BASE_URL   = resolve_base_url()
CATALOGUE  = f"{BASE_URL}/catalogue"
SEARCH_API = f"{BASE_URL}/template-fonction/fetch/fetch_catalogue.php"
SESSION.headers["Referer"] = BASE_URL

# Nexus copy: the catalogue lives in data/ (not versioned, the script updates
# it), first taken from the original script folder when it exists
CATALOGUE_FILE = Path(__file__).resolve().parent / "data" / "catalogue.json"
if not CATALOGUE_FILE.exists():
    CATALOGUE_FILE.parent.mkdir(parents=True, exist_ok=True)
    _original = Path("/media/scripts/catalogue.json")
    if _original.exists():
        import shutil as _shutil
        _shutil.copyfile(_original, CATALOGUE_FILE)
_catalogue_cache = None

# ── Helpers partagés ──────────────────────────────────────────────────────────

def _own_referer(url, kwargs):
    """Nexus copy: each site expects its own address as Referer (403 otherwise)."""
    m = re.match(r"https?://[^/]+", url)
    if m:
        headers = dict(kwargs.get("headers") or {})
        headers.setdefault("Referer", m.group(0) + "/")
        kwargs["headers"] = headers
    return kwargs


def get(url, silent_404=False, **kwargs):
    kwargs = _own_referer(url, kwargs)
    for attempt in range(3):
        try:
            r = SESSION.get(url, timeout=20, **kwargs)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            if attempt == 2:
                if not silent_404:
                    print(f"\n[ERREUR] {url}\n  → {e}")
                return None
            time.sleep(1.5)


def page_rgb(img):
    """A scan page as plain 8-bit RGB, whatever it was saved as (Nexus).
    Pillow's own convert("RGB") clips 16-bit greyscale pages (I;16, some PNG scans) instead of
    scaling them: everything above 255 of 65535 turns white, only the darkest lines stay — a
    page that looks like a faint outline. Transparent pages are laid on white, like paper."""
    from PIL import Image as PILImage
    if img.mode in ("I;16", "I;16L", "I;16B", "I;16N", "I", "F"):
        low, high = img.getextrema()
        # 16-bit pages use the whole range; a page that fits in 8 bits is kept as it is
        scale = 255.0 / 65535.0 if high > 255 else 1.0
        if img.mode == "F" and high <= 1.0:
            scale = 255.0
        return img.point(lambda v: v * scale).convert("L").convert("RGB")
    if img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        paper = PILImage.new("RGB", rgba.size, (255, 255, 255))
        paper.paste(rgba, mask=rgba.getchannel("A"))
        return paper
    return img.convert("RGB")


def slugify(text: str) -> str:
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '', text)
    # Never « . » or « .. » (the library's folder or its parent) nor a hidden name: a site chose the title
    text = re.sub(r'\s+', ' ', text).strip().lstrip(".").strip()
    return text if text.strip(".") else "Sans titre"


def choose_one(items, label_fn, prompt="Choix"):
    if not items:
        print("  Aucun résultat.")
        sys.exit(0)
    for i, item in enumerate(items, 1):
        print(f"  {i:>3}. {label_fn(item)}")
    while True:
        try:
            idx = int(input(f"\n{prompt} (1-{len(items)}): ").strip())
            if 1 <= idx <= len(items):
                return items[idx - 1]
        except (ValueError, KeyboardInterrupt):
            pass
        print(f"  Entrez un nombre entre 1 et {len(items)}.")


def choose_multi(items, label_fn, prompt="Chapitres"):
    if not items:
        print("  Aucun résultat.")
        sys.exit(0)
    for i, item in enumerate(items, 1):
        print(f"  {i:>3}. {label_fn(item)}")
    print(f"\n  Exemples : '1'  '3-7'  '1,4,6'  'all'")
    while True:
        try:
            raw = input(f"{prompt} : ").strip().lower()
            if raw == "all":
                return items
            selected = set()
            for part in raw.split(","):
                part = part.strip()
                if "-" in part:
                    a, b = part.split("-", 1)
                    selected.update(range(int(a) - 1, int(b)))
                else:
                    selected.add(int(part) - 1)
            return [items[i] for i in sorted(selected) if 0 <= i < len(items)]
        except (ValueError, KeyboardInterrupt):
            pass
        print("  Format invalide. Exemples : '1-5', '1,3', 'all'")


# ── Catalogue local ───────────────────────────────────────────────────────────

def _load_catalogue() -> list:
    global _catalogue_cache
    if _catalogue_cache is not None:
        return _catalogue_cache
    if CATALOGUE_FILE.exists():
        try:
            _catalogue_cache = json.loads(CATALOGUE_FILE.read_text(encoding="utf-8"))
            return _catalogue_cache
        except Exception:
            pass
    return []


def build_catalogue(force=False):
    if CATALOGUE_FILE.exists() and not force:
        data = _load_catalogue()
        if data:
            print(c(f"  Catalogue : {len(data)} titres", DIM))
            return data

    CAT_BASE = BASE_URL
    CAT_URL  = f"{CAT_BASE}/catalogue"

    r0 = get(CAT_URL)
    if not r0:
        return []
    soup0 = BeautifulSoup(r0.text, "html.parser")

    page_nums = [int(m) for m in re.findall(r"[?&]page=(\d+)", r0.text)]
    max_page  = max(page_nums) if page_nums else 43
    print(f"  Construction du catalogue ({max_page} pages)...")

    results = {}

    def extract_page(soup):
        for a in soup.find_all("a", href=True):
            href = a["href"]
            m = re.search(r"/catalogue/([^/?#]+)/?$", href)
            if not m:
                continue
            slug = m.group(1)
            if slug in results:
                continue
            img = a.find("img")
            if not img:
                continue
            title = img.get("alt", "").strip()
            if not title:
                h2 = a.find("h2")
                title = h2.get_text(strip=True) if h2 else slug.replace("-", " ").title()
            url = (href if href.startswith("http") else CAT_BASE + href).rstrip("/")
            results[slug] = {"title": title, "url": url, "slug": slug}

    extract_page(soup0)

    for page in range(2, max_page + 1):
        pr = get(CAT_URL, params={"page": page})
        if not pr:
            continue
        extract_page(BeautifulSoup(pr.text, "html.parser"))
        print(f"  Page {page}/{max_page}  ({len(results)} total)", end="\r", flush=True)

    data = sorted(results.values(), key=lambda x: x["title"].lower())
    print(f"\n  {len(data)} titres sauvegardes -> {CATALOGUE_FILE.name}")
    CATALOGUE_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    global _catalogue_cache
    _catalogue_cache = data
    return data


def _fuzzy_match(query: str, title: str) -> int:
    q = query.lower().strip()
    t = title.lower().strip()
    if q == t or nexus_cli.norm_title(q) == nexus_cli.norm_title(t) != "":      # « kon » is « K-ON! »
        return 1000
    if t.startswith(q):
        return 900
    if q in t:
        return 800
    words = [w for w in q.split() if w]
    if not words:
        return 0
    min_len = 2 if len(q) <= 4 else 3
    sig_words = [w for w in words if len(w) > min_len]
    if sig_words and all(w in t for w in sig_words):
        if q.replace(" ", "") in t.replace(" ", ""):
            return 750
        return 600
    if all(w in t for w in words):
        return 400
    if sig_words:
        matches = sum(1 for w in sig_words if w in t)
        ratio = matches / len(sig_words)
        if ratio >= 0.8:
            return int(200 * ratio)
    return 0


def search(query: str) -> list:
    catalogue = _load_catalogue()
    if catalogue:
        scored = []
        for item in catalogue:
            score = _fuzzy_match(query, item["title"])
            if score == 0:
                score = _fuzzy_match(query, item["slug"].replace("-", " "))
            if score > 0:
                scored.append((score, item))
        min_score = 200 if len(query.split()) > 1 else 100
        scored = [(s, i) for s, i in scored if s >= min_score]
        scored.sort(key=lambda x: x[0], reverse=True)
        results = []
        for _, item in scored[:20]:
            url = item["url"]
            url = re.sub(r"https?://[^/]+", BASE_URL, url)
            results.append({"title": item["title"], "url": url})
        return results

    try:
        r = SESSION.get(SEARCH_API, params={"query": query}, timeout=10)
        data = r.json()
        results = []
        for item in data:
            title = item.get("title") or item.get("name") or ""
            url   = item.get("url")  or item.get("link") or ""
            if title and url:
                if not url.startswith("http"):
                    url = BASE_URL + url
                results.append({"title": title, "url": url.rstrip("/")})
        if results:
            return results
    except Exception:
        pass

    r = get(CATALOGUE, params={"search": query})
    if not r:
        return []
    soup = BeautifulSoup(r.text, "html.parser")
    results, seen = [], set()
    for a in soup.select("a[href*='/catalogue/']"):
        href  = a["href"]
        title = a.get("title", "").strip()
        q_norm = query.strip().lower()
        q_words = q_norm.split()
        if re.match(r".*/catalogue/([^/]+)/?$", href) and title:
            if not all(w in title.lower() + href.lower() for w in q_words):
                continue
            url = (href if href.startswith("http") else BASE_URL + href).rstrip("/")
            if url not in seen:
                seen.add(url)
                results.append({"title": title or href, "url": url})
    return results


def get_title_page(anime_url: str):
    r = get(anime_url)
    return BeautifulSoup(r.text, "html.parser") if r else None


# ── Anime streaming ───────────────────────────────────────────────────────────

def _check_url_exists(url: str) -> bool:
    try:
        r = SESSION.head(url, timeout=6, allow_redirects=True, **_own_referer(url, {}))
        return r.status_code < 400
    except Exception:
        return False


def get_seasons(soup, anime_url: str) -> list:
    slug_match = re.search(r"/catalogue/([^/]+)/?$", anime_url.rstrip("/"))
    if not slug_match:
        return []
    slug = slug_match.group(1)
    season_domain = BASE_URL
    base = f"{season_domain}/catalogue/{slug}"

    segments = (
        [f"saison{i}" for i in range(1, 25)] +
        ["film"] +
        [f"film{i}" for i in range(1, 10)] +
        ["oav", "oav1", "oav2", "speciaux", "special", "specials"]
    )
    langs = ["vostfr", "vf"]

    candidates = [
        {"label": f"{seg.capitalize()} — {lang.upper()}",
         "url":   f"{base}/{seg}/{lang}/"}
        for seg in segments for lang in langs
    ]

    print(f"  Sondage de {len(candidates)} URLs possibles...", end="\r")

    valid = []
    with ThreadPoolExecutor(max_workers=16) as pool:
        futs = {pool.submit(_check_url_exists, c["url"]): c for c in candidates}
        for fut in as_completed(futs):
            if fut.result():
                valid.append(futs[fut])

    valid.sort(key=lambda s: s["url"])
    print(f"  {len(valid)} saison(s) trouvee(s).               ")
    return valid


EMBED_DOMAINS = (
    "sibnet", "sendvid", "vidmoly", "myvi", "dailymotion",
    "okru", "ok.ru", "vk.com", "streamtape", "yourupload",
    "vidbam", "vidoza", "voe.sx", "upstream", "doodstream",
    "filemoon", "vidplay", "mp4upload",
    "ansembed", "embed4me", "smoothpre", "movearnpre",
)

def _is_embed_url(url: str) -> bool:
    url = url.lower()
    if not url.startswith("http"):
        return False
    if len(url) < 20:
        return False
    if re.match(r"https?://[^/]+/?$", url):
        return False
    if any(d in url for d in EMBED_DOMAINS):
        return True
    if re.search(r"/(embed|player|watch|video|stream)[/-]", url):
        return True
    return False


# Since 12/11/2026 the season page holds « lien:<id> » instead of the players' addresses
# (var eps1 = ["lien:109343", …]); the address is asked when the episode is watched (resolve_lien)
LIEN_RE = re.compile(r"^lien:\d+$")


def _page_links(html: str):
    """The season page's token (epsJeton) and players' hosts per link id (epsMeta: {"109343": ["ansembed.net"]})."""
    m = re.search(r'var\s+epsJeton\s*=\s*["\']([^"\']+)["\']', html or "")
    jeton = m.group(1) if m else ""
    meta = {}
    m = re.search(r"var\s+epsMeta\s*=\s*(\{.*?\})\s*;", html or "", re.DOTALL)
    if m:
        try:
            meta = json.loads(m.group(1))
        except Exception:
            meta = {}
    return jeton, meta


def _parse_episodes_js(js_text: str, meta: dict = None) -> list:
    import ast as _ast
    meta = meta or {}
    candidates = []
    for m in re.finditer(r'var\s+(\w+)\s*=\s*(\[.*?\])\s*;', js_text, re.DOTALL):
        var_name = m.group(1).lower()
        if not re.search(r'eps|episode|lecteur|lect\d', var_name):
            continue
        raw = m.group(2)
        urls = []
        try:
            urls = _ast.literal_eval(raw)
        except Exception:
            pass
        if not urls:
            try:
                urls = json.loads(raw.replace("'", '"'))
            except Exception:
                pass
        if not urls:
            quoted = re.findall(r'["\'](https?://[^"\'\s]+)["\']', raw)
            # Nexus copy: the site sometimes forgets closing quotes ('https://…html,),
            # which hides those links from the regex above — keep the longer list.
            loose = re.findall(r"https?://[^'\"\s\],]+", raw)
            urls = loose if len(loose) > len(quoted) else quoted
        valid = [u.strip() for u in urls
                 if isinstance(u, str) and (_is_embed_url(u.strip()) or LIEN_RE.match(u.strip()))]
        if valid:
            candidates.append((var_name, valid))

    PREF_ORDER = ["sibnet", "sendvid", "vk.com", "ok.ru", "dailymotion",
                  "streamtape", "mp4upload", "vidmoly", "filemoon", "ansembed"]

    def lecteur_score(item):
        name, urls = item
        if not urls:
            return -1
        sample = urls[0].lower()
        if LIEN_RE.match(sample):
            hosts = meta.get(sample[5:]) if isinstance(meta, dict) else None
            sample = " ".join(h for h in (hosts if isinstance(hosts, list) else []) if isinstance(h, str)).lower()
        for i, domain in enumerate(PREF_ORDER):
            if domain in sample:
                return 1000 - i
        return 500 - len(urls)

    if candidates:
        candidates.sort(key=lecteur_score, reverse=True)
        _, best_urls = candidates[0]
        episodes = [{"label": f"Episode {i+1}", "url": u,
                     "alt_urls": [c[1][i] for c in candidates[1:] if i < len(c[1])]}
                    for i, u in enumerate(best_urls)]
        return episodes

    urls = [u for u in re.findall(r'["\'](https?://[^"\'\s]+)["\']', js_text) if _is_embed_url(u)]
    return [{"label": f"Episode {i+1}", "url": u} for i, u in enumerate(urls)]


def _episodes_in_page(html: str, season_url: str) -> list:
    """The players' lists written in the season page (anime-sama since 12/11/2026), with what
    resolve_lien needs to turn « lien:<id> » into an address: the page's token and address."""
    jeton, meta = _page_links(html)
    soup = BeautifulSoup(html or "", "html.parser")
    for script in soup.find_all("script"):
        text = script.string or ""
        if not re.search(r"var\s+eps\w*\s*=\s*\[", text):
            continue
        eps = _parse_episodes_js(text, meta)
        if eps:
            for ep in eps:
                ep["jeton"], ep["page"] = jeton, season_url
            return eps
    return []


def get_episodes(season_url: str) -> list:
    season_url = season_url.rstrip("/") + "/"
    path_match = re.search(r"/catalogue/.+", season_url)
    rel_path = path_match.group(0) if path_match else ""

    page = get(season_url)
    if page is not None:
        episodes = _episodes_in_page(page.text, season_url)
        if episodes:
            return episodes

    seen_d, domains = set(), []
    for d in [BASE_URL, "https://anime-sama.tv", "https://anime-sama.to", "https://anime-sama.si",
              "https://anime-sama.fr"]:
        if d not in seen_d:
            seen_d.add(d)
            domains.append(d)

    for domain in domains:
        js_url = domain + rel_path + "episodes.js"
        r = get(js_url, silent_404=True)
        if r and r.status_code == 200 and r.text.strip():
            if len(r.text) > 100_000:
                continue
            if not any(d in r.text for d in EMBED_DOMAINS):
                continue
            episodes = _parse_episodes_js(r.text)
            if episodes:
                return episodes

    r = page or get(season_url)
    if not r:
        return []
    soup = BeautifulSoup(r.text, "html.parser")
    episodes, seen = [], set()

    for a in soup.find_all("a", href=True):
        href = a["href"]
        if "episode" in href.lower() or re.search(r"[?&]ep=\d+", href):
            if href not in seen:
                seen.add(href)
                url = href if href.startswith("http") else BASE_URL + href
                episodes.append({"label": a.get_text(strip=True) or href, "url": url})

    if not episodes:
        for script in soup.find_all("script"):
            text = script.string or ""
            if "var" in text and ("episode" in text.lower() or "lecteur" in text.lower()):
                eps = _parse_episodes_js(text)
                if eps:
                    return eps

    return episodes


def _resolve_with_playwright(embed_url: str) -> str:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return ""

    found_url = ""
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(
                user_agent=SESSION.headers["User-Agent"],
                extra_http_headers={
                    "Referer": BASE_URL + "/",
                    "Accept-Language": "fr-FR,fr;q=0.9",
                },
            )
            page = context.new_page()
            # The player's page chooses what Chromium loads: never the server's network
            nexus_cli.guard_browser_requests(page)

            def on_request(request):
                nonlocal found_url
                if found_url:
                    return
                url = request.url
                if re.search(r"\.(m3u8|mp4)(\?|$)", url, re.I) and nexus_cli.public_url(url):
                    found_url = url

            def on_response(response):
                nonlocal found_url
                if found_url:
                    return
                url = response.url
                if "api/source" in url:
                    try:
                        data = response.json()
                        sources = data.get("data", [])
                        if isinstance(sources, list):
                            for s in sources:
                                f = s.get("file", "")
                                if f.startswith("http"):
                                    found_url = f
                                    return
                    except Exception:
                        pass

            page.on("request", on_request)
            page.on("response", on_response)

            try:
                page.goto(embed_url, timeout=20000, wait_until="domcontentloaded")
            except Exception:
                pass

            try:
                page.click("button.vjs-big-play-button, .play-button, #play, .jw-icon-play", timeout=3000)
            except Exception:
                pass

            for _ in range(20):
                if found_url:
                    break
                page.wait_for_timeout(500)

            if not found_url:
                try:
                    src = page.evaluate("""() => {
                        const v = document.querySelector('video');
                        if (v) return v.src || (v.querySelector('source') ? v.querySelector('source').src : '');
                        return '';
                    }""")
                    if src and src.startswith("http"):
                        found_url = src
                except Exception:
                    pass

            browser.close()
    except Exception:
        pass

    return found_url


_LIENS = {}


def _fresh_jeton(page_url: str) -> str:
    r = get(page_url)
    return _page_links(r.text)[0] if r else ""


def resolve_lien(entry: str, ep: dict = None) -> str:
    """A player's address from the season page's « lien:<id> », asked like the site's own player does
    (/api/lien.php with the page's token, js/contenu/videos.js); a token past its day: the page again, once.
    Anything else is already an address. "" when the site gives none."""
    if not isinstance(entry, str) or not LIEN_RE.match(entry):
        return entry
    if entry in _LIENS:
        return _LIENS[entry]
    ep = ep if ep is not None else {}
    page = ep.get("page") or BASE_URL + "/"
    for attempt in range(2):
        try:
            r = SESSION.get(f"{BASE_URL}/api/lien.php", params={"j": ep.get("jeton") or "", "l": entry[5:]},
                            headers={"Referer": page, "Accept": "application/json"}, timeout=20)
            data = r.json()
        except Exception:
            data = {}
        url = data.get("u") if isinstance(data, dict) else None
        if isinstance(url, str) and url.startswith("http"):
            _LIENS[entry] = url
            return url
        if attempt == 0 and isinstance(data, dict) and data.get("erreur") == "expire" and ep.get("page"):
            jeton = _fresh_jeton(ep["page"])
            if jeton:
                ep["jeton"] = jeton
                continue
        break
    return ""


# Players that write their stream in their page: « file: '…master.m3u8?t=…' » (ansembed.net, anime-sama's own and
# first in every list), <source src="…mp4?…"> (sendvid)
_PAGE_STREAMS = (re.compile(r"""\bfile["']?\s*:\s*["'](https?://[^"'\s<>]+?\.(?:m3u8|mp4)[^"'\s<>]*)["']""", re.I),
                 re.compile(r"""<(?:source|video)\b[^>]*?\bsrc=["'](https?://[^"'\s<>]+?\.(?:m3u8|mp4)[^"'\s<>]*)["']""", re.I))


def _stream_in_page(embed_url: str) -> str:
    """The stream written in a player's page, "" when its scripts make it up (the browser finds it then)."""
    try:
        r = nexus_cli.safe_get(requests, embed_url, timeout=15,
                               headers={"User-Agent": SESSION.headers["User-Agent"], "Referer": BASE_URL + "/"})
        text = r.text.replace("\\/", "/") if r.status_code == 200 else ""
    except Exception as e:
        print(f"lecteur {embed_url[:60]} : {e}")
        return ""
    found = (html.unescape(m.group(1)) for pattern in _PAGE_STREAMS for m in pattern.finditer(text))
    return next((url for url in found if nexus_cli.public_url(url)), "")


def resolve_direct_url(embed_url: str) -> str:
    # A player's address given by the site: only one of the Internet is opened
    if not nexus_cli.public_url(embed_url):
        return ""
    url_lower = embed_url.lower()
    if "sibnet" in url_lower:
        headers = {"User-Agent": SESSION.headers["User-Agent"], "Referer": BASE_URL + "/"}
        try:
            r = nexus_cli.safe_get(requests, embed_url, headers=headers, timeout=15)
            text = r.text
            m = re.search(r"https://video[.]sibnet[.]ru/[^\x22\x27\s]+[.]mp4", text)
            if m:
                return m.group(0)
        except Exception:
            pass
    return _stream_in_page(embed_url) or _resolve_with_playwright(embed_url)


def download_direct(url: str, dest: Path, label: str) -> bool:
    headers = dict(SESSION.headers)
    headers["Referer"] = BASE_URL + "/"

    if ".m3u8" in url.lower():
        try:
            result = subprocess.run(
                [
                    "ffmpeg", "-y",
                    "-headers", f"Referer: {BASE_URL}/\r\nUser-Agent: {SESSION.headers['User-Agent']}\r\n",
                    "-i", url,
                    "-c", "copy",
                    str(dest.with_suffix(".mp4")),
                ],
                timeout=7200,
                capture_output=True,
            )
            if result.returncode == 0:
                return True
            return False
        except FileNotFoundError:
            err("ffmpeg non installé")
            return False
        except subprocess.TimeoutExpired:
            return False
    else:
        try:
            r = requests.get(url, headers=headers, stream=True, timeout=30)
            if r.status_code >= 400:
                return False
            total = int(r.headers.get("content-length", 0))
            dest_mp4 = dest.with_suffix(".mp4")
            downloaded = 0
            with open(dest_mp4, "wb") as f:
                for chunk in r.iter_content(chunk_size=1024 * 256):
                    if chunk:
                        f.write(chunk)
                        downloaded += len(chunk)
                        if total:
                            pct = downloaded * 100 // total
                            mb = downloaded / 1024 / 1024
                            print(f"  {label} : {pct}% ({mb:.1f} MB)", end="\r")
            print(f"  {label} : 100% ({downloaded/1024/1024:.1f} MB)    ")
            return True
        except Exception as e:
            err(str(e))
            return False


def download_video(embed_url: str, anime_title: str, season_label: str, ep_label: str, ep: dict = None) -> bool:
    folder = ANIME_DL_DIR / slugify(anime_title) / slugify(season_label)
    folder.mkdir(parents=True, exist_ok=True)

    num_match = re.search(r"\d+", ep_label)
    num = int(num_match.group()) if num_match else 0
    dest = folder / f"ep{num:03d}"

    existing = list(folder.glob(f"ep{num:03d}.*"))
    if existing:
        skip(f"{ep_label} — déjà téléchargé")
        return True

    embed_url = resolve_lien(embed_url, ep) or embed_url
    host = "inconnu"
    for d in ["sibnet", "sendvid", "vidmoly", "ok.ru", "vk.com", "dailymotion", "streamtape"]:
        if d in embed_url.lower():
            host = d
            break
    dl(f"{ep_label}  {c(host, DIM)}")

    out_path = folder / f"ep{num:03d}.%(ext)s"
    urls_to_try = [embed_url] + (ep.get("alt_urls", []) if ep else [])

    for i, url in enumerate(urls_to_try):
        url = resolve_lien(url, ep)
        if not url or LIEN_RE.match(url):
            continue
        direct = resolve_direct_url(url)
        if direct and direct != url:
            success = download_direct(direct, dest, ep_label)
            if success:
                return True

        try:
            result = subprocess.run(
                ["yt-dlp", "-o", str(out_path), "--no-warnings",
                 "--progress", "--no-playlist", url],
                timeout=7200,
            )
            if result.returncode == 0:
                return True
        except FileNotFoundError:
            warn("yt-dlp non installé")
        except subprocess.TimeoutExpired:
            pass

    return False


# ── Scan ──────────────────────────────────────────────────────────────────────

def get_scan_langs(anime_url: str) -> list:
    slug_match = re.search(r"/catalogue/([^/]+)/?$", anime_url.rstrip("/"))
    if not slug_match:
        return []
    slug = slug_match.group(1)
    season_domain = BASE_URL
    base = f"{season_domain}/catalogue/{slug}"

    candidates = [
        {"label": "Scan VF",     "url": f"{base}/scan/vf/",     "lang": "VF"},
        {"label": "Scan VOSTFR", "url": f"{base}/scan/vostfr/", "lang": "VOSTFR"},
    ]

    valid = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pool.submit(_check_url_exists, c["url"]): c for c in candidates}
        for fut in as_completed(futs):
            if fut.result():
                valid.append(futs[fut])
    valid.sort(key=lambda x: x["lang"])
    return valid


def get_chapters(scan_url: str) -> list:
    r = get(scan_url)
    if not r:
        return []
    soup = BeautifulSoup(r.text, "html.parser")
    el = soup.find(id="titreOeuvre")
    if not el:
        return []
    # Nexus copy: the site sends the title exactly as written in the page,
    # spaces included ("Naruto  "); the stripped one is "not found"
    raw = re.search(r'id=["\']titreOeuvre["\'][^>]*>(.*?)</', r.text, re.S)
    names = [raw.group(1)] if raw else []
    names.append(el.get_text(strip=True))

    domain = re.match(r"https?://[^/]+", scan_url).group(0)
    api_url = f"{domain}/s2/scans/get_nb_chap_et_img.php"
    data, titre = None, None
    for name in dict.fromkeys(names):
        api_r = get(api_url, params={"oeuvre": name})
        try:
            candidate = api_r.json() if api_r else None
        except Exception:
            candidate = None
        if isinstance(candidate, dict) and candidate and "error" not in candidate:
            data, titre = candidate, name
            break
    if not data:
        return []

    chapters = []
    numeric = [(k, v) for k, v in data.items() if re.fullmatch(r"\d+", str(k))]
    for chap_num_str, nb_pages in sorted(numeric, key=lambda x: int(x[0])):
        chap_num = int(chap_num_str)
        chapters.append({
            "label":    f"Chapitre {chap_num}",
            "url":      scan_url,
            "num":      chap_num,
            "nb_pages": int(nb_pages),
            "titre":    titre,
            "domain":   domain,
        })
    return chapters


def get_pages(chapter: dict) -> list:
    domain   = chapter.get("domain", BASE_URL)
    titre    = chapter.get("titre", "")
    num      = chapter.get("num", 1)
    nb_pages = chapter.get("nb_pages", 0)
    return [f"{domain}/s2/scans/{titre}/{num}/{i}.jpg" for i in range(1, nb_pages + 1)]


def download_chapter(chapter: dict, title: str, lang: str):
    chapter_dir = DOWNLOAD_DIR / slugify(title) / lang / slugify(chapter["label"])
    pdf_path_check = chapter_dir.parent / f"{slugify(chapter['label'])}.pdf"
    if pdf_path_check.exists():
        print(f"  ✓ Deja telecharge : {chapter['label']}")
        return
    if chapter_dir.exists() and any(chapter_dir.iterdir()):
        print(f"  ✓ Deja telecharge : {chapter['label']} (images)")
        return

    print(f"  ⬇  {chapter['label']} ({chapter.get('nb_pages', '?')} pages)…")
    pages = get_pages(chapter)
    if not pages:
        return

    chapter_dir.mkdir(parents=True, exist_ok=True)

    def _dl_page(args):
        i, url = args
        ext = re.search(r"\.(jpg|jpeg|png|webp)", url, re.I)
        ext = ("." + ext.group(1).lower()) if ext else ".jpg"
        dest = chapter_dir / f"{i:04d}{ext}"
        if dest.exists():
            return i, True
        r = get(url)
        if r:
            dest.write_bytes(r.content)
            return i, True
        return i, False

    total = len(pages)
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(_dl_page, (i + 1, url)) for i, url in enumerate(pages)]
        for done, fut in enumerate(as_completed(futures), 1):
            i, success = fut.result()
            print(f"     [{done}/{total}] {'✓' if success else '✗'} page {i:04d}", end="\r")

    print(f"\n  ✅ {chapter['label']} → images téléchargées")

    images = sorted(set(
        list(chapter_dir.glob("*.jpg")) +
        list(chapter_dir.glob("*.jpeg")) +
        list(chapter_dir.glob("*.png")) +
        list(chapter_dir.glob("*.webp"))
    ), key=lambda p: p.name)

    if not images:
        return

    pdf_path = chapter_dir.parent / f"{slugify(chapter['label'])}.pdf"

    try:
        from PIL import Image as PILImage
        pil_images = []
        for img_path in images:
            try:
                img = page_rgb(PILImage.open(img_path))
                pil_images.append(img)
            except Exception:
                pass

        if pil_images:
            pil_images[0].save(pdf_path, save_all=True, append_images=pil_images[1:])
            import shutil
            shutil.rmtree(chapter_dir)
            print(f"     📄 PDF : {pdf_path}")
    except ImportError:
        print("     ⚠ Pillow non installé — images gardées sans PDF")
    except Exception as e:
        print(f"     ⚠ Erreur PDF : {e}")


# ── Navigation ────────────────────────────────────────────────────────────────

RETOUR = "__RETOUR__"

def prompt(msg: str) -> str:
    try:
        val = input(msg).strip()
        if val.lower() in ("r", "0", "retour", "back"):
            return RETOUR
        return val
    except (KeyboardInterrupt, EOFError):
        return RETOUR


def choose_one_nav(items, label_fn, prompt_txt="Choix"):
    if not items:
        print("  Aucun résultat.")
        return RETOUR
    print(c("   0. ← Retour", DIM))
    for i, item in enumerate(items, 1):
        print(f"  {c(str(i).rjust(3), B, CY)}. {label_fn(item)}")
    while True:
        val = prompt(f"\n{prompt_txt} (0=retour, 1-{len(items)}): ")
        if val == RETOUR or val == "0":
            return RETOUR
        try:
            idx = int(val)
            if 1 <= idx <= len(items):
                return items[idx - 1]
        except ValueError:
            pass
        print(f"  Entrez un nombre entre 0 et {len(items)}.")


def choose_multi_nav(items, label_fn, prompt_txt="Sélection"):
    if not items:
        print("  Aucun résultat.")
        return RETOUR
    print(c("   0. ← Retour", DIM))
    for i, item in enumerate(items, 1):
        print(f"  {c(str(i).rjust(3), B, CY)}. {label_fn(item)}")
    print(c("\n  Sélection : '1'  '3-7'  '1,4,6'  'all'  '0'=retour", DIM))
    while True:
        val = prompt(f"{prompt_txt} : ")
        if val == RETOUR or val == "0":
            return RETOUR
        if val.lower() == "all":
            return items
        try:
            selected = set()
            for part in val.split(","):
                part = part.strip()
                if "-" in part:
                    a, b = part.split("-", 1)
                    selected.update(range(int(a) - 1, int(b)))
                else:
                    selected.add(int(part) - 1)
            result = [items[i] for i in sorted(selected) if 0 <= i < len(items)]
            if result:
                return result
        except (ValueError, IndexError):
            pass
        print("  Format invalide.")


def run_anime(title: dict):
    while True:
        soup = get_title_page(title["url"])
        if not soup:
            return

        seasons = get_seasons(soup, title["url"])
        if not seasons:
            print("  Aucune saison trouvée.")
            return

        print()
        season = choose_one_nav(seasons, lambda x: x["label"], "Saison / langue")
        if season == RETOUR:
            return

        while True:
            print(c("  Chargement des épisodes...", DIM))
            episodes = get_episodes(season["url"])
            if not episodes:
                err("Aucun épisode trouvé pour cette saison.")
                break

            print(f"\n{len(episodes)} épisode(s) :\n")
            selected = choose_multi_nav(episodes, lambda x: x["label"], "Episodes à télécharger")
            if selected == RETOUR:
                break

            ok_count = 0
            for ep in selected:
                success = download_video(ep["url"], title["title"], season["label"], ep["label"], ep=ep)
                if success:
                    ok_count += 1
                    ok(ep["label"])
                else:
                    err(ep["label"] + " — échec")

            print(c(f"\n  🎉 {ok_count}/{len(selected)} téléchargé(s).", B, GR))

            val = prompt("\nAutres épisodes de cette saison ? (o/n/0=retour saison) : ").lower()
            if val in ("n", "non", "0", RETOUR):
                break


def run_scan(title: dict):
    while True:
        langs = get_scan_langs(title["url"])
        if not langs:
            print("  Aucun scan disponible.")
            return

        print()
        lang = choose_one_nav(langs, lambda x: x["label"], "Langue du scan")
        if lang == RETOUR:
            return

        while True:
            print(c("  Chargement des chapitres...", DIM))
            chapters = get_chapters(lang["url"])
            if not chapters:
                break

            print(f"  {len(chapters)} chapitre(s)\n")
            selected = choose_multi_nav(chapters, lambda x: x["label"], "Chapitres à télécharger")
            if selected == RETOUR:
                break

            for chap in selected:
                download_chapter(chap, title["title"], lang["lang"])
            print(f"\n🎉 Terminé !")

            val = prompt("\nAutres chapitres ? (o/n/0=retour langue) : ").lower()
            if val in ("n", "non", "0", RETOUR):
                break


def main():
    if not CATALOGUE_FILE.exists():
        print(c("  Catalogue introuvable, construction en cours...", YE))
        build_catalogue(force=True)
    else:
        build_catalogue(force=False)

    cat = _load_catalogue()
    cat_info = f"{len(cat)} titres" if cat else "non construit"

    print()
    print(c("  ╔══════════════════════════════════════════════════╗", CY))
    print(c("  ║  🎌  ANISAMA-CLI", B, CY) + c(f"  ·  {BASE_URL.replace('https://', '')}", DIM) + c("", R))
    print(c(f"  ║  Catalogue : {cat_info}", DIM))
    print(c("  ╚══════════════════════════════════════════════════╝", CY))
    print()
    print(f"  {c('[1]', B, CY)} Télécharger un anime  →  /media/animes")
    print(f"  {c('[2]', B, CY)} Télécharger un scan   →  /media/animes/scans")
    print(f"  {c('[3]', B, CY)} Reconstruire le catalogue")
    print(f"  {c('[0]', B, DIM)} Quitter")
    print()

    while True:
        mode = prompt("\nMode (1/2/3/0) : ")
        if mode == RETOUR or mode == "0":
            print("Au revoir !")
            return
        if mode == "3":
            build_catalogue(force=True)
            cat = _load_catalogue()
            print(c(f"  Catalogue mis à jour : {len(cat)} titres", GR))
            continue
        if mode not in ("1", "2"):
            print("  Entrez 1, 2, 3 ou 0.")
            continue

        while True:
            query = prompt("Rechercher un titre (0=retour) : ")
            if query == RETOUR or query == "0":
                break
            if not query:
                continue

            print(f"\nRecherche de « {query} »…\n")
            results = search(query)
            if not results:
                print("  Aucun résultat.")
                continue

            while True:
                title = choose_one_nav(results, lambda x: x["title"], "Choisir le titre")
                if title == RETOUR:
                    break
                print()
                if mode == "1":
                    run_anime(title)
                else:
                    run_scan(title)
                val = prompt("\n[1] Autre chose pour ce titre  [0] Nouvelle recherche : ")
                if val != "1":
                    break


# ── Mode Nexus (--json) ───────────────────────────────────────────────────────
# Everything below is only used with --json; the menus above are unchanged.

ANIME_SEGMENT = re.compile(r"^(?:(?:saison\d+|kai\d*|film\d*|oav\d*)(?:hs)?|saison\d+-\d+|speciaux|specials?)$")
LANGS = ("vostfr", "vf", "va", "vj", "vcn", "vqc", "vkr", "vf1", "vf2")


def _slug_of(url):
    m = re.search(r"/catalogue/([^/?#]+)", url or "")
    return m.group(1) if m else None


def _catalogue_entry(slug):
    for item in _load_catalogue():
        if item.get("slug") == slug:
            return item
    return None


def _save_catalogue_fields(slug, **fields):
    """Remember poster / description in catalogue.json (incremental, no rebuild)."""
    cat = _load_catalogue()
    changed = False
    for item in cat:
        if item.get("slug") == slug:
            for k, v in fields.items():
                if v and item.get(k) != v:
                    item[k] = v
                    changed = True
    if changed:
        tmp = CATALOGUE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cat, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(CATALOGUE_FILE)


def _page_info(slug):
    """Poster, description and the season / scan links written in the title page."""
    url = f"{BASE_URL}/catalogue/{slug}/"
    r = get(url, silent_404=True)
    if not r:
        return {}
    html = r.text
    soup = BeautifulSoup(html, "html.parser")
    poster = None
    for sel in ("#coverOeuvre", "img#coverOeuvre", "meta[property='og:image']"):
        el = soup.select_one(sel)
        if el:
            poster = el.get("src") or el.get("content")
            if poster:
                break
    if poster and poster.startswith("/"):
        poster = BASE_URL + poster
    desc = None
    meta = soup.select_one("meta[name='description'], meta[property='og:description']")
    if meta and meta.get("content"):
        desc = meta["content"].strip()
    for h in soup.find_all(["h2", "h3"]):
        if "synopsis" in h.get_text(strip=True).lower():
            p = h.find_next("p")
            if p and p.get_text(strip=True):
                desc = p.get_text(" ", strip=True)
            break
    # Links like panneauAnime("Saison 1", "saison1/vostfr") or panneauScan("Scans", "scan/vf"),
    # read like a browser runs them: only inside <script> blocks that are not in an HTML
    # comment, without the JavaScript comments (the site disables seasons / sections that
    # way), and without the examples — panneauAnime("nom", "url").
    links = []
    for name, seg, lang in re.findall(
            r"panneau\w*\(\s*[\"']([^\"']*)[\"']\s*,\s*[\"']([a-z0-9_-]+)/([a-z0-9]+)/?[\"']",
            _active_scripts(html), re.I):
        if name.strip().lower() in ("", "nom", "url", "name") or seg.lower() == "url":
            continue
        links.append((name.strip(), seg, lang))
    return {"poster": poster, "description": desc, "links": links, "names": _page_names(soup)}


def _page_names(soup):
    """The names the title page gives the work: its title, then its other names (« Boruto », then
    « Boruto : Naruto Next Generations, Boruto-Naruto Next Generations »)."""
    names = []
    for sel in ("#titreOeuvre", "#titreAlter"):
        el = soup.select_one(sel)
        if el:
            names += [t.strip() for t in re.split(r"\s*,\s*", el.get_text(" ", strip=True)) if t.strip()]
    return list(dict.fromkeys(names))


def _save_names(folder, slug, names):
    """Nexus: the names anime-sama gives a manga, kept next to its chapters (.nexus.json): the library
    finds the right MangaDex entry with them (« Boruto » is « Boruto: Naruto Next Generations », not a
    fan-coloured one-shot also called « Boruto »). An anime's folder keeps them too: its next downloads
    find it by the slug (_anime_root)."""
    nexus_cli.save_title_hint(folder, "anime_sama", {"slug": slug, "names": [n for n in dict.fromkeys(names) if n][:8]})


def _active_scripts(html):
    """JavaScript the browser really runs: <script> contents outside <!-- -->, minus JS comments."""
    out, i, n = [], 0, len(html)
    low = html.lower()
    while i < n:
        c = low.find("<!--", i)
        sc = low.find("<script", i)
        if sc < 0:
            break
        if 0 <= c < sc:                       # an HTML comment comes first: skip it whole
            end = low.find("-->", c + 4)
            i = n if end < 0 else end + 3
            continue
        start = low.find(">", sc)
        end = low.find("</script", start)
        if start < 0 or end < 0:
            break
        out.append(html[start + 1:end])
        i = end + 9
    code = "\n".join(out)
    code = re.sub(r"/\*.*?\*/", "", code, flags=re.S)        # /* … */
    code = re.sub(r"(?m)^\s*//.*$", "", code)                 # // … (whole line)
    return code


def _probe(urls):
    found = set()
    with ThreadPoolExecutor(max_workers=16) as pool:
        futs = {pool.submit(_check_url_exists, u): u for u in urls}
        for fut in as_completed(futs):
            if fut.result():
                found.add(futs[fut])
    return found


def _season_label(seg):
    if seg.endswith("hs") and len(seg) > 2:
        return f"{_season_label(seg[:-2])} (sans fillers)"
    m = re.match(r"saison(\d+)", seg)
    if m:
        return f"Saison {m.group(1)}"
    m = re.match(r"(kai|film|oav)(\d+)$", seg)
    if m:
        return f"{ {'kai': 'Kai', 'film': 'Film', 'oav': 'OAV'}[m.group(1)] } {m.group(2)}"
    return {"film": "Film", "oav": "OAV", "speciaux": "Spéciaux", "special": "Spécial", "specials": "Spéciaux"}.get(seg, seg.capitalize())


def _season_sort(seg):
    if seg.endswith("hs") and len(seg) > 2:
        base = _season_sort(seg[:-2])
        return base[:2] + (base[2] + "~",)
    m = re.match(r"(saison|film|kai|oav)(\d*)", seg)
    if not m:
        return (9, 0, seg)
    return ({"saison": 0, "film": 1, "kai": 2, "oav": 3}[m.group(1)], int(m.group(2) or 0), seg)


def _structure(slug, full_probe=False):
    """Anime seasons {seg: [langs]} and scan langs [..] of a title."""
    info = _page_info(slug)
    base = f"{BASE_URL}/catalogue/{slug}"
    seasons, scans, variants = {}, set(), {}
    for name, seg, lang in info.get("links", []):
        seg, lang = seg.lower(), lang.lower()
        if seg == "scan":
            scans.add(lang.upper())
        elif seg.startswith("scan"):
            # Other scans on the same page: one-shot, spin-off, black & white, sequel…
            v = variants.setdefault(seg, {"seg": seg, "name": name, "langs": set()})
            v["langs"].add(lang.upper())
        elif ANIME_SEGMENT.match(seg):
            seasons.setdefault(seg, set()).add(lang)
    if not seasons and not scans and not variants or full_probe:
        # Same probing as the menu (get_seasons)
        segs = ([f"saison{i}" for i in range(1, 25)] + ["film"] + [f"film{i}" for i in range(1, 10)]
                + ["oav", "oav1", "oav2", "speciaux", "special", "specials"])
        cand = {f"{base}/{seg}/{lang}/": (seg, lang) for seg in segs for lang in ("vostfr", "vf")}
        for u in _probe(list(cand)):
            seg, lang = cand[u]
            seasons.setdefault(seg, set()).add(lang)
        # Scan pages answer 200 even when there are none: only real chapters count
        for lang in ("vf", "vostfr"):
            if get_chapters(f"{base}/scan/{lang}/"):
                scans.add(lang.upper())
    else:
        # The page often lists only VOSTFR; VF may exist next to it
        extra = {f"{base}/{seg}/vf/": seg for seg, langs in seasons.items() if "vf" not in langs}
        for u in _probe(list(extra)):
            seasons[extra[u]].add("vf")
    info["scan_variants"] = [{"seg": v["seg"], "name": v["name"], "langs": sorted(v["langs"]), "edition": _edition_of(v)}
                             for v in variants.values()]
    ordered = [{"id": seg, "label": _season_label(seg),
                "langs": sorted((l.upper() for l in langs), key=lambda l: (l != "VOSTFR", l))}
               for seg, langs in sorted(seasons.items(), key=lambda kv: _season_sort(kv[0]))]
    return ordered, sorted(scans), info


def _poster_url(entry, info):
    return (info or {}).get("poster") or entry.get("poster")


SITE_SEARCH = f"{BASE_URL}/template-php/defaut/fetch.php"   # what the site's search box calls


def _parse_site_results(html):
    """fetch.php answer: <a href=".../catalogue/slug" class="asn-search-result">…<h3 class="asn-search-result-title">"""
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for a in soup.select("a.asn-search-result[href], a[href*='/catalogue/']"):
        slug = _slug_of(a.get("href", ""))
        h = a.select_one(".asn-search-result-title, h1, h2, h3")
        title = (h.get_text(" ", strip=True) if h else "") or a.get("title", "").strip()
        alt = a.select_one(".asn-search-result-subtitle")
        if slug:
            out.append({"title": title or slug.replace("-", " ").title(), "url": f"{BASE_URL}/catalogue/{slug}",
                        "alt": alt.get_text(" ", strip=True) if alt else ""})
    return out


def _norm(text):
    import unicodedata
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text)


def _relevant(hit, query):
    """The site's search also returns loosely related titles: keep those naming every word."""
    words = [w for w in _norm(query).split() if len(w) > 1] or _norm(query).split()
    hay = " " + _norm(" ".join((hit.get("title", ""), _slug_of(hit.get("url", "")) or "", hit.get("alt", "")))) + " "
    return all(w in hay for w in words)


def _parse_catalogue_cards(html, query):
    """/catalogue/?search=…: cards without a title attribute, the name is in a heading / the image."""
    soup = BeautifulSoup(html, "html.parser")
    words = query.strip().lower().split()
    out = []
    for a in soup.select("a[href*='/catalogue/']"):
        slug = _slug_of(a.get("href", ""))
        if not slug or not re.fullmatch(r".*/catalogue/[^/?#]+/?", a["href"].split("?")[0]):
            continue
        h = a.select_one("h1, h2, h3, h4, .card-title")
        img = a.select_one("img[alt]")
        title = (a.get("title", "").strip() or (h.get_text(" ", strip=True) if h else "")
                 or (img["alt"].strip() if img else "") or slug.replace("-", " ").title())
        text = (title + " " + slug.replace("-", " ") + " " + a.get_text(" ", strip=True)).lower()
        if all(w in text for w in words):
            out.append({"title": title, "url": f"{BASE_URL}/catalogue/{slug}"})
    return out


def _live_search(query):
    """Nexus: the site's own search, asked at every search (always up to date)."""
    hits = []
    try:
        r = SESSION.post(SITE_SEARCH, data={"query": query}, timeout=15,
                         headers={"Referer": BASE_URL + "/", "X-Requested-With": "XMLHttpRequest"})
        if r.status_code == 200:
            hits = _parse_site_results(r.text)
    except requests.RequestException as e:
        print(f"live search: {e}")
    if not hits:
        r = get(CATALOGUE + "/", params={"search": query})
        if r:
            hits = _parse_catalogue_cards(r.text, query)
    out, seen = [], set()
    for h in hits:
        if h["url"] not in seen and _relevant(h, query):
            seen.add(h["url"])
            out.append(h)
    return out


def _add_to_catalogue(hits):
    """Titles found live are added to catalogue.json (incremental update)."""
    cat = _load_catalogue()
    known = {e.get("slug") for e in cat}
    added = []
    for h in hits:
        slug = _slug_of(h.get("url", ""))
        if slug and slug not in known:
            known.add(slug)
            added.append({"title": h["title"], "url": f"{BASE_URL}/catalogue/{slug}", "slug": slug})
    if added:
        cat.extend(added)
        cat.sort(key=lambda x: x["title"].lower())
        tmp = CATALOGUE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cat, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(CATALOGUE_FILE)


def json_refresh_catalogue():
    """Rebuilds catalogue.json from the site, keeping the posters / synopses already found."""
    old = {e.get("slug"): e for e in _load_catalogue()}
    data = build_catalogue(force=True)
    if not data:
        nexus_cli.fail("Catalogue d'anime-sama inaccessible")
    for e in data:
        prev = old.get(e["slug"]) or {}
        for k in ("poster", "description"):
            if prev.get(k) and not e.get(k):
                e[k] = prev[k]
    # Union with the old list: a page the site failed to send never makes titles disappear
    fresh = {e["slug"] for e in data}
    data += [e for slug, e in old.items() if slug and slug not in fresh]
    data.sort(key=lambda x: x["title"].lower())
    CATALOGUE_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    # Date of the last full rebuild (catalogue.json itself also changes at each search)
    CATALOGUE_FILE.with_name("catalogue.updated").write_text(
        time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()) + "\n", encoding="utf-8")
    global _catalogue_cache
    _catalogue_cache = data
    new = [e["title"] for e in data if e["slug"] not in old]
    nexus_cli.emit("catalogue", count=len(data), added=len(new), new_titles=new[:50])


def json_search(query, limit):
    # Nexus: the site is asked at every search (always up to date); the local catalogue
    # adds close matches the site's search misses, and answers alone if the site is down.
    try:
        live = _live_search(query)
    except Exception as e:
        print(f"live search: {e}")
        live = []
    _add_to_catalogue(live)
    hits, seen = [], set()
    for h in live + search(query):
        slug = _slug_of(h.get("url", ""))
        if slug and slug not in seen:
            seen.add(slug)
            hits.append(h)
    hits = hits[: (limit or 8)]
    if not hits:
        return 0
    def one(hit):
        slug = _slug_of(hit["url"])
        if not slug:
            return []
        entry = _catalogue_entry(slug) or {"title": hit["title"], "slug": slug}
        seasons, scans, info = _structure(slug)
        poster = _poster_url(entry, info)
        _save_catalogue_fields(slug, poster=poster, description=info.get("description"))
        base = {"source": "anisama", "title": entry.get("title") or hit["title"], "poster_url": poster,
                "year": None, "description": info.get("description") or entry.get("description"), "slug": slug}
        out = []
        if seasons:
            out.append({**base, "id": f"anisama:anime:{slug}", "kind": "anime", "seasons": seasons})
        options = _scan_options(scans, info.get("scan_variants", []))
        if options:
            # Colour / black & white editions are versions of the same manga, like VF / VOSTFR
            out.append({**base, "id": f"anisama:manga:{slug}", "kind": "manga", "langs": [o["lang"] for o in options]})
        for v in info.get("scan_variants", []):
            if v.get("edition"):
                continue
            out.append({**base, "id": f"anisama:manga:{slug}~{v['seg']}", "kind": "manga", "langs": v["langs"],
                        "title": _variant_title(base["title"], v)})
        return out
    count = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        for fut in as_completed([pool.submit(one, h) for h in hits]):
            try:
                for res in fut.result():
                    nexus_cli.emit("result", **res)
                    count += 1
            except Exception as e:
                print(f"search: {e}")
    return count


def _parse_id(id_):
    """anisama:anime:slug, anisama:manga:slug, anisama:manga:slug~scan_one_shot (other scans of the page)."""
    m = re.fullmatch(r"anisama:(anime|manga):([a-z0-9][a-z0-9-]*)(?:~(scan[a-z0-9_-]+))?", id_ or "")
    if not m:
        nexus_cli.fail(f"Identifiant invalide : {id_}")
    return m.group(1), m.group(2), m.group(3)


def _variant_title(title, v):
    """« One Piece — Scans (noir et blanc) »: the work's name always comes first."""
    name = (v.get("name") or "").strip()
    if name.lower() in ("", "scans", "scan"):
        name = v["seg"].replace("_", " ").replace("-", " ")[4:].strip() or "scans"
    if title.lower() in name.lower():
        return name
    return f"{title} — {name}"


EDITIONS = {"NB": "Noir et blanc", "CO": "Couleur"}


def _edition_of(v):
    """NB / CO when these scans are the same work in another edition (black & white, colour), else None."""
    s = f"{v.get('name') or ''} {v.get('seg') or ''}".lower()
    if "noir" in s or "blanc" in s or re.search(r"\bn&b\b", s):
        return "NB"
    if "couleur" in s or "colori" in s or "color" in s:
        return "CO"
    return None


def _split_lang(code):
    """'VFNB' → ('VF', 'NB'): the language and the edition of a scan version ('VF' → ('VF', None))."""
    m = re.fullmatch(r"([A-Z0-9]{2,6}?)(NB|CO)", code or "")
    return (m.group(1), m.group(2)) if m else (code, None)


def _scan_options(scans, variants, only=None):
    """Every downloadable scan version of a page: [{lang, seg, folder, label}].

    The main scans keep their language code (VF, VOSTFR) and folder; another edition
    of the same work (« Scans (noir et blanc) ») gets the code VFNB / VOSTFRCO… and
    the folder « VF Noir et blanc » inside the SAME manga folder, so the library shows
    one manga with its versions. `only` = a variant segment (old ids
    anisama:manga:slug~scan_noir-et-blanc): just its versions, under their plain code."""
    eds = [v for v in variants if v.get("edition")]
    opts = []
    if only:
        v = next((v for v in eds if v["seg"] == only), None)
        if v:
            opts = [{"lang": l, "seg": v["seg"], "folder": f"{l} {EDITIONS[v['edition']]}", "edition": EDITIONS[v["edition"]]}
                    for l in v["langs"]]
    else:
        main = None
        if eds:
            main = "Couleur" if any(v["edition"] == "NB" for v in eds) else "Noir et blanc"
        opts = [{"lang": l, "seg": "scan", "folder": l, "edition": main} for l in scans]
        for v in eds:
            opts += [{"lang": l + v["edition"], "seg": v["seg"], "folder": f"{l} {EDITIONS[v['edition']]}",
                      "edition": EDITIONS[v["edition"]]} for l in v["langs"]]
    bases = {_split_lang(o["lang"])[0] for o in opts}
    for o in opts:
        b = _split_lang(o["lang"])[0]
        o["label"] = (f"{o['edition']} · {b}" if len(bases) > 1 else o["edition"]) if o["edition"] else b
    # Black & white first (the default choice): it is the weekly release, colour comes
    # years later (One Piece: chapters 1–1199 in black & white, 1–1004 in colour)
    return sorted(opts, key=lambda o: o["edition"] != "Noir et blanc")


def _move_old_editions(title, variants):
    """Editions downloaded before they were merged (« One Piece — Scans (noir et blanc)/VF »)
    move into the manga's own folder (« One Piece/VF Noir et blanc »)."""
    for v in variants:
        if not v.get("edition"):
            continue
        old_root = DOWNLOAD_DIR / slugify(_variant_title(title, v))
        if old_root == DOWNLOAD_DIR / slugify(title) or not old_root.is_dir():
            continue
        for l in v["langs"]:
            old, new = old_root / l, DOWNLOAD_DIR / slugify(title) / f"{l} {EDITIONS[v['edition']]}"
            try:
                if old.is_dir() and not new.exists():
                    new.parent.mkdir(parents=True, exist_ok=True)
                    old.rename(new)
            except OSError as e:
                print(f"edition move: {e}")
        try:
            old_root.rmdir()          # only when nothing else is left in it
        except OSError:
            pass


def _title_of(slug):
    entry = _catalogue_entry(slug)
    return (entry or {}).get("title") or slug.replace("-", " ").title()


def _slug_in(hint):
    mine = hint.get("anime_sama")
    return mine.get("slug") if isinstance(mine, dict) else None


def _hint_slug(folder):
    return _slug_in(nexus_cli.title_hint(folder))


def _anime_root(title, slug=None, names=(), folder=None):
    """Nexus: the anime's folder in ANIME_DL_DIR, where its episodes already are — a folder of its own per
    download made the library show the anime twice (« One_Piece » beside « One Piece (1999) [tmdbid-37854] »).
    The library show's own folder (--folder: Nexus found it, whatever the site calls it), else the one anime-sama's downloads
    of this work went to (.nexus.json, with episodes still in it), else the one named after it (any spelling, a
    torrent's or Jellyfin's name; several: the Jellyfin-named / fullest one), else the only one named like
    another of its names, else one named after the site's title. Never merged here: moving a title's files away would drop its
    progress in Nexus, whose renames for Jellyfin join the two titles with it."""
    root = Path(ANIME_DL_DIR)
    if nexus_cli.library_folder(root, folder):
        return root / folder
    try:
        dirs = [d for d in sorted(root.iterdir()) if d.is_dir() and not d.name.startswith(".")]
    except OSError:
        dirs = []
    if slug:
        for d in dirs:
            if _hint_slug(d) == slug and nexus_cli._files(d):
                return d
    found = nexus_cli.series_folder(root, title, slugify(title), merge=False)
    if found.is_dir():
        return found
    others = {nexus_cli.norm_title(n) for n in names if n} - {""}
    alike = [d for d in dirs if others & {nexus_cli.norm_title(d.name), nexus_cli.norm_title(nexus_cli.release_title(d.name))}]
    return alike[0] if len(alike) == 1 else found


def _anime_folder(title, seg, lang, root=None):
    # Same folder names as the menu: "Saison1 — VOSTFR", in the anime's folder
    return (root or ANIME_DL_DIR / slugify(title)) / slugify(f"{seg.capitalize()} — {lang.upper()}")


def _manga_root(title, slug=None, folder=None):
    """Nexus: the manga's folder in DOWNLOAD_DIR, where its chapters already are, whichever site they came
    from (--folder: the library title's). slug: only for the work itself, not a one-shot of its page."""
    return nexus_cli.manga_folder(DOWNLOAD_DIR, title, slugify(title), folder,
                                  mine=(lambda hint: _slug_in(hint) == slug) if slug else None)


def _scan_pdf(root, folder, num):
    """root = the manga's folder, folder = the version's: « VF », « VOSTFR », « VF Noir et blanc »…"""
    return root / folder / f"{slugify(f'Chapitre {num}')}.pdf"


def _scan_there(root, folder, num):
    """This chapter in the library, from anime-sama (.pdf) or another site (.cbz…), else None."""
    return nexus_cli.chapter_there(root / folder, slugify(f"Chapitre {num}"))


def _manga_target(slug, scan_seg):
    """(title, scan versions) of a manga id, with the old edition folders moved first."""
    title = _title_of(slug)
    _, scans, info = _structure(slug)
    variants = info.get("scan_variants", [])
    variant = next((v for v in variants if v["seg"] == scan_seg), None) if scan_seg else None
    if scan_seg and not variant:
        nexus_cli.fail("Ces scans n'existent plus sur le site")
    if variant and not variant.get("edition"):
        # One-shot, spin-off…: a manga of its own
        return _variant_title(title, variant), [{"lang": l, "seg": scan_seg, "folder": l, "label": l} for l in variant["langs"]], info
    _move_old_editions(title, variants)
    return title, _scan_options(scans, variants, only=scan_seg), info


def json_details(id_):
    kind, slug, scan_seg = _parse_id(id_)
    base = f"{BASE_URL}/catalogue/{slug}"
    if kind == "manga":
        title, options, info = _manga_target(slug, scan_seg)
        root = _manga_root(title, slug if title == _title_of(slug) else None)

        def version(o):
            chs = get_chapters(f"{base}/{o['seg']}/{_split_lang(o['lang'])[0].lower()}/")
            return {"lang": o["lang"], "label": o["label"], "chapters": [
                {"n": ch["num"], "pages": ch["nb_pages"], "downloaded": _scan_there(root, o["folder"], ch["num"]) is not None}
                for ch in chs]}
        with ThreadPoolExecutor(max_workers=4) as pool:
            langs = list(pool.map(version, options))
        nexus_cli.emit("details", id=id_, kind="manga", title=title, poster_url=_poster_url({}, info),
                       description=info.get("description"), langs=[l for l in langs if l["chapters"]])
        return
    title = _title_of(slug)
    seasons, scans, info = _structure(slug)
    if kind == "anime":
        root = _anime_root(title, slug, info.get("names", []))

        def season_eps(season, lang):
            eps = get_episodes(f"{base}/{season['id']}/{lang.lower()}/")
            folder = _anime_folder(title, season["id"], lang, root)
            return {"id": season["id"], "lang": lang, "label": f"{season['label']} — {lang}",
                    "episodes": [{"n": i, "label": e["label"], "downloaded": any(folder.glob(f"ep{i:03d}.*"))}
                                 for i, e in enumerate(eps, 1)]}
        jobs = [(s, l) for s in seasons for l in s["langs"]]
        with ThreadPoolExecutor(max_workers=6) as pool:
            out = list(pool.map(lambda a: season_eps(*a), jobs))
        nexus_cli.emit("details", id=id_, kind="anime", title=title, poster_url=_poster_url({}, info),
                       description=info.get("description"), seasons=[s for s in out if s["episodes"]])


def _download_episode_json(ep, n, total, title, seg, lang, root=None):
    """Like download_video(), with progress and a temporary name."""
    item = f"{_season_label(seg)} · Épisode {n}"
    folder = _anime_folder(title, seg, lang, root)
    folder.mkdir(parents=True, exist_ok=True)
    existing = [p for p in folder.glob(f"ep{n:03d}.*")]
    if existing:
        nexus_cli.emit("item_skipped", name=item, reason="exists", path=str(existing[0]))
        return "skipped"
    nexus_cli.emit("item_start", name=item, index=n, total=total)
    final = folder / f"ep{n:03d}.mp4"
    part = nexus_cli.part_path(final)
    for url in [ep["url"]] + ep.get("alt_urls", []):
        url = resolve_lien(url, ep)
        # Every address the site gives (player, stream) is of the Internet, never the server's network
        if not url or not nexus_cli.public_url(url):
            continue
        direct = resolve_direct_url(url)
        if direct and direct != url and nexus_cli.public_url(direct):
            if ".m3u8" in direct.lower():
                hdr = f"Referer: {BASE_URL}/\r\nUser-Agent: {SESSION.headers['User-Agent']}\r\n"
                done = nexus_cli.ffmpeg_download(direct, part, item, hdr)
            else:
                done = nexus_cli.http_download(SESSION, direct, part, item, headers={"Referer": BASE_URL + "/"})
            if done and nexus_cli.finish(part, final):
                nexus_cli.emit("item_done", name=item, path=str(final))
                return "ok"
        # yt-dlp as last resort, like the menu
        tmpl = str(folder / f".part-ep{n:03d}.%(ext)s")
        code, _ = nexus_cli.ytdlp_run(["-o", tmpl, "--no-warnings", "--no-playlist", url], item)
        if code == 0:
            got = sorted(folder.glob(f".part-ep{n:03d}.*"))
            if got:
                dest = folder / f"ep{n:03d}{got[0].suffix}"
                got[0].replace(dest)
                nexus_cli.emit("item_done", name=item, path=str(dest))
                return "ok"
        for leftover in folder.glob(f".part-ep{n:03d}.*"):
            leftover.unlink(missing_ok=True)
    nexus_cli.emit("error", message="Aucune source n'a fonctionné", item=item, fatal=False)
    return "failed"


def _download_chapter_json(ch, root, folder, index, total):
    """Like download_chapter(), with progress; the PDF is written under a temporary name."""
    num = ch["num"]
    item = f"Chapitre {num}"
    there = _scan_there(root, folder, num)
    if there:
        nexus_cli.emit("item_skipped", name=item, reason="exists", path=str(there))
        return "skipped"
    pdf = _scan_pdf(root, folder, num)
    nexus_cli.emit("item_start", name=item, index=index, total=total)
    pages = get_pages(ch)
    if not pages:
        nexus_cli.emit("error", message="Aucune page", item=item, fatal=False)
        return "failed"
    # Nexus copy: pages go to a hidden folder while the chapter downloads (the library is
    # rescanned after each finished chapter: a half chapter must never show up in it)
    final_dir = root / folder / slugify(item)
    img_dir = final_dir.with_name(".part-" + final_dir.name)
    img_dir.mkdir(parents=True, exist_ok=True)
    throttle = nexus_cli.Throttle(0.4)
    done_pages = 0

    def dl_page(args):
        i, url = args
        ext = re.search(r"\.(jpg|jpeg|png|webp)", url, re.I)
        dest = img_dir / f"{i:04d}{('.' + ext.group(1).lower()) if ext else '.jpg'}"
        if dest.exists() and dest.stat().st_size > 0:
            return True
        r = get(url)
        if r:
            tmp = dest.with_name(".part-" + dest.name)
            tmp.write_bytes(r.content)
            tmp.replace(dest)
            return True
        return False

    ok_pages = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        for good in pool.map(dl_page, [(i + 1, u) for i, u in enumerate(pages)]):
            done_pages += 1
            ok_pages += 1 if good else 0
            if throttle.ready(done_pages == len(pages)):
                nexus_cli.emit("progress", item=item, chapter=index, chapters_total=total,
                               page=done_pages, pages_total=len(pages))
    if ok_pages < len(pages):
        nexus_cli.emit("error", message=f"{len(pages) - ok_pages} page(s) manquante(s)", item=item, fatal=False)
        return "failed"
    images = sorted((p for p in img_dir.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")
                     and not p.name.startswith(".part-")), key=lambda p: p.name)
    try:
        from PIL import Image as PILImage
        imgs = [page_rgb(PILImage.open(p)) for p in images]
        part = nexus_cli.part_path(pdf)
        imgs[0].save(part, format="PDF", save_all=True, append_images=imgs[1:])
        nexus_cli.finish(part, pdf)
        import shutil
        shutil.rmtree(img_dir, ignore_errors=True)
        nexus_cli.emit("item_done", name=item, path=str(pdf))
        return "ok"
    except ImportError:
        if final_dir.exists():
            import shutil
            shutil.rmtree(final_dir, ignore_errors=True)
        img_dir.rename(final_dir)
        nexus_cli.emit("item_done", name=item, path=str(final_dir))   # images kept, like the menu
        return "ok"
    except Exception as e:
        nexus_cli.emit("error", message=f"PDF : {e}", item=item, fatal=False)
        return "failed"


def json_download(args):
    global ANIME_DL_DIR, DOWNLOAD_DIR
    kind, slug, scan_seg = _parse_id(args.download)
    title = _title_of(slug)
    base = f"{BASE_URL}/catalogue/{slug}"
    lang = (args.lang or ("VOSTFR" if kind == "anime" else "VF")).upper()
    if not re.fullmatch(r"[A-Z0-9]{2,8}", lang):
        nexus_cli.fail("Langue invalide")
    stats = {"ok": 0, "failed": 0, "skipped": 0}
    if kind == "anime":
        if args.dest:
            ANIME_DL_DIR = Path(args.dest)
        seg = (args.season or "saison1").lower()
        if not ANIME_SEGMENT.match(seg):
            nexus_cli.fail("Saison invalide")
        eps = get_episodes(f"{base}/{seg}/{lang.lower()}/")
        if not eps:
            nexus_cli.fail("Aucun épisode trouvé pour cette saison")
        wanted = nexus_cli.parse_selection(args.episodes, list(range(1, len(eps) + 1)))
        # Next to the episodes already in the library; the folder remembers the work for the next time
        names = _page_info(slug).get("names", [])        # the title page only (not every season probed)
        root = _anime_root(title, slug, names, getattr(args, "folder", None))
        _save_names(root, slug, [title, *names])
        for i, n in enumerate(wanted, 1):
            try:
                stats[_download_episode_json(eps[n - 1], n, len(wanted), title, seg, lang, root)] += 1
            except nexus_cli.NoRoom as e:
                nexus_cli.emit("error", message=str(e), item=f"{_season_label(seg)} · Épisode {n}", fatal=False)
                stats["failed"] += 1
    else:
        if args.dest:
            DOWNLOAD_DIR = Path(args.dest)
        title, options, info = _manga_target(slug, scan_seg)
        # The work's own names (not for a one-shot / spin-off of the page: they name the main work)
        work = title == _title_of(slug)
        root = _manga_root(title, slug if work else None, getattr(args, "folder", None))
        if work:
            _save_names(root, slug, [title, *info.get("names", [])])
        o = next((o for o in options if o["lang"] == lang), None)
        if not o:
            if _split_lang(lang)[1] or scan_seg:
                nexus_cli.fail("Cette version des scans n'existe plus sur le site")
            o = {"seg": "scan", "folder": lang}          # page unreadable: the usual scans
        chapters = get_chapters(f"{base}/{o['seg']}/{_split_lang(lang)[0].lower()}/")
        if not chapters:
            nexus_cli.fail("Aucun chapitre trouvé")
        by_num = {ch["num"]: ch for ch in chapters}
        wanted = nexus_cli.parse_selection(args.chapters, list(by_num))
        for i, n in enumerate(wanted, 1):
            stats[_download_chapter_json(by_num[n], root, o["folder"], i, len(wanted))] += 1
    nexus_cli.emit("done", **stats)
    return 0 if stats["failed"] == 0 else 2


# ── Latest additions (Nexus: the followed titles are checked as soon as they show here) ──

def latest_cards(html: str) -> list:
    """The home page's « Derniers scans ajoutés » / « Derniers épisodes ajoutés »: one entry per card
    (title slug, the page it links to, « Chapitre 13 à 15 » / « S1 · Épisode 4 », when)."""
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for kind, box_id in (("manga", "containerAjoutsScans"), ("anime", "containerAjoutsAnimes")):
        box = soup.find(id=box_id)
        if not box:
            continue
        for card in box.select(".as-carte"):
            link = card.select_one("a[href]")
            href = (link.get("href") if link else "") or ""
            m = re.search(r"/catalogue/([a-z0-9][a-z0-9-]{0,150})/", card.get("data-url") or href)
            if not m:
                continue
            spans = [x.get_text(" ", strip=True) for x in card.select(".as-carte-info span")]
            when = card.select_one(".as-carte-temps")
            out.append({
                "kind": kind, "slug": m.group(1), "id": f"anisama:{kind}:{m.group(1)}",
                "path": re.sub(r"^https?://[^/]+", "", href),
                "info": next((x for x in spans if not when or x != when.get_text(" ", strip=True)), ""),
                "when": when.get_text(" ", strip=True) if when else "",
            })
    return out


def json_latest():
    r = get(BASE_URL + "/")
    if not r:
        nexus_cli.fail("Page d'accueil d'anime-sama injoignable")
    cards = latest_cards(r.text)
    if not cards:
        nexus_cli.fail("Derniers ajouts introuvables sur la page d'accueil (le site a changé ?)")
    for card in cards:
        nexus_cli.emit("latest", **card)


def json_main():
    args = nexus_cli.parser("anisama.py — mode Nexus").parse_args()
    try:
        if args.latest:
            json_latest()
            nexus_cli.emit("done")
        elif args.refresh_catalogue:
            json_refresh_catalogue()
            nexus_cli.emit("done")
        elif args.search is not None:
            json_search(args.search, args.limit)
            nexus_cli.emit("done")
        elif args.details:
            json_details(args.details)
            nexus_cli.emit("done")
        else:
            sys.exit(json_download(args))
    except ValueError as e:
        nexus_cli.fail(str(e))


if __name__ == "__main__":
    if JSON_MODE:
        json_main()
    else:
        try:
            main()
        except KeyboardInterrupt:
            print("\n\nAu revoir !")
