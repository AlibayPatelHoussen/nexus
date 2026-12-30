#!/usr/bin/env python3
"""
youtube.py — Téléchargeur YouTube via yt-dlp
Télécharge dans /media/youtube
"""

import subprocess
import os
import sys
import re

# Nexus: --json mode (no menu, JSON Lines on stdout)
import nexus_cli
JSON_MODE = nexus_cli.early_json()

# ── Couleurs ANSI ─────────────────────────────────────────────────────────────
R   = "\033[0m"
B   = "\033[1m"
DIM = "\033[2m"
CY  = "\033[96m"
GR  = "\033[92m"
RE  = "\033[91m"

def c(text, *styles):  return "".join(styles) + str(text) + R
def sep():             return c("─" * 54, DIM)
def ok(text):          print(c("  ✅ " + text, GR))
def err(text):         print(c("  ✗  " + text, RE))
def dl(text):          print(c("  ⬇  " + text, CY))
def step(text):        print(c("  →  " + text, DIM))

# ── Dossier serveur ───────────────────────────────────────────────────────────
YOUTUBE_DIR = "/media/youtube"
os.makedirs(YOUTUBE_DIR, exist_ok=True)

def slugify(text):
    text = re.sub(r'[<>:"/\\|?*]', '', text)
    text = re.sub(r'\s+', ' ', text).strip()
    return text.replace(' ', '_') or "video"

def download_youtube(url):
    step("Récupération du titre...")
    result = subprocess.run(["yt-dlp", "--get-title", url], capture_output=True, text=True)
    titre = result.stdout.strip() if result.returncode == 0 else "video_youtube"
    output_file = os.path.join(YOUTUBE_DIR, f"{slugify(titre)}.mp4")
    dl(f"Titre   : {titre}")
    dl(f"Dossier : {output_file}")
    print(sep())
    subprocess.run([
        "yt-dlp",
        "-f", "bestvideo+bestaudio/best",
        "--merge-output-format", "mp4",
        "-o", output_file,
        url
    ])
    ok(f"Sauvegardé : {output_file}")

def main():
    print()
    print(c("  ╔══════════════════════════════════════════════════╗", CY))
    print(c("  ║  🎬  YOUTUBE DOWNLOADER  →  /media/youtube", B, CY))
    print(c("  ╚══════════════════════════════════════════════════╝", CY))
    print()

    while True:
        try:
            url = input(c("  Lien YouTube (0=quitter) : ", B)).strip()
        except (KeyboardInterrupt, EOFError):
            break
        if url in ("0", "q", "quitter"):
            break
        if not url:
            continue
        if "youtube.com" not in url and "youtu.be" not in url:
            err("Ce lien ne semble pas être un lien YouTube.")
            continue
        print(sep())
        download_youtube(url)
        print()

    print()
    ok("Au revoir !")

# ── Mode Nexus (--json) ───────────────────────────────────────────────────────
# Everything below is only used with --json; the menu above is unchanged.

import json
from pathlib import Path

VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")


def _video_url(vid):
    return f"https://www.youtube.com/watch?v={vid}"


def _thumb(info):
    vid = info.get("id")
    thumbs = [t for t in (info.get("thumbnails") or []) if t.get("url")]
    if thumbs:
        best = max(thumbs, key=lambda t: (t.get("width") or 0) * (t.get("height") or 0))
        if best.get("width"):
            return best["url"]
    return info.get("thumbnail") or (f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg" if vid else None)


def _result(info):
    up = info.get("upload_date") or ""
    return {
        "id": f"youtube:{info['id']}", "source": "youtube", "kind": "youtube",
        "title": info.get("title") or info["id"],
        "thumbnail_url": _thumb(info), "poster_url": _thumb(info),
        "duration": int(info["duration"]) if info.get("duration") else None,
        "channel": info.get("channel") or info.get("uploader"),
        "year": int(up[:4]) if up[:4].isdigit() else None,
        "description": (info.get("description") or "")[:280] or None,
        "url": _video_url(info["id"]),
    }


def _listed(*args):
    """(what yt-dlp lists of YouTube's videos, its last « ERROR: … » line)."""
    try:
        r = subprocess.run([*nexus_cli.ytdlp_cmd(), "--dump-json", "--no-warnings", *args], capture_output=True, text=True, timeout=60)
    except FileNotFoundError:
        nexus_cli.fail("yt-dlp n'est pas installé")
    except subprocess.TimeoutExpired:
        nexus_cli.fail("YouTube ne répond pas")
    videos = []
    for line in r.stdout.splitlines():
        try:
            info = json.loads(line)
        except ValueError:
            continue
        if info.get("id") and VIDEO_ID.match(info["id"]) and info.get("ie_key", "Youtube") in ("Youtube", None):
            videos.append(info)
    if r.returncode != 0:
        print(r.stderr)
    return videos, next((l for l in reversed(r.stderr.splitlines()) if l.startswith("ERROR")), None) if r.returncode != 0 else None


def json_search(query, limit):
    query = query.strip()
    single = re.search(r"(?:youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|live/|embed/)|youtu\.be/)([A-Za-z0-9_-]{11})", query)
    if single:
        vid = single.group(1)
        videos, error = _listed("--no-playlist", "--skip-download", _video_url(vid))
        if not videos:
            # YouTube often refuses a video's page to a server (« prove you are not a bot »), not its search: a video's
            # id finds that very video
            videos = [i for i in _listed("--flat-playlist", f"ytsearch5:{vid}")[0] if i["id"] == vid]
    else:
        videos, error = _listed("--flat-playlist", f"ytsearch{limit or 15}:{query}")
    for info in videos:
        nexus_cli.emit("result", **_result(info))
    if error and not videos:
        nexus_cli.fail(f"Recherche YouTube impossible : {nexus_cli.ytdlp_reason(error)}")


# yt-dlp's intermediate files: separate streams (« Titre [id].f401.mp4 »), merge file (« .temp.mp4 »)
PARTIAL = re.compile(r"\.f\d+(-[a-z0-9]+)?\.[a-z0-9]+(\.part)?$|\.temp\.[a-z0-9]+$|\.(part|ytdl)$", re.I)


TEMP_DIR = ".part-youtube"


def _files_of(dest, vid, working=False):
    """Files of this video in the library, never those of the hidden working folders
    (with working=True, also those of yt-dlp's own folder, .part-youtube)."""
    root = Path(dest)
    for p in root.rglob(f"*[[]{vid}[]].*"):
        parts = p.relative_to(root).parts
        hidden = [x for x in parts[:-1] if x.startswith(".")]
        if p.is_file() and not parts[-1].startswith(".") and (not hidden or (working and hidden == [TEMP_DIR] and parts[0] == TEMP_DIR)):
            yield p


def _duration(path):
    """Seconds of media in the file: 0 when unreadable (no track), None when ffprobe cannot tell."""
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                           capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.SubprocessError):
        return None
    try:
        return float(r.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        return 0.0


def _existing(dest, vid):
    """The finished video (a stream or a half-merged file left by a stopped download does not count,
    nor a broken one: two downloads of the same video at once once left a .mp4 with no track)."""
    for p in _files_of(dest, vid):
        if p.suffix.lower() in (".mp4", ".mkv", ".webm") and not PARTIAL.search(p.name):
            if _duration(p) == 0:
                print(f"youtube: {p.name} is unreadable, downloading it again")
                p.unlink(missing_ok=True)
                continue
            return p
    return None


def _leftovers(dest, vid):
    return [p for p in _files_of(dest, vid, working=True) if PARTIAL.search(p.name)]


def _finish_leftovers(dest, vid, item):
    """A download stopped while merging (pause, restart…) leaves the complete video and audio
    streams: merge them instead of downloading gigabytes again. Only when both streams have
    the exact sizes YouTube announced (.info.json); returns the final path or None."""
    info_file = next((p for p in _files_of(dest, vid) if p.name.endswith(".info.json")), None)
    try:
        info = json.loads(info_file.read_text(encoding="utf-8")) if info_file else {}
    except (OSError, ValueError):
        return None
    if not info_file:
        return None
    final = info_file.with_name(info_file.name[:-len(".info.json")] + ".mp4")
    # Already merged in the working folder (stopped while adding the thumbnail / metadata):
    # the video is complete when it lasts as long as YouTube says
    want = info.get("duration")
    for p in _files_of(dest, vid, working=True):
        if TEMP_DIR in p.relative_to(dest).parts and p.suffix.lower() == ".mp4" and not PARTIAL.search(p.name) and want:
            got = _duration(p)
            if got and abs(got - want) <= max(2.0, want * 0.01):
                final.parent.mkdir(parents=True, exist_ok=True)
                p.replace(final)
                _settle(dest, vid, final)
                print(f"youtube: {vid} was already merged")
                return final
    left = [p for p in _leftovers(dest, vid) if re.search(r"\.f\d+(-[a-z0-9]+)?\.[a-z0-9]+$", p.name, re.I)]
    if len(left) < 2:
        return None
    sizes = {str(f.get("format_id")): f.get("filesize") for f in info.get("requested_formats") or []}
    streams = []
    for fid, size in sizes.items():
        part = next((p for p in left if re.search(rf"\.f{re.escape(fid)}(-[a-z0-9]+)?\.[a-z0-9]+$", p.name, re.I)), None)
        if not part or not size or part.stat().st_size != size:
            return None
        streams.append(part)
    if len(streams) < 2:
        return None
    nexus_cli.emit("progress", item="Assemblage de l'image et du son…", percent=100)
    tmp = final.with_name(".part-" + final.name)
    cmd = ["ffmpeg", "-y", "-v", "error"]
    for st in streams:
        cmd += ["-i", str(st)]
    cmd += ["-map", "0", *sum((["-map", str(i)] for i in range(1, len(streams))), []), "-c", "copy", "-f", "mp4", str(tmp)]
    final.parent.mkdir(parents=True, exist_ok=True)
    if subprocess.run(cmd).returncode != 0 or not tmp.exists():
        tmp.unlink(missing_ok=True)
        return None
    tmp.replace(final)
    _settle(dest, vid, final)
    print(f"youtube: {vid} merged from the streams already downloaded")
    return final


def _settle(dest, vid, final):
    """Removes the pieces of the stopped download; its thumbnail goes next to the video."""
    for p in _leftovers(dest, vid):
        p.unlink(missing_ok=True)
    for thumb in (p for p in _files_of(dest, vid, working=True) if p.suffix.lower() == ".jpg" and TEMP_DIR in p.parts):
        target = final.with_suffix(".jpg")
        if not target.exists():
            thumb.replace(target)
        else:
            thumb.unlink(missing_ok=True)


def json_download(args):
    m = re.fullmatch(r"youtube:([A-Za-z0-9_-]{11})", args.download or "")
    if not m:
        nexus_cli.fail("Identifiant invalide")
    vid = m.group(1)
    dest = args.dest or YOUTUBE_DIR
    os.makedirs(dest, exist_ok=True)
    item = vid
    found = _existing(dest, vid)
    if found:
        nexus_cli.emit("item_skipped", name=found.stem, reason="exists", path=str(found))
        nexus_cli.emit("done", ok=0, failed=0, skipped=1)
        return 0
    nexus_cli.emit("item_start", name=item, index=1, total=1)
    merged = _finish_leftovers(dest, vid, item)
    if merged:
        nexus_cli.emit("item_done", name=merged.stem, path=str(merged))
        nexus_cli.emit("done", ok=1, failed=0, skipped=0)
        return 0
    final = {}
    def on_line(line):
        if line.startswith("NXFILE|"):
            final["path"] = line[len("NXFILE|"):]
    # /media/youtube/{Chaîne}/{Titre} [id].mp4 + .jpg (same name) + .info.json
    code, _ = nexus_cli.ytdlp_run([
        "-f", "bestvideo+bestaudio/best", "--merge-output-format", "mp4",
        # Video / audio parts and temporary files in a hidden folder: the library never sees them
        # (yt-dlp ignores the temp path when -o is absolute, hence -P home + a relative -o)
        "-P", dest, "-P", "temp:" + os.path.join(dest, ".part-youtube"),
        "-o", os.path.join("%(channel,uploader|Inconnu)s", "%(title)s [%(id)s].%(ext)s"),
        "--write-thumbnail", "--convert-thumbnails", "jpg", "--embed-thumbnail",
        "--embed-metadata", "--write-info-json", "--no-playlist", "--no-warnings",
        "--print", "after_move:NXFILE|%(filepath)s",
        _video_url(vid),
    ], item, on_line)
    path = final.get("path")
    if code == 0 and path and os.path.exists(path):
        for p in _leftovers(dest, vid):      # streams of an earlier, stopped attempt
            p.unlink(missing_ok=True)
        nexus_cli.emit("item_done", name=Path(path).stem, path=path)
        nexus_cli.emit("done", ok=1, failed=0, skipped=0)
        return 0
    reason = nexus_cli.ytdlp_reason(nexus_cli.last_ytdlp_error) or (
        "yt-dlp n'a pas indiqué le fichier final" if code == 0 else None)
    nexus_cli.emit("error", message=f"Téléchargement YouTube impossible : {reason}" if reason else "Téléchargement YouTube impossible",
                   item=item, fatal=False)
    nexus_cli.emit("done", ok=0, failed=1, skipped=0)
    return 2


def json_main():
    args = nexus_cli.parser("youtube.py — mode Nexus").parse_args()
    if args.search is not None:
        json_search(args.search, args.limit)
        nexus_cli.emit("done")
    elif args.details:
        m = re.fullmatch(r"youtube:([A-Za-z0-9_-]{11})", args.details)
        if not m:
            nexus_cli.fail("Identifiant invalide")
        r = subprocess.run([*nexus_cli.ytdlp_cmd(), "--dump-json", "--no-playlist", "--skip-download", "--no-warnings",
                            _video_url(m.group(1))], capture_output=True, text=True, timeout=60)
        try:
            nexus_cli.emit("details", **_result(json.loads(r.stdout.splitlines()[0])))
        except Exception:
            nexus_cli.fail("Vidéo introuvable")
        nexus_cli.emit("done")
    else:
        sys.exit(json_download(args))


if __name__ == "__main__" and JSON_MODE:
    json_main()
elif __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n\nAu revoir !")
    except Exception as e:
        print()
        print("\033[91m  ✗  Erreur fatale :\033[0m", e)
        import traceback
        traceback.print_exc()
