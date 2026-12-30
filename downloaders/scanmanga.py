#!/usr/bin/env python3
"""
scanmanga.py — mangas, manhwas and webtoons in French from www.scan-manga.com, into the Scans library.

    X='xvfb-run -a --server-args="-screen 0 1920x1080x24"'      (a server without a screen; without it, as Nexus
                                                                 does, the script starts Xvfb itself: `screen`)
    $X python3 scanmanga.py                        menu (search, choose, download)
    $X python3 scanmanga.py --json --search Q      JSON Lines for Nexus
    $X python3 scanmanga.py --json --details scanmanga:manga:11446~Warning-Beware-of-the-Dog
    $X python3 scanmanga.py --json --download scanmanga:manga:11446~Warning-Beware-of-the-Dog --chapters 1-3 --dest /media/scans
    $X python3 scanmanga.py --json --latest        the chapters the home page just added
    $X python3 scanmanga.py --json --verify        Cloudflare's check, shown to a person (taps read on stdin)

Dependencies: pip install nodriver curl_cffi beautifulsoup4 (and Google Chrome or Chromium; Xvfb).

The site is behind Cloudflare, so there are two ways to read it:
  • a real Chrome (nodriver, never headless, profile kept in data/scanmanga_profile) opens the page;
    its cookies (cf_clearance…) and User-Agent are kept in data/scanmanga_session.json;
  • curl_cffi then reads pages and pictures with that session, quickly. A 403 / 503 opens Chrome again
    on the refused page and goes on with the new session (MAX_RENEWALS times a run).
The session only holds for the browser that got it: the same User-Agent AND the same client hints
(sec-ch-ua…), from the same address. Both say what Chrome really is, a computer's: shown as a phone (for the
m.scan-manga.com pages), Cloudflare asked its owner to tick the box again and again (December 2026).
When Cloudflare wants a person to tick its box, this script does not do it: it leaves the window open
for a while (SCANMANGA_WAIT seconds) and says so. Ticked once by its owner, the profile and the session keep it for
the next runs: from Nexus (`--verify`: the window is shown there, the owner's taps are passed on to it, nothing else
is: `Person`), or in the menu through « ssh -X » (downloaders/README.md).

A title: scanmanga:manga:<number>~<name>, its page /<number>/<name>.html. Each chapter is saved as a
.cbz (its pages as they are, nothing re-encoded):
  <dest>/<Titre>/VF/Chapitre 12.cbz
in the manga's folder already there, whichever site it came from (nexus_cli.manga_folder); a chapter
there in any form is skipped. Left out: novels (text), « Extra » chapters without a number of their own,
and chapters with a padlock, which are a link to their publisher's site. <dest>/<Titre>/.nexus.json (« scan_manga ») says where it comes from.
"""

import nexus_cli

JSON_MODE = nexus_cli.early_json()

import asyncio
import base64
import fcntl
import json
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from curl_cffi import requests

SITE = "https://www.scan-manga.com"
SEARCH_URL = "https://bqj.scan-manga.com/search/quick.json"     # called by the site's own search box (js/main.js)
IMAGES = "https://static.scan-manga.com/img/manga/"
SITE_NAME = "scan-manga"
SOURCE = "scanmanga"
DOWNLOAD_DIR = Path("/media/scans")
DATA = nexus_cli.HERE / "data"
PROFILE = DATA / "scanmanga_profile"
SESSION_FILE = DATA / "scanmanga_session.json"
LOCK_FILE = DATA / "scanmanga.lock"
CHECK_FILE = DATA / "scanmanga_check.json"      # the page Cloudflare last wanted a person on, the chapters to read after it
READ_DIR = DATA / "scanmanga_read"              # the chapters read in the window a person passed the check in, for their download

TIMEOUT = 40
WORKERS = 3                 # pictures at once: gentle with the site
CHROME_START = 25           # seconds Chrome has to start: a busy server, all the sites searched at once
MAX_RENEWALS = 3            # Chrome opened again in one run, at most
ID_RE = re.compile(r"scanmanga:manga:(\d{1,8}(?:-\d{1,8})?)~([A-Za-z0-9][A-Za-z0-9_.-]{0,200})")
TITLE_PATH = re.compile(r"^/(\d{1,8}(?:-\d{1,8})?)/([A-Za-z0-9][A-Za-z0-9_.-]{0,200})\.html$")
CHAPTER_PATH = re.compile(r"^/lecture-en-ligne/[^/?#]+_(\d+)\.html$")


class SiteError(RuntimeError):
    """The site cannot be read; the message is shown as it is."""


class CheckNeeded(SiteError):
    """Cloudflare wants a person: nothing more can be read until one ticked its box."""


# ── Session: Chrome passes Cloudflare, curl_cffi uses what it got ─────────────

def is_snap(path):
    """Ubuntu's chromium (a snap, or the script that starts it): shut in its own folders, it cannot keep our profile."""
    real = os.path.realpath(path)
    if real.startswith("/snap/") or os.path.basename(real) == "snap":
        return True
    try:
        with open(real, "rb") as f:
            head = f.read(4096)
        return head.startswith(b"#!") and b"/snap/" in head
    except OSError:
        return False


def chrome_path():
    """The Chrome to use: SCANMANGA_CHROME, the system's, else the Chromium Playwright installed for the other scripts."""
    if os.environ.get("SCANMANGA_CHROME"):
        return os.environ["SCANMANGA_CHROME"]
    for name in ("google-chrome-stable", "google-chrome", "chromium", "chromium-browser"):
        path = shutil.which(name)
        if path and not is_snap(path):
            return path
    root = Path(os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or Path.home() / ".cache" / "ms-playwright")
    found = sorted(root.glob("chromium-*/chrome-linux*/chrome"))
    if not found:
        raise SiteError("Chrome est introuvable : installe Google Chrome ou Chromium (ou indique-le dans SCANMANGA_CHROME)")
    return str(found[-1])


# What Chrome says it is, asked to itself: curl_cffi says the same
IDENTITY = """JSON.stringify({ua: navigator.userAgent, brands: (navigator.userAgentData || {}).brands || [],
  platform: (navigator.userAgentData || {}).platform || 'Linux'})"""


def identity(said):
    """The headers of that Chrome, from what IDENTITY gives."""
    return {
        "User-Agent": said["ua"],
        "sec-ch-ua": ", ".join(f'"{b["brand"]}";v="{b["version"]}"' for b in said["brands"]),
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": f'"{said["platform"]}"',
    }


def session_headers(session):
    return {**session["headers"], "Accept-Language": "fr-FR,fr;q=0.9", "Referer": SITE + "/"}


# What the page in Chrome is: 'ok', 'check' (Cloudflare's), 'blocked' (refused, no check to pass), 'error', 'loading'.
# By the answer's status: Cloudflare leaves its variables (_cf_chl_opt) in the pages it lets through too
PAGE_STATE = """(() => {
  if (location.protocol === 'chrome-error:') return 'error'
  if (document.readyState === 'loading' || !location.protocol.startsWith('http')) return 'loading'
  const status = (performance.getEntriesByType('navigation')[0] || {}).responseStatus || 0
  if (document.querySelector('#cf-error-details')) return 'blocked'
  if (status === 403 || status === 503 || document.querySelector('script[src*="/orchestrate/chl_page"]')) return 'check'
  return status >= 500 ? 'error' : 'ok'
})()"""


@contextmanager
def screen():
    """The screen Chrome needs: this session's (a desktop, xvfb-run), else one in memory while it runs. Nexus starts
    the script without any; most runs only need the session kept, so it is started with Chrome, not with the script."""
    if os.environ.get("DISPLAY"):
        yield
        return
    if not shutil.which("Xvfb"):
        raise SiteError("Aucun écran pour Chrome : installe Xvfb (sudo apt-get install -y xvfb)")
    out, into = os.pipe()
    xvfb = subprocess.Popen(["Xvfb", "-displayfd", str(into), "-screen", "0", "1920x1080x24", "-nolisten", "tcp"],
                            pass_fds=(into,), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.close(into)
    try:
        with os.fdopen(out) as f:
            number = f.readline().strip()       # the first free one, told once ready; nothing when it could not start
        if not number:
            raise SiteError("Xvfb ne démarre pas")
        os.environ["DISPLAY"] = f":{number}"
        yield
    finally:
        os.environ.pop("DISPLAY", None)
        xvfb.terminate()
        try:
            xvfb.wait(5)
        except subprocess.TimeoutExpired:
            xvfb.kill()
            xvfb.wait()


def wait_seconds():
    try:
        return max(10, int(os.environ.get("SCANMANGA_WAIT") or (45 if JSON_MODE else 300)))
    except ValueError:
        return 45


def _launch(args, log):
    """Chrome with these arguments, once it answers → its process; None when it stopped by itself (`log` says why).
    nodriver only waits for it 3 seconds, and does not say what went wrong."""
    port = next(a.split("=")[1] for a in args if a.startswith("--remote-debugging-port="))
    chrome = subprocess.Popen([chrome_path(), *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=log)
    local = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    end = time.monotonic() + CHROME_START
    while time.monotonic() < end:
        if chrome.poll() is not None:
            return None
        try:
            local.open(f"http://127.0.0.1:{port}/json/version", timeout=2).close()
            return chrome
        except OSError:
            time.sleep(0.25)
    _stop(chrome)
    raise SiteError(f"Chrome n'a pas démarré en {CHROME_START} s (serveur trop chargé ?)")


def _stop(chrome):
    chrome.terminate()
    try:
        chrome.wait(5)
    except subprocess.TimeoutExpired:
        chrome.kill()
        chrome.wait()


def free_profile():
    """The profile, left locked by a run that was killed: its Chrome, if still there, is stopped, its locks go.
    Only under LOCK_FILE: no other run is using it."""
    lock = PROFILE / "SingletonLock"            # a link to « <machine>-<pid> »
    try:
        pid = int(os.readlink(lock).rpartition("-")[2])
        ours = f"--user-data-dir={PROFILE}".encode() in Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        if ours:                                # never another program that got the same number since
            os.kill(pid, signal.SIGTERM)
            for _ in range(20):
                time.sleep(0.25)
                os.kill(pid, 0)
            os.kill(pid, signal.SIGKILL)
    except (OSError, ValueError):               # no lock, or that Chrome is gone
        pass
    for name in ("SingletonLock", "SingletonCookie", "SingletonSocket"):
        (PROFILE / name).unlink(missing_ok=True)


def small_shm(path="/dev/shm"):
    """Less than 512 MB of shared memory (small servers, containers): Chrome crashes on long pages, it uses files then."""
    try:
        s = os.statvfs(path)
        return s.f_bavail * s.f_frsize < 512 * 1024 ** 2
    except OSError:
        return True


def start_chrome(config):
    """Chrome for this nodriver configuration. Its sandbox is kept where the system lets it be; Ubuntu 24.04 refuses
    it to a browser it does not know (Playwright's): without it then, as Playwright always does."""
    free_profile()
    shm = ["--disable-dev-shm-usage"] if small_shm() else []
    with tempfile.TemporaryFile() as log:
        for extra in ([], ["--no-sandbox"]):
            chrome = _launch([*config(), *extra, *shm], log)
            if chrome:
                return chrome
            log.seek(0)
            said = log.read().decode("utf-8", "replace")
            if "sandbox" not in said.lower():
                break
            log.seek(0)
            log.truncate()
    lines = [re.sub(r"^\[[^\]]*\]\s*", "", x).strip() for x in said.splitlines() if x.strip()]
    print("\n".join(lines[-20:]))
    why = next((x for x in lines if re.search(r"error|cannot|failed|missing|unable", x, re.I)), lines[-1] if lines else "sans rien dire")
    raise SiteError(f"Chrome s'est arrêté au démarrage : {why[:200]}")


PERSON_WAIT = 300           # seconds a person has in front of the check
WINDOW = (500, 620)         # the window shown on a phone: at its usual size, the box would be tiny


class Person:
    """Someone in front of Nexus (`--verify`): sees the window (« screen » lines) and touches it (stdin, a line
    {"x", "y"} per tap, from 0 to 1). Each click is one of their taps, where they put it: the script makes none."""

    def __init__(self, taps=None):
        self.taps, self.shown = queue.Queue(), None
        threading.Thread(target=self._listen, args=(taps or sys.stdin,), daemon=True).start()

    def _listen(self, lines):
        for line in lines:
            try:
                d = json.loads(line)
                x, y = float(d["x"]), float(d["y"])
            except (ValueError, KeyError, TypeError):
                continue
            if 0 <= x <= 1 and 0 <= y <= 1:
                self.taps.put((x, y))

    async def turn(self, tab):
        """Their taps passed on, then the window as it is now (when it changed)."""
        from nodriver import cdp
        w, h = json.loads(await tab.evaluate("JSON.stringify([innerWidth, innerHeight])"))
        while not self.taps.empty():
            x, y = self.taps.get()
            at = {"x": x * w, "y": y * h}
            await tab.send(cdp.input_.dispatch_mouse_event("mouseMoved", **at))
            for kind in ("mousePressed", "mouseReleased"):
                await tab.send(cdp.input_.dispatch_mouse_event(kind, **at, button=cdp.input_.MouseButton.LEFT, click_count=1))
        # Never answered when the page is replaced meanwhile (the box just ticked): not waited for then
        image = await asyncio.wait_for(tab.send(cdp.page.capture_screenshot(format_="jpeg", quality=60)), 3)
        if image != self.shown:
            self.shown = image
            nexus_cli.emit("screen", image=image, width=w, height=h)


async def _resize(tab, width, height):
    from nodriver import cdp
    window, _ = await tab.send(cdp.browser.get_window_for_target())
    await tab.send(cdp.browser.set_window_bounds(window, cdp.browser.Bounds(width=width, height=height)))


async def _browse(url, read=None, person=None):
    """Opens `url` in Chrome, waits for Cloudflare to let it through (`person`: someone who can tick its box)
    → (session, what `read(tab)` gives)."""
    import nodriver
    from nodriver import cdp
    PROFILE.mkdir(parents=True, exist_ok=True)
    config = nodriver.Config(headless=False, user_data_dir=str(PROFILE), browser_executable_path=chrome_path(),
                             sandbox=os.geteuid() != 0, lang="fr-FR", host="127.0.0.1", port=nodriver.util.free_port())
    chrome = start_chrome(config)
    browser = None
    try:
        browser = await nodriver.start(config)      # host and port given: it joins that Chrome
        tab = browser.main_tab
        if person:
            await _resize(tab, *WINDOW)
        await tab.send(cdp.page.navigate(url))
        end = time.monotonic() + (PERSON_WAIT if person else wait_seconds())
        state, told = "loading", False
        while True:
            await asyncio.sleep(0.4 if person else 1)
            try:
                state = await tab.evaluate(PAGE_STATE)
                if person and state == "ok" and await tab.evaluate("location.hostname") != urlparse(url).hostname:
                    state = "loading"               # a link of the check's page was touched: back to it
                    await tab.send(cdp.page.navigate(url))
                elif person and state == "check":
                    await person.turn(tab)
            except Exception:       # the page is being replaced
                state = "loading"
            if state in ("ok", "blocked", "error"):
                break
            if state == "check" and not told:
                told = True
                print("Cloudflare vérifie le navigateur…" + ("" if JSON_MODE else " (coche la case dans la fenêtre s'il le demande)"))
            if time.monotonic() > end:
                break
        if state == "blocked":
            raise SiteError("Cloudflare refuse l'adresse de ce serveur")
        if state == "error":
            raise SiteError(f"{SITE_NAME} injoignable (Chrome n'ouvre pas la page)")
        if state != "ok" and person:
            raise CheckNeeded("La vérification n'a pas été faite à temps : réessaie")
        if state != "ok":
            raise CheckNeeded("Cloudflare demande une vérification : touche « Vérifier » dans Téléchargements" if JSON_MODE else
                              "Cloudflare demande une vérification humaine — coche la case une fois dans la fenêtre "
                              "de Chrome (« ssh -X », voir downloaders/README.md), la session est gardée ensuite")
        try:
            extra = await read(tab) if read else None
        except LookupError as e:    # the chapter fails, the session is good: kept all the same
            extra = e
        # After the reading: the last cookies the site gave
        host = urlparse(SITE).hostname
        for _ in range(8):          # the cookie comes just after the page
            jar = await browser.cookies.get_all()
            cookies = {k.name: k.value for k in jar
                       if host == k.domain.lstrip(".") or host.endswith("." + k.domain.lstrip("."))}
            if "cf_clearance" in cookies:
                break
            await asyncio.sleep(0.5)
        headers = identity(json.loads(await tab.evaluate(IDENTITY)))
        return {"headers": headers, "cookies": cookies, "at": time.time()}, extra
    finally:
        if person and browser:      # the profile remembers the window: its usual size for the next runs
            try:
                await asyncio.wait_for(_resize(browser.main_tab, 1280, 1000), 3)
            except Exception:
                pass
        try:                        # closed properly: the profile keeps its cookies
            await asyncio.wait_for(browser.connection.send(cdp.browser.close()), 3)
        except Exception:
            pass
        try:
            await asyncio.to_thread(chrome.wait, 5)
        except subprocess.TimeoutExpired:
            _stop(chrome)


class Session:
    """The session shared by the threads of this run, and through its file by the other runs."""

    def __init__(self):
        self.data = None
        self.http = requests.Session(impersonate="chrome")
        self.lock = threading.RLock()
        self.renewals = 0

    def saved(self):
        try:
            d = json.loads(SESSION_FILE.read_text(encoding="utf-8"))
            return d if d["headers"]["User-Agent"] and isinstance(d["cookies"], dict) and d["at"] else None
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def save(self):
        DATA.mkdir(parents=True, exist_ok=True)
        part = nexus_cli.part_path(SESSION_FILE)
        fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)      # cookies: this account only
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(self.data, f)
        nexus_cli.finish(part, SESSION_FILE)

    def current(self):
        with self.lock:
            if not self.data:
                self.data = self.saved()
            if not self.data:
                self.browse(SITE + "/")
            return self.data

    def renew(self, refused, url):
        """A new session after a 403 / 503 got with `refused`; another thread's or run's when there is one already."""
        with self.lock:
            if self.data is not refused:
                return
            print(f"{SITE_NAME} : session refusée, il en faut une autre")
            self.browse(url, since=refused["at"])

    def browse(self, url, read=None, since=0, person=None):
        """Chrome on `url` (one at a time: they share the profile); its session is kept → what `read` gives.
        Without `read`, a session another run got after `since` does as well, and Chrome stays closed (never with a
        `person`: they came for the check)."""
        with self.lock:
            if self.renewals >= MAX_RENEWALS and not read:
                raise SiteError(f"{SITE_NAME} refuse les sessions l'une après l'autre : réessaie plus tard")
            DATA.mkdir(parents=True, exist_ok=True)
            with open(LOCK_FILE, "w") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                if not read and not person:
                    saved = self.saved()        # got while this run waited for its turn
                    if saved and saved["at"] > since:
                        self.data = saved
                        return None
                    self.renewals += 1
                try:
                    with screen():
                        self.data, extra = asyncio.run(_browse(url, read, person) if person else _browse(url, read))
                except CheckNeeded:
                    if not person:
                        CHECK_FILE.write_text(json.dumps({"url": url}), encoding="utf-8")
                    raise
                except SiteError:
                    raise
                except ImportError:
                    raise SiteError("nodriver n'est pas installé (pip install nodriver)")
                except Exception as e:
                    raise SiteError(f"Chrome ne démarre pas ou s'est arrêté ({type(e).__name__} : {str(e).strip()[:200]})")
                self.save()             # each time Chrome opens, a chapter's reader too: the freshest session
            if isinstance(extra, LookupError):
                raise extra
            return extra

    def get(self, url, session, **kwargs):
        headers = {**session_headers(session), **kwargs.pop("headers", {})}
        # The cookies are given with each request: pictures come from other hosts than the site
        return self.http.get(url, headers=headers, cookies=session["cookies"], timeout=TIMEOUT, **kwargs)


SESSION = Session()


def get(path, tries=3, page=None, **kwargs):
    """GET with the session; None for a 404. 403 / 503: a new session from Chrome (on `page`, else the
    address itself), then again. Raises SiteError when it keeps failing."""
    url = path if path.startswith("http") else SITE + path
    last = None
    for attempt in range(tries):
        session = SESSION.current()
        try:
            r = SESSION.get(url, session, **kwargs)
        except requests.exceptions.RequestException as e:
            last = e
        else:
            if r.status_code == 404:
                return None
            if r.status_code == 200 or (kwargs.get("allow_redirects") is False and 300 <= r.status_code < 400):
                return r
            last = f"erreur {r.status_code}"
            if r.status_code in (403, 503):
                if attempt + 1 < tries:
                    SESSION.renew(session, page or url)
                continue
        if attempt + 1 < tries:
            time.sleep(1.5 * (attempt + 1))
    raise SiteError(f"{SITE_NAME} injoignable ({last})")


def soup(html):
    return BeautifulSoup(html or "", "html.parser")


# ── Titles ────────────────────────────────────────────────────────────────────

def text_of(node):
    return re.sub(r"\s+", " ", node.get_text(" ", strip=True)).strip() if node else ""


def safe_name(text):
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", str(text or ""))
    return re.sub(r"\s+", " ", text).strip(" .")[:150] or "Manga"


def title_id(href):
    """/11446/Warning-Beware-of-the-Dog.html → scanmanga:manga:11446~Warning-Beware-of-the-Dog; else None."""
    m = TITLE_PATH.match(urlparse(str(href or "")).path)
    return f"scanmanga:manga:{m.group(1)}~{m.group(2)}" if m else None


def parse_id(id_):
    m = ID_RE.fullmatch(id_ or "")
    if not m:
        nexus_cli.fail(f"Identifiant invalide : {id_}")
    return m.group(1), m.group(2)


def chapter_number(label):
    """« Chapitre 41 », « Ch. 41 » → 41, « T.10 Ch. 6.5 » → 6.5, « Ch. 4-2 » → 4.2; None for « Ch. Extra 36 »,
    and for « Ch. 4-12 »: Nexus' chapters have one decimal (4.12 is not one, and 4.10 would be 4.1)."""
    m = re.search(r"\bCh(?:apitre)?\.?\s*(\d+)(?:[.,-](\d+))?\b", label or "", re.I)
    if not m:
        return 1 if re.search(r"one[\s-]?shot", label or "", re.I) else None
    if m.group(2) and len(m.group(2)) > 1:
        return None
    return float(f"{m.group(1)}.{m.group(2)}") if m.group(2) else int(m.group(1))


def chapter_list(page):
    """The chapters the site itself shows: [{num, name, title, url}], first to last. A number twice: the
    newest one (the page lists them newest first)."""
    out = {}
    for row in page.select("li.chapitre"):
        name = row.select_one("div.chapitre_nom")
        link = name.select_one("a[href]") if name else None
        url = urljoin(SITE + "/", link["href"]) if link else ""
        # A padlock: the link goes to the publisher's own site
        if urlparse(url).hostname != urlparse(SITE).hostname or not CHAPTER_PATH.match(urlparse(url).path):
            continue
        num = chapter_number(text_of(link))
        if num is None or num in out:
            continue
        out[num] = {"num": num, "name": f"Chapitre {num}", "url": url,
                    # « Chapitre 1 : L'humaine exorciste », the number alone in the link
                    "title": re.sub(r"^[\s:–-]+", "", text_of(name).removeprefix(text_of(link)))}
    return [out[n] for n in sorted(out)]


def title_info(number, slug):
    """{title, names, year, poster, description, chapters} of a title's page."""
    r = get(f"/{number}/{slug}.html")
    page = soup(r.text if r is not None else "")
    heading = page.select_one('[itemprop~="headline"]')
    if not heading:
        raise LookupError("Ce titre n'est plus sur le site")
    title = text_of(heading)
    # The other names stand one inside the other (the page closes them wrong): the first text of each is its own
    others = [str(n.find(string=True) or "") for n in page.select('[itemprop~="alternativeHeadline"]')]
    names = [title] + [re.sub(r"\s+", " ", n).strip(" ,") for n in others]
    facts = [text_of(li) for li in page.select(".contenu_texte_fiche_technique li")]
    year = next((int(f) for f in facts if re.fullmatch(r"(?:19|20)\d{2}", f)), None)
    img = page.select_one('img[itemprop~="image"]')
    chapters = chapter_list(page)
    links = [a["href"] for a in page.select("li.chapitre div.chapitre_nom a[href]")]
    return {"title": title, "names": list(dict.fromkeys(n for n in names if n)), "year": year,
            "poster": urljoin(SITE + "/", img["src"]) if img and img.get("src") else None,
            "description": text_of(page.select_one('p[itemprop~="description"]')) or None,
            "locked": sum(urlparse(urljoin(SITE + "/", h)).hostname != urlparse(SITE).hostname for h in links),
            "chapters": chapters}


def target_folder(dest, number, title, folder=None):
    """The manga's folder in `dest`, whichever site its chapters came from (--folder: the library title's)."""
    def mine(hint):
        h = hint.get("scan_manga")
        return isinstance(h, dict) and h.get("number") == number
    return nexus_cli.manga_folder(dest, title, safe_name(title), folder, mine)


# ── Search ────────────────────────────────────────────────────────────────────

STATUS = {1: "En cours", 2: "En pause", 3: "Terminé", 4: "One Shot"}


def quick_search(term):
    r = get(SEARCH_URL, params={"term": term}, page=SITE + "/",
            headers={"Accept": "*/*", "Content-Type": "application/json; charset=UTF-8", "Origin": SITE,
                     "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-site"})
    try:
        found = r.json() if r is not None else {}
        if found == []:         # its answer when it finds nothing
            return []
        return [t for t in found.get("title") or [] if isinstance(t, dict)]
    except (ValueError, AttributeError):
        raise SiteError("Réponse de la recherche illisible (le site a changé ?)")


def search_results(query, limit=0):
    # Nothing of that name: its longest word alone, then the beginning of it (« hells paradise », « berserck »)
    word = max(nexus_cli.words_of(query), key=len, default="")
    out = []
    for term in dict.fromkeys((query, word, word[:5])):
        if out or len(term) < 3 and term != query:
            break
        for t in quick_search(term):
            id_ = title_id(t.get("url"))
            if not id_ or t.get("type") == "Novel" or t.get("statut") == 5:       # 5: taken off the site
                continue
            close = nexus_cli.closeness(query, (t.get("nom_match"), t.get("nom")))
            if close < nexus_cli.CLOSE:
                continue
            last = t.get("l_ch")
            facts = (t.get("type"), STATUS.get(t.get("statut")), t.get("v_l_ch"), f"Ch. {last}" if last not in (None, "") else None)
            out.append({"id": id_, "title": t.get("nom_match") or t.get("nom"), "close": close,
                        "poster_url": urljoin(IMAGES, t["image"]) if t.get("image") else None, "year": None,
                        "description": " · ".join(x for x in facts if x) or None})
    out.sort(key=lambda x: -x.pop("close"))
    return out[: (limit or 20)]


def json_search(query, limit):
    for r in search_results(query, limit):
        nexus_cli.emit("result", source=SOURCE, kind="manga", langs=["VF"], **r)


# ── Details ───────────────────────────────────────────────────────────────────

def json_details(id_, dest=None, folder=None):
    number, slug = parse_id(id_)
    try:
        info = title_info(number, slug)
    except LookupError as e:
        nexus_cli.fail(str(e))
    root = target_folder(dest or DOWNLOAD_DIR, number, info["title"], folder) / "VF"
    chapters = [{"n": c["num"], "pages": None, "label": c["name"] + (f" · {c['title']}" if c["title"] else ""),
                 "downloaded": nexus_cli.chapter_there(root, c["name"]) is not None} for c in info["chapters"]]
    nexus_cli.emit("details", id=id_, kind="manga", title=info["title"], poster_url=info["poster"], year=info["year"],
                   description=info["description"], langs=[{"lang": "VF", "label": "VF", "chapters": chapters}])


# ── A chapter's pages ─────────────────────────────────────────────────────────

LAZY = ("data-src", "data-original", "data-lazy", "data-lazy-src", "src")

# Every picture of the reader, what its lazy loading holds back included; `count`: the number of pages it says it has
READER = """JSON.stringify({
  images: [...document.images].map((i) => ({
    urls: %s.map((a) => i.getAttribute(a)).filter(Boolean), w: i.naturalWidth, h: i.naturalHeight })),
  count: Math.max(0, ...[...document.querySelectorAll('select:not(#select_chapter)')].map((s) =>
    [...s.options].every((o, n) => new RegExp('(^|\\\\D)' + (n + 1) + '(\\\\D|$)').test(o.textContent)) ? s.options.length : 0)),
})""" % json.dumps(LAZY)


def public_image(url):
    """An http(s) address of a real host: never this machine nor the local network."""
    u = urlparse(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        return False
    if u.netloc == urlparse(SITE).netloc:
        return True
    # The name resolved too: a host of the page's choice whose address is local is refused (nexus_cli)
    return "@" not in u.netloc and nexus_cli.public_host(u.hostname)


def pick_pages(images, base):
    """The chapter's pages among a page's pictures [{urls, w, h}]: a chapter's are all in one folder of the
    image host, so the folder with the most of them (the site's own drawings, ads and small pictures aside)."""
    folders = {}
    for image in images:
        for raw in image.get("urls") or []:
            url = urljoin(base, raw.strip())
            if not public_image(url) or url.startswith("https://static.scan-manga.com/") \
                    or not re.search(r"\.(jpe?g|png|webp|avif)$", urlparse(url).path, re.I):
                continue        # data: placeholder, blob:… the next attribute
            if image.get("w") and image.get("h") and min(image["w"], image["h"]) > 1 and image["w"] < 250:
                break           # a loaded thumbnail
            pages = folders.setdefault(url.split("?")[0].rsplit("/", 1)[0], [])
            if url not in pages:
                pages.append(url)
            break
    return max(folders.values(), key=len, default=[])


def static_pages(html, base):
    return pick_pages([{"urls": [i.get(a) for a in LAZY if i.get(a)]} for i in soup(html).find_all("img")], base)


# The site's reader (December 2026): a box per page, its picture made in the page (blob:, no address to ask) as one comes near.
# → {data} its bytes as the site made them, {png} drawn again if the page let them go, {url} an ordinary picture, else {none}
BOXES = ".image-container"
BOX_PAGE = """(async () => {
  const box = document.querySelectorAll(%s)[%d]
  let img = null
  for (let i = 0; i < %d; i++) {
    if (i %% 8 === 0) box.scrollIntoView()
    img = [...box.querySelectorAll('img')].find((x) => /^(blob|https?):/.test(x.src) && x.complete && x.naturalWidth > 1)
    if (img) break
    await new Promise((r) => setTimeout(r, 250))
  }
  if (!img) return JSON.stringify({none: box.outerHTML.slice(0, 200)})
  if (!img.src.startsWith('blob:')) return JSON.stringify({url: img.src})
  const text = (blob) => new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result.split(',')[1]); f.readAsDataURL(blob) })
  try { return JSON.stringify({data: await text(await (await fetch(img.src)).blob())}) } catch { /* let go by the page once shown */ }
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  c.getContext('2d').drawImage(img, 0, 0)
  return JSON.stringify({png: await text(await new Promise((ok) => c.toBlob(ok, 'image/png')))})
})()"""
PAGE_WAIT = 40              # seconds a page of the reader has to show
# What the site says over its reader: « Ce chapitre n'est pas disponible (503) », or ''. Before a title « réservé à un
# public averti » (Berserk…) it asks « OK » / « Annuler », and loads no page until then: whoever asked for it said yes.
NOTICE = """(() => {
  const seen = (what) => [...document.querySelectorAll(what)].filter((e) => e.offsetWidth)
  const [ok] = seen('.oui-avertissement-btn')
  if (ok && seen('.non-avertissement-btn').length) { ok.click(); return '' }
  return seen('[class*="avertissement"] p').map((p) => p.textContent.trim()).filter(Boolean).join(' ').slice(0, 200)
})()"""


async def _read_boxes(tab, progress=None):
    """In Chrome, on a chapter: each page of the site's reader, in order → [bytes or address]; [] for another reader.
    One that does not come fails the chapter: never one cut short."""
    count, pages, told = 0, [], 0
    for _ in range(20):         # the reader is made just after the page
        count = await tab.evaluate(f"document.querySelectorAll({json.dumps(BOXES)}).length")
        if count or told > 4:
            break
        told += bool(await tab.evaluate(NOTICE))
        await asyncio.sleep(0.5)
    while len(pages) < count:
        n = len(pages)
        got = json.loads(await tab.evaluate(BOX_PAGE % (json.dumps(BOXES), n, PAGE_WAIT * 4), await_promise=True))
        page = got.get("url") or base64.b64decode(got.get("data") or got.get("png") or "")
        if not page or (isinstance(page, bytes) and not image_ext(page)):
            raise LookupError(f"La page {n + 1} sur {count} ne s'affiche pas dans le lecteur du site")
        pages.append(page)
        # Read again: a reader may add boxes as one goes down
        count = max(count, await tab.evaluate(f"document.querySelectorAll({json.dumps(BOXES)}).length"))
        if progress:
            progress(len(pages), count)
    said = json.loads(await tab.evaluate(READER))["count"] if pages else 0
    if said > len(pages):
        raise LookupError(f"Le lecteur n'a montré que {len(pages)} page(s) sur {said}")
    return pages


# What a reader whose pages are not found is made of: said in the error, to see what the site changed
SEEN = """(() => {
  const n = {}
  for (const i of document.images) { const k = /^https?:/.test(i.currentSrc) ? new URL(i.currentSrc).hostname : i.currentSrc.split(':')[0] || 'vide'; n[k] = (n[k] || 0) + 1 }
  return Object.entries(n).map(([k, v]) => v + ' ' + k).concat(document.querySelectorAll('canvas').length + ' canvas',
    document.querySelectorAll('iframe').length + ' iframe').join(', ')
})()"""


async def _read_pages(tab):
    """In Chrome, on a chapter: scrolls down as a reader does until no new page shows → (pages, count said, what is seen)."""
    pages, count, quiet, end = [], 0, 0, time.monotonic() + 60
    while time.monotonic() < end and quiet < 4:
        d = json.loads(await tab.evaluate(READER))
        found = pick_pages(d["images"], SITE + "/")
        new = [p for p in found if p not in pages]
        # The page's own order when it still holds them all, else the new ones after (a reader that drops those read)
        pages = found if all(p in found for p in pages) else pages + new
        count = max(count, d["count"])
        bottom = await tab.evaluate("window.scrollBy(0, innerHeight * 3); scrollY + innerHeight >= document.documentElement.scrollHeight - 5")
        quiet = 0 if new or not bottom else quiet + 1
        await asyncio.sleep(0.7)
    said = "" if pages else await tab.evaluate(NOTICE)
    if said:
        raise LookupError(f"scan-manga dit : « {said} »")
    return pages, count, await tab.evaluate(SEEN)


def chapter_pages(url, progress=None):
    """A chapter's pages, in order: their addresses when the page gives them, else what its reader shows in Chrome
    (bytes: `_read_boxes`)."""
    pages = take_read(url)
    if pages:
        return pages
    session = SESSION.current()
    try:
        r = SESSION.get(url, session)
        pages = static_pages(r.text, url) if r.status_code == 200 else []
    except requests.exceptions.RequestException as e:
        print(f"{url}: {e}")
        pages = []
    if len(pages) > 1:
        return pages
    return whole(*SESSION.browse(url, reader(progress)))


def reader(progress=None):
    async def read(tab):
        boxes = await _read_boxes(tab, progress)
        return (boxes, len(boxes), "") if boxes else await _read_pages(tab)
    return read


def whole(pages, count, seen):
    if not pages:
        raise LookupError(f"Pages introuvables dans le lecteur du site (images : {seen})")
    # Never a chapter cut short taken for a whole one
    if count > len(pages):
        raise LookupError(f"Le lecteur n'a montré que {len(pages)} page(s) sur {count}")
    return pages


def read_file(url):
    return READ_DIR / f"{CHAPTER_PATH.match(urlparse(url).path).group(1)}.json"


def keep_read(url, pages):
    READ_DIR.mkdir(parents=True, exist_ok=True)
    part = nexus_cli.part_path(read_file(url))
    part.write_text(json.dumps([{"url": p} if isinstance(p, str) else {"data": base64.b64encode(p).decode()} for p in pages]),
                    encoding="utf-8")
    nexus_cli.finish(part, read_file(url))


def take_read(url):
    """The pages `--verify` read of this chapter, once; None when it did not."""
    try:
        pages = json.loads(read_file(url).read_text(encoding="utf-8"))
        read_file(url).unlink()
        return [p.get("url") or base64.b64decode(p["data"]) for p in pages]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


# ── Download ──────────────────────────────────────────────────────────────────

def emit(kind, **fields):
    """JSON line for Nexus; a short line for a person at the menu."""
    if JSON_MODE:
        nexus_cli.emit(kind, **fields)
    elif kind in ("item_done", "item_skipped"):
        print(f"  ✓ {fields.get('name')}")
    elif kind == "error":
        print(f"  ✗ {fields.get('item') or ''} {fields.get('message')}")


def image_ext(data):
    """The picture's real type by its first bytes; None for anything else (an error page…)."""
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[4:12] in (b"ftypavif", b"ftypavis"):
        return "avif"
    return None


PAGE_MAX_BYTES = 50 * 1024 * 1024


def _fetch_image(url, chapter_url):
    """The picture at a public address, each redirect checked again (public_image), at most PAGE_MAX_BYTES."""
    for _ in range(4):
        if not public_image(url):
            return None
        r = get(url, page=chapter_url, allow_redirects=False, headers={
            "Referer": SITE + "/", "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            "Sec-Fetch-Dest": "image", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Site": "cross-site"})
        if r is None:
            return None
        if 300 <= r.status_code < 400:
            url = urljoin(url, r.headers.get("location") or "")
            continue
        length = r.headers.get("content-length") or ""
        if (length.isdigit() and int(length) > PAGE_MAX_BYTES) or len(r.content) > PAGE_MAX_BYTES:
            return None
        return r
    return None


def fetch_page(url, chapter_url):
    """(bytes, extension) of a page, or None: the session's cookies, its User-Agent and the site as Referer."""
    for _ in range(2):
        r = _fetch_image(url, chapter_url)
        ext = image_ext(r.content) if r is not None else None
        if ext:
            return r.content, ext
    return None


def download_chapter(chapter, folder, index, total):
    item = chapter["name"]
    there = nexus_cli.chapter_there(folder, item)
    if there:
        emit("item_skipped", name=item, reason="exists", path=str(there))
        return "skipped"
    emit("item_start", name=item, index=index, total=total)
    try:
        throttle = nexus_cli.Throttle(0.4)

        def told(page, pages):
            if throttle.ready(page == pages):
                emit("progress", item=item, chapter=index, chapters_total=total, page=page, pages_total=pages)
        urls = chapter_pages(chapter["url"], told)
    except LookupError as e:
        emit("error", message=str(e), item=item, fatal=False)
        return "failed"
    if not urls:
        emit("error", message="Aucune page", item=item, fatal=False)
        return "failed"
    # Pages go to a hidden folder first (kept for a retry), the .cbz is written under a hidden name:
    # the library is rescanned after each chapter, a half chapter must never show up in it
    final = Path(folder) / f"{item}.cbz"
    work = final.with_name(".part-" + final.stem)
    work.mkdir(parents=True, exist_ok=True)

    def one(args):
        i, url = args
        # Read in Chrome: already here, and never mixed with the pages of an earlier try
        for old in work.glob(f"{i:03d}.*"):
            if isinstance(url, bytes):
                old.unlink()
            elif old.stat().st_size > 0:
                return old
        got = (url, image_ext(url)) if isinstance(url, bytes) else fetch_page(url, chapter["url"])
        if not got:
            return None
        dest = work / f"{i:03d}.{got[1]}"
        tmp = dest.with_name(".part-" + dest.name)
        tmp.write_bytes(got[0])
        tmp.replace(dest)
        return dest

    pages = []
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        try:
            for got in pool.map(one, list(enumerate(urls, 1))):
                pages.append(got)
                told(len(pages), len(urls))
        except SiteError as e:
            pool.shutdown(wait=False, cancel_futures=True)
            if isinstance(e, CheckNeeded):      # the next chapters would fail the same: the job stops here
                raise
            emit("error", message=str(e), item=item, fatal=False)
            return "failed"
    missing = sum(1 for p in pages if p is None)
    if missing:
        emit("error", message=f"{missing} page(s) manquante(s)", item=item, fatal=False)
        return "failed"
    part = nexus_cli.part_path(final)
    try:
        with zipfile.ZipFile(part, "w", zipfile.ZIP_STORED) as z:
            for p in pages:
                z.write(p, p.name)
    except OSError as e:
        part.unlink(missing_ok=True)
        emit("error", message=f"Archive : {e}", item=item, fatal=False)
        return "failed"
    nexus_cli.finish(part, final)
    shutil.rmtree(work, ignore_errors=True)
    emit("item_done", name=item, path=str(final))
    return "ok"


def download(id_, selection, dest, folder=None, info=None):
    """The chosen chapters of a title → {ok, failed, skipped}."""
    number, slug = parse_id(id_)
    info = info or title_info(number, slug)
    if not info["chapters"]:
        raise LookupError("Aucun chapitre à télécharger sur le site"
                          + (" : ils se lisent chez leur éditeur" if info["locked"] else ""))
    by_num = {c["num"]: c for c in info["chapters"]}
    wanted = nexus_cli.parse_selection(selection, list(by_num))
    if not wanted:
        raise LookupError("Aucun chapitre choisi")
    root = target_folder(dest, number, info["title"], folder)
    stats = {"ok": 0, "failed": 0, "skipped": 0}
    for i, n in enumerate(wanted, 1):
        try:
            done = download_chapter(by_num[n], root / "VF", i, len(wanted))
        except CheckNeeded:             # one tick for them all: `--verify` reads them in its window
            left = [by_num[m] for m in wanted[i - 1:] if not nexus_cli.chapter_there(root / "VF", by_num[m]["name"])]
            CHECK_FILE.write_text(json.dumps({"url": left[0]["url"], "next": [c["url"] for c in left[1:]]}), encoding="utf-8")
            raise
        stats[done] += 1
        if done != "failed":        # never a folder without a chapter: the library would show an empty title
            nexus_cli.save_title_hint(root, "scan_manga", {"number": number, "id": id_, "names": info["names"]})
    return stats


def json_download(args):
    if args.lang and args.lang != "VF":
        nexus_cli.fail("Langue invalide (VF seulement)")
    try:
        stats = download(args.download, args.chapters, Path(args.dest) if args.dest else DOWNLOAD_DIR, args.folder)
    except LookupError as e:
        nexus_cli.fail(str(e))
    nexus_cli.emit("done", **stats)
    return 0 if stats["failed"] == 0 else 2


# ── Latest chapters ───────────────────────────────────────────────────────────

def latest_cards(html):
    """The home page's new chapters: one card per title and chapter, newest first (novels aside)."""
    out = []
    for card in soup(html).select("div.listing"):
        link = card.select_one("a.nom_manga[href]")
        chapter = card.select_one("a.lel_tchapt[href]")
        id_ = title_id(link["href"]) if link else None
        path = urlparse(chapter["href"]).path if chapter else ""
        if not id_ or not CHAPTER_PATH.match(path) or text_of(link).endswith("(Novel)"):
            continue
        out.append({"kind": "manga", "id": id_, "slug": id_.rpartition(":")[2], "path": path,
                    "info": text_of(chapter), "when": card.get("datetime") or ""})
    return out


def json_latest():
    r = get("/")
    cards = latest_cards(r.text if r is not None else "")
    if not cards:
        nexus_cli.fail("Nouveautés introuvables sur la page d'accueil (le site a changé ?)")
    for card in cards:
        nexus_cli.emit("latest", **card)


READING = 600               # seconds of reading after a check, at most: the chapters left ask again


async def _read_there(tab, urls):
    """The chapters, one after the other in the window Cloudflare let through: opened again, Chrome is asked for
    the box even with the session that passed (December 2026). Stops where the site does not go on."""
    from nodriver import cdp
    end = time.monotonic() + READING
    for i, url in enumerate(urls):
        if i:
            await tab.send(cdp.page.navigate(url))
            state = "loading"
            for _ in range(30):
                await asyncio.sleep(1)
                try:
                    state = await tab.evaluate(PAGE_STATE) if await tab.evaluate("location.href") == url else "loading"
                except Exception:           # the page is being replaced
                    state = "loading"
                if state != "loading":
                    break
            if state != "ok":
                print(f"{url} : {state}")
                return
        try:
            keep_read(url, whole(*await reader()(tab)))
        except LookupError as e:            # its download reads it again, and says why
            print(f"{url} : {e}")
        if time.monotonic() > end:
            return


def json_verify(taps=None):
    """Cloudflare's check shown to a person in Nexus, on the page that wanted it; its session is kept. The chapters that
    waited are read at once in that window; « passed » tells that nobody is needed any more."""
    try:
        d = json.loads(CHECK_FILE.read_text(encoding="utf-8"))
        urls = [str(u) for u in [d["url"], *d.get("next", [])]]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        urls = []
    urls = [u for u in urls if u.startswith(SITE + "/")] or [SITE + "/"]
    shutil.rmtree(READ_DIR, ignore_errors=True)         # of a job that never came back for them

    async def read(tab):
        CHECK_FILE.unlink(missing_ok=True)
        nexus_cli.emit("passed")
        if CHAPTER_PATH.match(urlparse(urls[0]).path):
            try:
                await _resize(tab, 1280, 1000)
                await _read_there(tab, urls)
            except Exception as e:      # passed all the same
                print(f"{type(e).__name__} {e}")
    SESSION.browse(urls[0], read, person=Person(taps))


def json_main():
    args = nexus_cli.parser("scanmanga.py — mode Nexus").parse_args()
    try:
        if args.latest:
            json_latest()
            nexus_cli.emit("done")
        elif args.verify:
            json_verify()
            nexus_cli.emit("done")
        elif args.search is not None:
            json_search(args.search, args.limit)
            nexus_cli.emit("done")
        elif args.details:
            json_details(args.details, args.dest, args.folder)
            nexus_cli.emit("done")
        elif args.download:
            sys.exit(json_download(args))
        else:
            nexus_cli.fail("Action non prise en charge par scan-manga")
    except CheckNeeded as e:
        nexus_cli.emit("error", message=str(e), fatal=True, check=True)     # `check`: Nexus asks its admins, the job waits
        sys.exit(1)
    except (ValueError, RuntimeError) as e:
        nexus_cli.fail(str(e))


# ── Menu ──────────────────────────────────────────────────────────────────────

def menu():
    print("scan-manga.com — mangas, manhwas et webtoons en français\n")
    query = input("Recherche : ").strip()
    if len(query) < 2:
        return
    results = search_results(query)
    if not results:
        print("Aucun résultat.")
        return
    for i, r in enumerate(results, 1):
        print(f"  {i:2d}. {r['title']}" + (f"  — {r['description']}" if r.get("description") else ""))
    choice = input("\nNuméro du titre : ").strip()
    if not choice.isdigit() or not 1 <= int(choice) <= len(results):
        return
    id_ = results[int(choice) - 1]["id"]
    info = title_info(*parse_id(id_))
    for c in info["chapters"]:
        print(f"  {c['name']}" + (f" — {c['title']}" if c["title"] else ""))
    if info["locked"]:
        print(f"  ({info['locked']} chapitre(s) chez l'éditeur, non proposés)")
    sel = (input("\nÀ télécharger (ex. 1-3, 5, all) : ").strip() or "all") if info["chapters"] else "all"
    stats = download(id_, sel, DOWNLOAD_DIR, info=info)
    print(f"\nTerminé : {stats['ok']} téléchargé(s), {stats['skipped']} déjà là, {stats['failed']} en échec")


if __name__ == "__main__":
    if JSON_MODE:
        json_main()
    else:
        try:
            menu()
        except KeyboardInterrupt:
            print("\n\nAu revoir !")
        except (LookupError, ValueError, RuntimeError) as e:
            print(f"✗ {e}")
