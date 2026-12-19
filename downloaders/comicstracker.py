#!/usr/bin/env python3
"""
comicstracker.py — comics in French from comics-tracker.net, into the Scans library.

    python3 comicstracker.py                       menu (search, choose, download)
    python3 comicstracker.py --json --search Q     JSON Lines for Nexus
    python3 comicstracker.py --json --details comics:manga:bone_1995~t
    python3 comicstracker.py --json --download comics:manga:bone_1995~t --chapters 1-3 --dest /media/scans
    python3 comicstracker.py --json --latest       the scantrad issues online now (Nexus follows them)

The site (December 2026, Next.js) reads its comics online without an account: each French edition
(an album « Bone Tome 1 », a kiosk issue « Spider-Man n°1 », a « Scantrad exclusif » issue) has a
folder of pages (`link`). Its public JSON:
  /api/search?q=&scope=vf            the editions matching a search (no scantrad issue)
  /api/editions/by-series?seriesId=  the editions of a series (bone_1995 → bone_1995_t1 … _t11)
  /api/editions/<id>/data            one edition (its `link`)
  /api/r2-proxy/list?prefix64=       the pages of a folder (base64url of `link`), and in the header
                                     x-pages-query the signature that opens them for a day
  /scantrad (page data)              the scantrad series and their issues (number, online or not)
Pages come from the site's image host (images.comics-tracker.net/<page>?<signature>), else
through the site itself (/api/r2-proxy/image?key64=…&<signature>).

A title for Nexus is a group of editions:
  comics:manga:<series>~t   the albums of a series (<series>_t1, _t2…)  « Bone (1995) »
  comics:manga:<series>~n   its numbered issues (<series>_n1, _n2…)     « Spider-Man (2017) »
  comics:manga:<series>~s   a scantrad series of the /scantrad page     « Absolute Batman (Scantrad) »
  comics:manga:<edition>    one album alone (one-shot, collection)      « Batman: Ego »
Each album / issue is saved as a .cbz (its pages as they are, nothing re-encoded):
  <dest>/<Titre>/VF/Tome 1.cbz, Numéro 22.cbz, One-shot.cbz
and <dest>/<Titre>/.nexus.json says where it comes from (the library shows it as a comic, with
its cover). A folder already holding that title (renamed by hand) is used again.
"""

import nexus_cli

JSON_MODE = nexus_cli.early_json()

import base64
import json
import os
import re
import shutil
import sys
import unicodedata
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

import requests

SITE = (os.environ.get("COMICSTRACKER_URL") or "https://comics-tracker.net").rstrip("/")
IMAGES = "https://images.comics-tracker.net"
DOWNLOAD_DIR = Path("/media/scans")
SOURCE = "comics"
SITE_NAME = "comics-tracker"

SESSION = requests.Session()
SESSION.headers.update({
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
})
TIMEOUT = (10, 40)
IMAGE_EXT = re.compile(r"\.(jpe?g|png|webp)$", re.I)
ID_RE = re.compile(r"comics:manga:([a-z0-9][a-z0-9_.-]{0,150})(?:~([tns]))?")
EDITION_ID = re.compile(r"[a-z0-9][a-z0-9_.-]{0,150}")
KIND_LABEL = {"t": "Tome", "n": "Numéro", "s": "Numéro"}


# ── The site ──────────────────────────────────────────────────────────────────

def get(path, params=None, tries=3):
    """GET on the site; None for a 404, raises when it keeps failing."""
    url = path if path.startswith("http") else SITE + path
    last = None
    for attempt in range(tries):
        try:
            r = SESSION.get(url, params=params, timeout=TIMEOUT)
            if r.status_code == 404:
                return None
            if r.status_code < 500 and r.status_code != 429:
                r.raise_for_status()
                return r
            last = RuntimeError(f"{SITE_NAME} : erreur {r.status_code}")
        except requests.RequestException as e:
            last = e
        if attempt + 1 < tries:
            import time
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"{SITE_NAME} injoignable ({last})")


def api(path, params=None):
    r = get(path, params)
    if r is None:
        return None
    try:
        return r.json()
    except ValueError:
        raise RuntimeError(f"{SITE_NAME} : réponse illisible")


def next_data(html):
    """The page's data (Next.js writes it in <script id="__NEXT_DATA__">)."""
    m = re.search(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', html or "", re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(1)).get("props", {}).get("pageProps", {}) or {}
    except ValueError:
        return {}


_SCANTRAD = None


def scantrad_series():
    """The scantrad series of the /scantrad page: [{id, title, image, issues: [{id, number, online, online_at}]}]."""
    global _SCANTRAD
    if _SCANTRAD is None:
        r = get("/scantrad")
        series = next_data(r.text if r is not None else "").get("series") or []
        _SCANTRAD = [s for s in series if isinstance(s, dict) and EDITION_ID.fullmatch(str(s.get("id") or ""))]
    return _SCANTRAD


def b64(text):
    return base64.urlsafe_b64encode(text.encode("utf-8")).decode("ascii").rstrip("=")


def cover_url(image, width=600):
    """The site's resized cover (JPEG) for an `image` path of its data."""
    if not image or not isinstance(image, str):
        return None
    return f"{SITE}/api/image-proxy/image/{quote(image.lstrip('/'), safe='/')}?w={width}"


# ── Titles ────────────────────────────────────────────────────────────────────

def norm(text):
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def clean_title(title):
    """« Bone Tome 2: La Grande Course » → « Bone »; « Absolute Flash #22 (Scantrad exclusif) » → « Absolute Flash »."""
    t = re.sub(r"\s*\(scantrad[^)]*\)\s*", " ", str(title or ""), flags=re.I).strip()
    t = re.split(r"\s+(?:tome|t\.|vol\.?|volume|n°|no\.|#)\s*\d+\b", t, maxsplit=1, flags=re.I)[0]
    return re.sub(r"\s+", " ", t).strip(" :-–") or str(title or "").strip()


def subtitle(title):
    """« Bone Tome 2: La Grande Course » → « La Grande Course »; nothing for « Spider-Man n°3 »."""
    m = re.search(r"(?:tome|t\.|vol\.?|volume|n°|#)\s*\d+\s*:\s*(.+)$", str(title or ""), re.I)
    return re.sub(r"\s*\(scantrad[^)]*\)\s*$", "", m.group(1), flags=re.I).strip() if m else None


def year_of(series_id):
    m = re.search(r"_((?:19|20)\d{2})$", series_id or "")
    return int(m.group(1)) if m else None


def number_of(edition_id, base, kind):
    """bone_1995_t3 → 3 when it belongs to bone_1995~t."""
    m = re.fullmatch(re.escape(base) + "_" + kind + r"(\d{1,5})", edition_id or "")
    return int(m.group(1)) if m else None


def split_edition(edition_id):
    """bone_1995_t3 → ('bone_1995', 't', 3); batman_ego → (None, None, None)."""
    m = re.fullmatch(r"(.+)_([tn])(\d{1,5})", edition_id or "")
    return (m.group(1), m.group(2), int(m.group(3))) if m else (None, None, None)


def parse_id(id_):
    m = ID_RE.fullmatch(id_ or "")
    if not m:
        nexus_cli.fail(f"Identifiant invalide : {id_}")
    return m.group(1), m.group(2)


def chapter_label(kind, n):
    return KIND_LABEL[kind] + f" {n}" if kind else "One-shot"


def safe_name(text):
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", str(text or ""))
    return re.sub(r"\s+", " ", text).strip(" .")[:150] or "Comic"


# ── A title's albums / issues ────────────────────────────────────────────────

def title_info(base, kind):
    """{title, year, poster, description, chapters: [{n, id, label, title, pages, link?}]} of a title id."""
    chapters, title, poster, year = [], None, None, None
    if kind == "s":
        s = next((s for s in scantrad_series() if s.get("id") == base), None)
        if not s:
            raise LookupError("Cette série n'est plus sur la page scantrad du site")
        seen = set()
        for i in s.get("issues") or []:
            n = i.get("number")
            if not i.get("online") or not isinstance(n, (int, float)) or n in seen or not EDITION_ID.fullmatch(str(i.get("id") or "")):
                continue
            seen.add(n)
            chapters.append({"n": int(n) if float(n).is_integer() else n, "id": i["id"], "title": f"{s.get('title')} #{n:g}",
                             "pages": None, "online_at": i.get("online_at")})
        title = f"{clean_title(s.get('title'))} (Scantrad)"
        poster = cover_url(s.get("image"))
    elif kind in ("t", "n"):
        editions = api("/api/editions/by-series", {"seriesId": base}) or []
        if not editions:
            # A series the site does not list (yet): its editions from the search
            q = re.sub(r"_(?:19|20)\d{2}$", "", base).replace("_", " ").replace("-", " ")
            for page in range(3):
                d = api("/api/search", {"q": q, "scope": "vf", "page": page, "limit": 60}) or {}
                editions += [e for e in d.get("items") or [] if number_of(e.get("id"), base, kind) is not None]
                if not d.get("has_more"):
                    break
        seen = set()
        for e in editions:
            n = number_of(e.get("id"), base, kind)
            if n is None or n in seen:
                continue
            seen.add(n)
            chapters.append({"n": n, "id": e["id"], "title": e.get("french_title"), "pages": e.get("page_count"),
                             "link": e.get("link"), "image": e.get("image"), "labels": e.get("labels"),
                             "issue_ids": e.get("issue_ids"), "isbn": e.get("isbn")})
        if not chapters:
            raise LookupError("Aucun album de cette série sur le site")
        chapters.sort(key=lambda c: c["n"])
        names = [clean_title(c["title"]) for c in chapters if c.get("title")]
        title = max(set(names), key=names.count) if names else base
        year = year_of(base)
        if year and not re.search(r"\((?:19|20)\d{2}\)$", title):
            title = f"{title} ({year})"
        poster = cover_url(chapters[0].get("image"))
    else:
        e = api(f"/api/editions/{quote(base)}/data")
        if not e or not e.get("id"):
            raise LookupError("Cet album n'est plus sur le site")
        chapters = [{"n": 1, "id": e["id"], "title": e.get("french_title"), "pages": e.get("page_count"),
                     "link": e.get("link"), "image": e.get("image"), "labels": e.get("labels"), "issue_ids": e.get("issue_ids"),
                     "isbn": e.get("isbn")}]
        title = str(e.get("french_title") or base).strip()
        poster = cover_url(e.get("image"))
    chapters.sort(key=lambda c: c["n"])
    for c in chapters:
        c["label"] = chapter_label(kind, c["n"])
    return {"title": title, "year": year, "poster": poster, "chapters": chapters}


def target_folder(dest, id_, title):
    """The folder of this title in `dest`: the one whose .nexus.json names it (renamed by hand), else « Titre »."""
    dest = Path(dest)
    try:
        for d in sorted(dest.iterdir()):
            f = d / ".nexus.json"
            if d.is_dir() and f.is_file():
                try:
                    if (json.loads(f.read_text(encoding="utf-8")).get("comics") or {}).get("id") == id_:
                        return d
                except (OSError, ValueError, AttributeError):
                    continue
    except OSError:
        pass
    return dest / safe_name(title)


def chapter_file(folder, chapter):
    return Path(folder) / "VF" / f"{chapter['label']}.cbz"


VO_LABEL = re.compile(r"^(.+?) \(((?:19|20)\d{2})\)(?:\s*#|$)")


def vo_series(info):
    """The original (US) series the albums collect, most collected first: [{name: « Absolute Batman », year: 2024}].
    Nexus finds a title without ISBN (scantrad) on the Grand Comics Database by it. From the albums' contents (« Absolute Batman (2024) #1 »),
    else from one issue's page."""
    from collections import Counter
    chapters = info.get("chapters") or []
    labels = [l for c in chapters for l in c.get("labels") or []]
    if not labels and chapters:
        ids = [i for c in chapters for i in c.get("issue_ids") or []]
        if not ids:
            e = api(f"/api/editions/{quote(chapters[-1]['id'])}/data") or {}
            labels, ids = e.get("labels") or [], e.get("issue_ids") or []
        if not labels and ids and EDITION_ID.fullmatch(str(ids[0])):
            r = get(f"/issue/{quote(ids[0])}")
            title = (next_data(r.text).get("comic") or {}).get("title") if r is not None else None
            labels = [title] if title else []
    counts = Counter()
    for label in labels:
        m = VO_LABEL.match(str(label or "").strip())
        if m:
            counts[(m.group(1).strip(), int(m.group(2)))] += 1
    return [{"name": n, "year": y} for (n, y), _ in counts.most_common(3)]


def isbns(info):
    """The French albums' ISBNs, first ones first (3 at most): Nexus asks Google Books for the synopsis by them."""
    out = []
    for c in info.get("chapters") or []:
        isbn = re.sub(r"[^0-9X]", "", str(c.get("isbn") or "").upper())
        if len(isbn) in (10, 13) and isbn not in out:
            out.append(isbn)
    return out[:3]


def save_hint(folder, id_, info, description=None):
    """.nexus.json: the library shows the folder as this comic (title, cover), never looked up on MangaDex."""
    try:
        folder.mkdir(parents=True, exist_ok=True)
        f = folder / ".nexus.json"
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        old = data.get("comics") if isinstance(data.get("comics"), dict) else {}
        try:
            vo = vo_series(info) or old.get("vo") or []
        except Exception as e:
            print(f"vo: {e}")
            vo = old.get("vo") or []
        wanted = {"id": id_, "title": info["title"], "poster": info.get("poster"), "year": info.get("year"),
                  "description": description or old.get("description"), "vo": vo, "isbn": isbns(info) or old.get("isbn") or [],
                  "site": SITE}
        if data.get("comics") == wanted:
            return
        data["comics"] = wanted
        f.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as e:      # never a reason to fail the download
        print(f"hint: {e}")


# ── Search ────────────────────────────────────────────────────────────────────

def group_key(edition_id, issue_series):
    """The title an edition belongs to: its scantrad series, its series' albums / issues, or itself."""
    if edition_id in issue_series:
        return f"{issue_series[edition_id]}~s"
    base, kind, _ = split_edition(edition_id)
    return f"{base}~{kind}" if base else edition_id


def creators_text(creators):
    names = [c for c in creators or [] if isinstance(c, str)][:4]
    return f"De {', '.join(names)}" if names else None


def search_results(query, limit=0):
    """Search results for Nexus, one per title, in the site's order; the scantrad series named like the search too."""
    d = api("/api/search", {"q": query, "scope": "vf", "page": 0, "limit": 60}) or {}
    items = [i for i in d.get("items") or [] if EDITION_ID.fullmatch(str(i.get("id") or ""))]
    try:
        scantrad = scantrad_series()
    except Exception as e:      # the search still answers
        print(f"scantrad: {e}")
        scantrad = []
    issue_series = {i["id"]: s["id"] for s in scantrad for i in s.get("issues") or [] if isinstance(i, dict) and i.get("id")}
    groups = {}
    for it in items:
        key = group_key(it["id"], issue_series)
        g = groups.setdefault(key, {"items": [], "key": key})
        g["items"].append(it)
    # Scantrad series named like the search, even when the search lists none of their issues
    words = norm(query).split()
    for s in scantrad:
        if words and all(w in norm(s.get("title")).split() or w in norm(s.get("title")) for w in words):
            groups.setdefault(f"{s['id']}~s", {"items": [], "key": f"{s['id']}~s"})
    # How many albums / issues each series has (the search lists the matching ones only)
    def count(key):
        base, _, kind = key.partition("~")
        try:
            return key, sum(1 for e in api("/api/editions/by-series", {"seriesId": base}) or []
                            if number_of(e.get("id"), base, kind) is not None)
        except Exception as e:
            print(f"count {key}: {e}")
            return key, 0
    series_keys = [k for k in groups if k.partition("~")[2] in ("t", "n")][: (limit or 12)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        counts = dict(pool.map(count, series_keys))
    out = []
    for key, g in groups.items():
        base, _, kind = key.partition("~")
        if kind == "s":
            s = next((s for s in scantrad if s.get("id") == base), None)
            online = [i for i in (s or {}).get("issues") or [] if i.get("online")]
            if not s or not online:
                continue
            nums = [i.get("number") for i in online if isinstance(i.get("number"), (int, float))]
            out.append({"id": f"comics:manga:{key}", "title": f"{clean_title(s.get('title'))} (Scantrad)",
                        "poster_url": cover_url(s.get("image")), "year": year_of(base),
                        "description": f"Scantrad · {len(online)} numéro{'s' if len(online) > 1 else ''} en ligne"
                                       + (f" (n°{min(nums):g} à {max(nums):g})" if len(nums) > 1 else ""),
                        "status": s.get("status")})
            continue
        its = g["items"]
        if kind:
            its.sort(key=lambda i: split_edition(i["id"])[2] or 0)
            names = [clean_title(i.get("french_title")) for i in its]
            title = max(set(names), key=names.count)
            year = year_of(base)
            if year and not re.search(r"\((?:19|20)\d{2}\)$", title):
                title = f"{title} ({year})"
            n = counts.get(key) or len(its)
            word = "tome" if kind == "t" else "numéro"
            desc = " · ".join(x for x in (f"{n} {word}{'s' if n > 1 else ''}", creators_text(its[0].get("creators"))) if x)
        else:
            title, year = str(its[0].get("french_title") or base).strip(), None
            desc = " · ".join(x for x in (its[0].get("contains"), creators_text(its[0].get("creators"))) if x)
        out.append({"id": f"comics:manga:{key}", "title": title, "poster_url": cover_url(its[0].get("image")),
                    "year": year, "description": desc or None})
    # The title named exactly like the search first (its albums and its scantrad issues), then the site's order
    want = norm(query)
    plain = lambda t: norm(re.sub(r"\s*\((?:scantrad|(?:19|20)\d{2})\)", "", t, flags=re.I))
    out.sort(key=lambda r: 0 if plain(r["title"]) == want else 1)
    return out[: (limit or 12)]


def json_search(query, limit):
    for r in search_results(query, limit):
        nexus_cli.emit("result", source=SOURCE, kind="manga", langs=["VF"], **r)


# ── Details ───────────────────────────────────────────────────────────────────

def json_details(id_, dest=None):
    base, kind = parse_id(id_)
    try:
        info = title_info(base, kind)
    except LookupError as e:
        nexus_cli.fail(str(e))
    folder = target_folder(dest or DOWNLOAD_DIR, id_, info["title"])
    chapters = [{"n": c["n"], "pages": c.get("pages"), "label": c["label"] + (f" · {subtitle(c.get('title'))}" if subtitle(c.get("title")) else ""),
                 "downloaded": chapter_file(folder, c).exists()} for c in info["chapters"]]
    nexus_cli.emit("details", id=id_, kind="manga", title=info["title"], poster_url=info["poster"], year=info["year"],
                   description=None, langs=[{"lang": "VF", "label": "VF", "chapters": chapters}])


# ── Download ──────────────────────────────────────────────────────────────────

_CDN = {"ok": True}


def emit(kind, **fields):
    """JSON line for Nexus; a short line for a person at the menu."""
    if JSON_MODE:
        nexus_cli.emit(kind, **fields)
    elif kind in ("item_done", "item_skipped"):
        print(f"  ✓ {fields.get('name')}")
    elif kind == "error":
        print(f"  ✗ {fields.get('item') or ''} {fields.get('message')}")


def page_list(link):
    """(page keys, signature) of an edition's folder."""
    prefix = link if link.endswith("/") else link + "/"
    r = get("/api/r2-proxy/list", {"prefix64": b64(prefix)})
    if r is None:
        return [], ""
    try:
        keys = r.json()
    except ValueError:
        keys = []
    keys = [k for k in keys if isinstance(k, str) and IMAGE_EXT.search(k)] if isinstance(keys, list) else []
    return keys, r.headers.get("x-pages-query") or ""


def fetch_page(key, sig):
    """One page's bytes: the image host first, else through the site."""
    urls = []
    if _CDN["ok"]:
        urls.append(f"{IMAGES}/{quote(key, safe='/')}" + (f"?{sig}" if sig else ""))
    urls.append(f"{SITE}/api/r2-proxy/image?key64={b64(key)}" + (f"&{sig}" if sig else ""))
    for i, url in enumerate(urls):
        for _ in range(3):
            try:
                r = SESSION.get(url, timeout=TIMEOUT)
            except requests.RequestException as e:
                print(f"page {key}: {e}")
                if i == 0 and len(urls) > 1:
                    _CDN["ok"] = False        # the image host does not answer here: through the site from now on
                    break
                continue
            if r.status_code == 200 and r.content and r.headers.get("content-type", "image").startswith("image"):
                return r.content
            if r.status_code in (403, 404):
                break
    return None


def download_chapter(chapter, folder, index, total):
    item = chapter["label"]
    final = chapter_file(folder, chapter)
    if final.exists():
        emit("item_skipped", name=item, reason="exists", path=str(final))
        return "skipped"
    emit("item_start", name=item, index=index, total=total)
    link = chapter.get("link")
    if not link:
        e = api(f"/api/editions/{quote(chapter['id'])}/data") or {}
        link = e.get("link")
    if not link:
        emit("error", message="Pas encore lisible sur le site", item=item, fatal=False)
        return "failed"
    keys, sig = page_list(link)
    if not keys:
        emit("error", message="Aucune page", item=item, fatal=False)
        return "failed"
    # Pages go to a hidden folder first (kept for a retry), the .cbz is written under a hidden name:
    # the library is rescanned after each album, a half album must never show up in it
    work = final.with_name(".part-" + final.stem)
    work.mkdir(parents=True, exist_ok=True)
    throttle = nexus_cli.Throttle(0.4)

    def one(args):
        i, key = args
        ext = IMAGE_EXT.search(key).group(1).lower().replace("jpeg", "jpg")
        dest = work / f"{i:04d}.{ext}"
        if dest.exists() and dest.stat().st_size > 0:
            return dest
        data = fetch_page(key, sig)
        if not data:
            return None
        tmp = dest.with_name(".part-" + dest.name)
        tmp.write_bytes(data)
        tmp.replace(dest)
        return dest

    done, pages = 0, []
    with ThreadPoolExecutor(max_workers=4) as pool:
        for got in pool.map(one, list(enumerate(keys, 1))):
            done += 1
            pages.append(got)
            if throttle.ready(done == len(keys)):
                emit("progress", item=item, chapter=index, chapters_total=total, page=done, pages_total=len(keys))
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


def json_download(args):
    base, kind = parse_id(args.download)
    if args.lang and args.lang != "VF":
        nexus_cli.fail("Langue invalide (VF seulement)")
    try:
        info = title_info(base, kind)
    except LookupError as e:
        nexus_cli.fail(str(e))
    dest = Path(args.dest) if args.dest else DOWNLOAD_DIR
    folder = target_folder(dest, args.download, info["title"])
    save_hint(folder, args.download, info)
    by_num = {c["n"]: c for c in info["chapters"]}
    wanted = nexus_cli.parse_selection(args.chapters, list(by_num))
    if not wanted:
        nexus_cli.fail("Aucun album choisi")
    stats = {"ok": 0, "failed": 0, "skipped": 0}
    for i, n in enumerate(wanted, 1):
        stats[download_chapter(by_num[n], folder, i, len(wanted))] += 1
    nexus_cli.emit("done", **stats)
    return 0 if stats["failed"] == 0 else 2


# ── Latest issues (Nexus checks the followed titles that show something new here) ──

def latest_cards():
    """One card per scantrad series with an issue online: its last number and since when."""
    out = []
    for s in scantrad_series():
        online = [i for i in s.get("issues") or [] if i.get("online") and isinstance(i.get("number"), (int, float))]
        if not online:
            continue
        last = max(online, key=lambda i: i["number"])
        out.append({"kind": "manga", "id": f"comics:manga:{s['id']}~s", "slug": s["id"], "path": "/scantrad",
                    "info": f"Numéro {last['number']:g}", "when": last.get("online_at") or ""})
    return out


def json_latest():
    cards = latest_cards()
    if not cards:
        nexus_cli.fail("Page scantrad illisible (le site a changé ?)")
    for card in cards:
        nexus_cli.emit("latest", **card)


def json_main():
    args = nexus_cli.parser("comicstracker.py — mode Nexus").parse_args()
    try:
        if args.latest:
            json_latest()
            nexus_cli.emit("done")
        elif args.search is not None:
            json_search(args.search, args.limit)
            nexus_cli.emit("done")
        elif args.details:
            json_details(args.details, args.dest)
            nexus_cli.emit("done")
        elif args.download:
            sys.exit(json_download(args))
        else:
            nexus_cli.fail("Action non prise en charge par comics-tracker")
    except (ValueError, RuntimeError) as e:
        nexus_cli.fail(str(e))


# ── Menu ──────────────────────────────────────────────────────────────────────

def menu():
    print("comics-tracker.net — comics en français\n")
    query = input("Recherche : ").strip()
    if len(query) < 2:
        return
    results = search_results(query, 20)
    if not results:
        print("Aucun résultat.")
        return
    for i, r in enumerate(results, 1):
        print(f"  {i:2d}. {r['title']}" + (f"  — {r['description']}" if r.get("description") else ""))
    choice = input("\nNuméro du titre : ").strip()
    if not choice.isdigit() or not 1 <= int(choice) <= len(results):
        return
    id_ = results[int(choice) - 1]["id"]
    base, kind = ID_RE.fullmatch(id_).groups()
    info = title_info(base, kind)
    for c in info["chapters"]:
        print(f"  {c['label']}" + (f" — {c['title']}" if c.get("title") else ""))
    sel = input("\nÀ télécharger (ex. 1-3, 5, all) : ").strip() or "all"
    folder = target_folder(DOWNLOAD_DIR, id_, info["title"])
    save_hint(folder, id_, info)
    by_num = {c["n"]: c for c in info["chapters"]}
    wanted = nexus_cli.parse_selection(sel, list(by_num))
    for i, n in enumerate(wanted, 1):
        print(f"⬇ {by_num[n]['label']}…")
        download_chapter(by_num[n], folder, i, len(wanted))
    print(f"\nTerminé : {folder}")


if __name__ == "__main__":
    if JSON_MODE:
        json_main()
    else:
        try:
            menu()
        except KeyboardInterrupt:
            print("\n\nAu revoir !")
