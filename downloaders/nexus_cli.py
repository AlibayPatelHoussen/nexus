"""
nexus_cli.py — shared helpers for the non-interactive mode (--json) of the
download scripts, used by Nexus.

In --json mode:
- every line written on stdout is one JSON object (JSON Lines);
- everything the scripts print for humans goes to stderr (Nexus keeps it as
  a log), so the existing print() calls never break the JSON stream;
- files are written under a hidden ".part-" name and renamed at the end, so a
  download cut in the middle is never taken for a finished file.

Without --json the scripts do not touch any of this and behave as before.
"""

import argparse
import functools
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent

_OUT = None   # real stdout, kept for the JSON lines


def json_requested(argv=None) -> bool:
    return "--json" in (sys.argv[1:] if argv is None else argv)


def early_json() -> bool:
    """Call at the very top of a script: in --json mode, send prints to stderr."""
    global _OUT
    if not json_requested():
        return False
    if _OUT is None:
        _OUT = sys.stdout
        sys.stdout = sys.stderr
        _stop_with_nexus()
    return True


import signal
import threading

# yt-dlp runs in its own process group (so a stall stops it with its ffmpeg): a signal sent
# to this script's group does not reach it. Keep them to stop them with the script.
_CHILD_GROUPS = set()


def stop_children() -> None:
    for pgid in list(_CHILD_GROUPS):
        try:
            os.killpg(pgid, signal.SIGKILL)
        except OSError:
            pass
        _CHILD_GROUPS.discard(pgid)


def _stop_with_nexus() -> None:
    """--json mode (run by Nexus): a pause / cancel (SIGTERM) or Nexus going away (restart,
    deployment) stops everything this script started. Before, yt-dlp went on alone and the
    next try worked on the same files at the same time (« Conversion failed », broken .mp4)."""
    def on_term(signum, _frame):
        stop_children()
        # The rest of our group (Nexus starts us detached) got the SIGTERM too, but ffmpeg only stops
        # at its next packet, which never comes from a stalled host: it stayed hours alone, holding
        # the output Nexus reads, and the download never ended (its place in the queue kept)
        if os.getpgrp() == os.getpid():
            os.killpg(os.getpid(), signal.SIGKILL)
        os._exit(128 + signum)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        try:
            signal.signal(sig, on_term)
        except (ValueError, OSError):      # not the main thread
            pass
    parent = os.getppid()

    def watch_parent():
        while True:
            time.sleep(2)
            if os.getppid() != parent:     # Nexus stopped without stopping us: we are orphans
                stop_children()
                if os.getpgrp() == os.getpid():    # our own group (Nexus starts us detached): ffmpeg…
                    os.killpg(os.getpid(), signal.SIGKILL)
                os._exit(1)
    threading.Thread(target=watch_parent, daemon=True).start()


_EMIT_LOCK = threading.Lock()


def emit(obj_type: str, **fields) -> None:
    out = _OUT or sys.stdout
    line = json.dumps({"type": obj_type, **fields}, ensure_ascii=False) + "\n"
    with _EMIT_LOCK:      # yt-dlp's stderr reader emits from another thread
        out.write(line)
        out.flush()


def fail(message: str, code: int = 1):
    emit("error", message=message, fatal=True)
    emit("done", ok=0, failed=1, skipped=0)
    sys.exit(code)


def parser(description: str) -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=description)
    p.add_argument("--json", action="store_true", help="JSON Lines output, no menu")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--search", metavar="REQUÊTE")
    g.add_argument("--details", metavar="ID")
    g.add_argument("--download", metavar="ID")
    g.add_argument("--refresh-catalogue", action="store_true", help="anisama: rebuild catalogue.json")
    g.add_argument("--site", action="store_true", help="films / movix: where the site is now (Nexus checks it now and then)")
    g.add_argument("--latest", action="store_true", help="anisama, comicstracker, scanmanga: what the site just added")
    g.add_argument("--verify", action="store_true", help="scanmanga: Cloudflare's check, shown to a person in Nexus")
    p.add_argument("--episodes", metavar="1-12")
    p.add_argument("--chapters", metavar="1-50")
    p.add_argument("--season")
    p.add_argument("--lang", type=lambda s: s.upper())
    p.add_argument("--dest", metavar="DOSSIER")
    p.add_argument("--title", metavar="TITRE", help="films: the title chosen in Nexus (item and file name)")
    p.add_argument("--folder", metavar="NOM", help="series / animes / mangas: the library title's own folder in --dest (Nexus found it)")
    p.add_argument("--quality", choices=("1080p", "max"), default="1080p", help="movix: « max » takes a 4K / 1440p the title has (1080p otherwise)")
    p.add_argument("--replace", metavar="JSON", help="movix: the files there that a better picture replaces, by episode ({\"5\": \"/…/S07E05.mp4\"}; "
                   "a film: {\"film\": \"/…/Film.mp4\"})")
    p.add_argument("--others", metavar="JSON", help="movix: the files there of the episodes in other languages, which this one joins: "
                   "{\"5\": [[\"/…/S07E05.mp4\", \"VF\", true]]} (true: it may go once another one has its language)")
    p.add_argument("--limit", type=int, default=0)
    return p


def parse_selection(text, available=None):
    """'1-12', '1,3,5', '2-4,8', 'all' -> sorted list of ints (limited to `available`)."""
    if text is None:
        return list(available or [])
    text = str(text).strip().lower()
    if text in ("all", "tout", "*", ""):
        return sorted(available) if available is not None else []
    out = set()
    for part in re.split(r"[,\s]+", text):
        if not part:
            continue
        m = re.fullmatch(r"(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)", part)
        if m:
            a, b = float(m.group(1)), float(m.group(2))
            if a > b:
                a, b = b, a
            if available is not None:
                out.update(x for x in available if a <= x <= b)
            else:
                out.update(range(int(a), int(b) + 1))
        elif re.fullmatch(r"\d+(?:\.\d+)?", part):
            v = float(part)
            out.add(int(v) if v.is_integer() else v)
        else:
            raise ValueError(f"sélection invalide : {part}")
    if available is not None:
        out = {x for x in out if x in set(available)}
    return sorted(out)


def env_value(name: str):
    """A setting from the environment, else from Nexus' backend/.env (interactive use)."""
    if os.environ.get(name):
        return os.environ[name]
    for f in (HERE.parent / "backend" / ".env", Path("/opt/nexus/backend/.env")):
        try:
            for line in f.read_text(encoding="utf-8").splitlines():
                m = re.match(r"\s*%s\s*=\s*(.*)$" % re.escape(name), line)
                if m:
                    return m.group(1).strip().strip('"').strip("'")
        except OSError:
            continue
    return None


def part_path(final: Path) -> Path:
    """Hidden temporary name next to the final file (not matched by 'ep001.*')."""
    final = Path(final)
    return final.with_name(".part-" + final.name)


def _pieces(part) -> Path:
    """Where the pieces of a stream wait while it is downloaded (hls_download): next to its file, hidden."""
    part = Path(part)
    return part.with_name(".hls-" + part.name.lstrip("."))


def finish(part: Path, final: Path) -> bool:
    part, final = Path(part), Path(final)
    if part.exists() and part.stat().st_size > 0:
        os.replace(part, final)
        shutil.rmtree(_pieces(part), ignore_errors=True)      # those of a stream that stopped on the way: another one gave it
        return True
    try:
        part.unlink()
    except OSError:
        pass
    return False


# ── Progress ──────────────────────────────────────────────────────────────────

# ── Addresses found on pages ──────────────────────────────────────────────────
# A page, an API answer or a playlist chooses the addresses the scripts then fetch (players, streams,
# images): never the server itself nor its local network. A name is resolved and every address it has
# must be public; each redirect is checked the same way (safe_get).

ALLOW_PRIVATE = os.environ.get("NEXUS_ALLOW_PRIVATE") == "1"     # (tests: local servers)
_LOCAL_NAMES = (".local", ".localhost", ".internal", ".lan", ".home", ".home.arpa")


def _global_ip(text) -> bool:
    import ipaddress
    try:
        ip = ipaddress.ip_address(str(text).split("%")[0].strip("[]"))
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None) or getattr(ip, "sixtofour", None)
    if mapped is not None:
        ip = mapped
    elif ip.version == 6 and ip.packed[:12] == b"\x00" * 12 and int(ip) > 1:     # ::a.b.c.d
        ip = ipaddress.ip_address(ip.packed[12:])
    elif ip.version == 6 and ip.packed[:12] == bytes.fromhex("0064ff9b0000000000000000"):  # NAT64
        ip = ipaddress.ip_address(ip.packed[12:])
    return ip.is_global


def public_host(host) -> bool:
    """A host of the Internet: written as a public address, or a name whose every address is public."""
    if ALLOW_PRIVATE:
        return True
    host = (host or "").strip("[]").lower().rstrip(".")
    if not host or host == "localhost" or host.endswith(_LOCAL_NAMES):
        return False
    import ipaddress
    try:
        ipaddress.ip_address(host.split("%")[0])
        return _global_ip(host)
    except ValueError:
        pass
    return _public_name(host)


@functools.lru_cache(maxsize=512)
def _public_name(host) -> bool:
    import socket
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return "." in host        # not found: the request fails on its own
    return bool(infos) and all(_global_ip(i[4][0]) for i in infos)


def guard_browser_requests(page):
    """A Playwright page that never reaches the server's network: requests to an address that is not public
    are aborted (a page's scripts choose them). To be awaited with Playwright's async API."""
    import asyncio
    import inspect

    def allowed(url):
        scheme = url.split(":", 1)[0].lower()
        return scheme in ("data", "blob", "about") or (scheme in ("http", "https", "ws", "wss") and public_url(
            "http" + url[url.index(":"):] if scheme in ("ws", "wss") else url, ("http", "https")))

    if inspect.iscoroutinefunction(getattr(page, "goto", None)):
        async def handle_async(route):
            good = await asyncio.to_thread(allowed, route.request.url)      # (a slow name holds nothing else up)
            try:
                await (route.continue_() if good else route.abort())
            except Exception:           # the page closed meanwhile
                pass

        async def guard():
            if not ALLOW_PRIVATE:
                await page.route("**/*", handle_async)
        return guard()

    def handle(route):
        if allowed(route.request.url):
            route.continue_()
        else:
            route.abort()
    if not ALLOW_PRIVATE:
        page.route("**/*", handle)


def public_url(url, schemes=("http", "https")) -> bool:
    """An address of `schemes` on a public host (no name and password in it)."""
    from urllib.parse import urlparse
    if not isinstance(url, str):
        return False
    try:
        u = urlparse(url.strip())
    except ValueError:
        return False
    return u.scheme.lower() in schemes and bool(u.hostname) and "@" not in u.netloc and public_host(u.hostname)


class PrivateAddress(Exception):
    """An address of the server's own network, refused."""


def safe_get(session, url, max_redirects=5, schemes=("http", "https"), **kw):
    """GET following redirects by hand: every address on the way is checked (public_url)."""
    from urllib.parse import urljoin
    kw["allow_redirects"] = False
    for _ in range(max_redirects + 1):
        if not public_url(url, schemes):
            raise PrivateAddress(f"adresse refusée : {url[:80]}")
        r = session.get(url, **kw)
        if r.is_redirect or (300 <= r.status_code < 400 and r.headers.get("location")):
            url = urljoin(url, r.headers["location"])
            r.close()
            continue
        return r
    raise PrivateAddress("trop de redirections")


def read_capped(response, limit):
    """The body of a streamed response, refused past `limit` bytes."""
    length = response.headers.get("content-length")
    if length and length.isdigit() and int(length) > limit:
        raise ValueError(f"réponse trop grande ({int(length)} octets)")
    chunks, size = [], 0
    for chunk in response.iter_content(65536):
        size += len(chunk)
        if size > limit:
            response.close()
            raise ValueError("réponse trop grande")
        chunks.append(chunk)
    return b"".join(chunks)


# Protocols ffmpeg may open for an address read on a page (never file:, data:, concat…)
REMOTE_PROTOCOLS = "http,https,tls,tcp,crypto"


def human_speed(bps) -> str:
    if not bps or bps <= 0:
        return ""
    for unit in ("B/s", "KB/s", "MB/s", "GB/s"):
        if bps < 1024 or unit == "GB/s":
            return f"{bps:.1f} {unit}" if unit != "B/s" else f"{int(bps)} B/s"
        bps /= 1024
    return ""


def human_eta(seconds) -> str:
    if seconds is None or seconds < 0 or seconds != seconds:
        return ""
    seconds = int(seconds)
    if seconds >= 3600:
        return f"{seconds // 3600}h{(seconds % 3600) // 60:02d}"
    if seconds >= 60:
        return f"{seconds // 60}m"
    return f"{seconds}s"


class Throttle:
    """Emit progress at most every `every` seconds (and always the last one)."""
    def __init__(self, every=0.7):
        self.every, self.last = every, 0.0

    def ready(self, force=False) -> bool:
        now = time.monotonic()
        if force or now - self.last >= self.every:
            self.last = now
            return True
        return False


def video_progress(item, done_bytes, total_bytes=None, speed=None, percent=None, eta=None, throttle=None, force=False):
    if throttle and not throttle.ready(force):
        return
    if percent is None and total_bytes:
        percent = done_bytes * 100 / total_bytes
    if eta is None and speed and total_bytes:
        eta = (total_bytes - done_bytes) / speed if speed > 0 else None
    emit("progress", item=item,
         percent=round(percent, 1) if percent is not None else None,
         downloaded_mb=round(done_bytes / 1048576, 1),
         total_mb=round(total_bytes / 1048576, 1) if total_bytes else None,
         speed=human_speed(speed), eta=human_eta(eta))


FFMPEG_RW_TIMEOUT_S = 60      # ffmpeg / ffprobe give up on a host silent this long


def _ffprobe(url, entries, headers_arg=None, timeout=45, before=()):
    """What ffprobe answers of a stream or a file (its text), "" when it does not."""
    cmd = ["ffprobe", "-v", "error", "-show_entries", entries, *before]
    if headers_arg:
        cmd += ["-headers", headers_arg]
    if re.match(r"https?://", str(url), re.I):
        cmd += ["-protocol_whitelist", REMOTE_PROTOCOLS, "-rw_timeout", str(FFMPEG_RW_TIMEOUT_S * 1_000_000)]
    try:
        return subprocess.run([*cmd, str(url)], capture_output=True, text=True, timeout=timeout).stdout
    except Exception:
        return ""


def probe_duration(url, headers_arg=None):
    """Duration (s) of a stream with ffprobe, or None."""
    try:
        return float(_ffprobe(url, "format=duration", headers_arg, before=("-of", "default=nw=1:nk=1")).strip().splitlines()[0])
    except (ValueError, IndexError):
        return None


def probe_picture(url, headers_arg=None, timeout=45):
    """{"width", "height", "codec", "bandwidth" (bits a second, sound included), "duration", "audio": what each sound says of its
    language} of a stream or a file, each None when unknown; None when ffprobe cannot read it."""
    try:
        d = json.loads(_ffprobe(url, "format=format_name,duration,bit_rate,size:stream=codec_type,codec_name,width,height:stream_tags=language",
                                headers_arg, timeout, ("-of", "json")) or "{}")
    except ValueError:
        return None
    tracks, whole = d.get("streams") or [], d.get("format") or {}
    video = next((x for x in tracks if x.get("codec_type") == "video"), {})
    if not video.get("width"):
        return None

    def number(x):
        try:
            return float(x) or None
        except (TypeError, ValueError):
            return None
    duration, size = number(whole.get("duration")), number(whole.get("size"))
    # Of a playlist, ffprobe weighs the text that names the pieces: 44 bits a second for a 720p
    listed = whole.get("format_name") in ("hls", "dash")
    rate = None if listed else number(whole.get("bit_rate")) or (size * 8 / duration if size and duration else None)
    return {"width": video["width"], "height": video.get("height"), "codec": video.get("codec_name"),
            "bandwidth": int(rate) if rate else None, "duration": duration,
            "audio": [(x.get("tags") or {}).get("language") for x in tracks if x.get("codec_type") == "audio"]}


SPARE_ROOM = 512 * 1024 * 1024        # left free on the disk by a download


class NoRoom(Exception):
    """The disk cannot hold a video of this size (a full one stops the whole server): what came of it is deleted."""

    def __init__(self, size):
        said = f"{size / 1e9:.1f} Go".replace(".", ",") if size >= 1e9 else f"{size / 1e6:.0f} Mo"
        super().__init__(f"Pas assez de place sur le disque : cette vidéo prend environ {said}")


def _room_for(folder, size):
    return shutil.disk_usage(folder).free >= size + SPARE_ROOM


def _length_and_codec(url, headers_arg=None, before=()):
    """(duration in seconds, video codec) of a stream or a file, None and "" when unknown."""
    text = _ffprobe(url, "format=duration:stream=codec_name", headers_arg, before=(*before, "-select_streams", "v:0", "-of", "default=nw=1"))
    told = dict(line.split("=", 1) for line in text.splitlines() if "=" in line)
    try:
        return float(told.get("duration") or ""), told.get("codec_name", "")
    except ValueError:
        return None, told.get("codec_name", "")


def _hevc_args(codec, fmt="mp4"):
    """HEVC copied into an MP4 is named « hev1 » by ffmpeg when it comes from MPEG-TS: an iPhone, a Mac and an Apple TV only
    play « hvc1 »."""
    return ["-tag:v", "hvc1"] if codec == "hevc" and fmt == "mp4" else []


# What the page of a player says of a video that is gone, or not there yet (uqload, vidzy, voe, sharecloudy…, December 2026)
PLAYER_GONE = re.compile(
    r"file (?:was |is |has been )?(?:not found|deleted|removed|expired|no longer available)|no longer available|"
    r"has (?:expired|been (?:deleted|removed))|(?:video|page|embed) (?:was |is |has been )?(?:not found|deleted|removed|unavailable)|"
    r"momentan[ée]ment indisponible|(?:vid[ée]o|fichier|page)\s+(?:introuvable|supprim[ée]e?|indisponible|inexistante?)|"
    r"(?:vid[ée]o|fichier) en cours de (?:transfert|traitement|conversion)|"
    r"(?:n.existe|n.est) (?:pas|plus) disponible|n.existe (?:pas|plus)|a [ée]t[ée] supprim[ée]e?", re.I)


def ffmpeg_download(input_url, output, item, headers_arg=None, extra_before_input=(), more_inputs=(), output_args=(), fmt="mp4", late=None):
    """ffmpeg -i <m3u8> -c copy <output>, with progress lines. True when the file is written. NoRoom: it does not fit.
    more_inputs: other streams read with the same headers (an audio track apart), taken by output_args (-map…).
    fmt: the container written (« matroska » for a film kept in its .mkv). late: the seconds to add to the clock of more_inputs for it to
    be the first one's (same_video, same_film); None: each one starts at zero."""
    duration, codec = _length_and_codec(input_url, headers_arg)
    cmd = ["ffmpeg", *(["-copyts"] if late is not None else []), "-hide_banner", "-nostats", "-loglevel", "error", "-y"]

    def source(url):
        args = ["-headers", headers_arg] if headers_arg else []
        # An address read on a page opens nothing of this machine (file:, data:…)
        if re.match(r"https?://", str(url), re.I):
            args += ["-protocol_whitelist", REMOTE_PROTOCOLS]
        # A host that stops answering ends the download after a minute (the job fails, it can be
        # tried again) instead of leaving ffmpeg waiting forever
        return args + ["-rw_timeout", str(FFMPEG_RW_TIMEOUT_S * 1_000_000)]
    cmd += source(input_url) + list(extra_before_input) + ["-i", input_url]
    for url in more_inputs:
        cmd += source(url) + (["-itsoffset", f"{late:.6f}"] if late is not None else []) + ["-i", url]
    cmd += list(output_args) + ["-c", "copy", *_hevc_args(codec, fmt), "-progress", "pipe:1", "-f", fmt, str(output)]
    t0 = time.monotonic()
    throttle = Throttle()
    out_time = 0.0
    size = 0
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=sys.stderr, text=True)
    except FileNotFoundError:
        emit("error", message="ffmpeg n'est pas installé", item=item, fatal=False)
        return False
    for line in proc.stdout:
        key, _, val = line.strip().partition("=")
        if key in ("out_time_us", "out_time_ms"):
            try:
                out_time = max(int(val) / 1_000_000, 0)      # (a stream may start below 0)
            except ValueError:
                pass
        elif key == "total_size":
            try:
                size = int(val)
            except ValueError:
                pass
        elif key == "progress":
            elapsed = max(time.monotonic() - t0, 0.001)
            speed = size / elapsed
            pct = min(out_time * 100 / duration, 100) if duration else None
            total = size * duration / out_time if duration and out_time > 1 else None
            if total and out_time > min(60, duration / 20) and not _room_for(Path(output).parent, total - size):
                proc.kill()
                proc.wait()
                Path(output).unlink(missing_ok=True)
                raise NoRoom(total)
            eta = (duration - out_time) * elapsed / out_time if duration and out_time > 1 else None
            video_progress(item, size, total, speed, pct, eta, throttle, force=(val == "end"))
    proc.stdout.close()
    proc.wait()
    done = proc.returncode == 0 and Path(output).exists() and Path(output).stat().st_size > 0
    # A segment that never comes (the timeout above) ends the stream there, and ffmpeg says « done »:
    # a film cut in the middle must not count as downloaded. (A kept clock: ffmpeg counts from its first report)
    if late is not None:
        out_time = probe_duration(output) or 0.0
    if done and duration and out_time < duration * 0.95:
        print(f"ffmpeg: stopped at {out_time:.0f} s of {duration:.0f} s (the host stopped answering)")
        return False
    return done


# ── Parallel HLS download ─────────────────────────────────────────────────────
# ffmpeg reads an HLS stream one segment after the other: with streaming hosts that
# answer each request slowly (or cap the speed per connection), a 2 h film takes far
# longer than its size needs. Here the segments are fetched several at a time, then
# ffmpeg only assembles the local copy (-c copy, a few seconds). AES-128 keys and
# init segments are fetched too, ffmpeg decrypts locally.

HLS_WORKERS = 8
HLS_RETRIES = 4
HLS_MAX_PLAYLIST = 4 * 1024 * 1024        # a playlist is text: a few hundred KB at most
HLS_MAX_SEGMENTS = 50_000
HLS_MAX_SEGMENT = 512 * 1024 * 1024
HLS_MAX_KEY = 1024
# Tags of the remote playlist copied into the local one (ffmpeg reads it with file: allowed): only
# these, never one that names a file or another playlist
HLS_KEPT_TAGS = ("#EXTM3U", "#EXTINF", "#EXT-X-TARGETDURATION", "#EXT-X-MEDIA-SEQUENCE", "#EXT-X-PLAYLIST-TYPE",
                 "#EXT-X-DISCONTINUITY", "#EXT-X-ENDLIST", "#EXT-X-VERSION", "#EXT-X-INDEPENDENT-SEGMENTS",
                 "#EXT-X-DISCONTINUITY-SEQUENCE", "#EXT-X-PROGRAM-DATE-TIME")
_HLS_IV = re.compile(r"^0[xX][0-9A-Fa-f]{1,32}$")


def _hls_attrs(line):
    """'#EXT-X-KEY:METHOD=AES-128,URI="k",IV=0x1' → {'METHOD': 'AES-128', 'URI': 'k', 'IV': '0x1'}"""
    return {k.upper(): v.strip('"') for k, v in re.findall(r'([A-Za-z0-9-]+)=("[^"]*"|[^,]*)', line.partition(":")[2])}


def hls_parse_master(text, base):
    """Best variant (highest bandwidth) of a master playlist: (url, audio group) or None."""
    from urllib.parse import urljoin
    lines = [l.strip() for l in text.splitlines()]
    best, audio_uris = None, {}
    for i, line in enumerate(lines):
        if line.startswith("#EXT-X-MEDIA:"):
            a = _hls_attrs(line)
            if a.get("TYPE") == "AUDIO" and a.get("URI"):
                audio_uris[a.get("GROUP-ID")] = True
        elif line.startswith("#EXT-X-STREAM-INF:"):
            a = _hls_attrs(line)
            uri = next((l for l in lines[i + 1:] if l and not l.startswith("#")), None)
            if not uri:
                continue
            try:
                bw = int(a.get("BANDWIDTH") or a.get("AVERAGE-BANDWIDTH") or 0)
            except ValueError:
                bw = 0
            if best is None or bw > best[0]:
                best = (bw, urljoin(base, uri), a.get("AUDIO"))
    if not best:
        return None
    _, url, group = best
    return url, (group if group in audio_uris else None)


def hls_parse_media(text, base):
    """Media playlist → (entries, None) or (None, reason it must be left to ffmpeg).
    entries: ('seg', url, span) / ('key', attrs, url or None) / ('map', url, span) / ('line', text); span: (start, length) of
    a piece that is a part of its file (movix's Vodix), None when it is the whole of it."""
    from urllib.parse import urljoin
    if "#EXT-X-ENDLIST" not in text:
        return None, "live"
    entries, part, ends = [], None, {}

    def span(said, url):
        """« 4101511@23615532 »: length and start; without a start, it follows the piece before it in the file."""
        m = re.fullmatch(r"(\d{1,12})(?:@(\d{1,15}))?", said.strip())
        if not m or not int(m.group(1)):
            return None
        start = int(m.group(2)) if m.group(2) else ends.get(url, 0)
        ends[url] = start + int(m.group(1))
        return start, int(m.group(1))
    for line in (l.strip() for l in text.splitlines()):
        if not line:
            continue
        if line.startswith("#EXT-X-PART"):
            return None, "parts"
        if line.startswith("#EXT-X-BYTERANGE:"):
            part = line.split(":", 1)[1]
            continue
        if line.startswith("#EXT-X-KEY:"):
            a = _hls_attrs(line)
            method = (a.get("METHOD") or "NONE").upper()
            if method not in ("NONE", "AES-128"):
                return None, f"chiffrement {method}"
            entries.append(("key", a, urljoin(base, a["URI"]) if a.get("URI") and method != "NONE" else None))
        elif line.startswith("#EXT-X-MAP:"):
            a = _hls_attrs(line)
            where = a.get("BYTERANGE") and span(a["BYTERANGE"], None)
            if not a.get("URI") or (a.get("BYTERANGE") and not where):
                return None, "map"
            entries.append(("map", urljoin(base, a["URI"]), where or None))
        elif line.startswith("#"):
            entries.append(("line", line))
        else:
            url, where = urljoin(base, line), None
            if part is not None:
                where, part = span(part, url), None
                if not where:
                    return None, "byterange"
            entries.append(("seg", url, where))
    if not any(e[0] == "seg" for e in entries):
        return None, "vide"
    return entries, None


def signed_like(url, playlist):
    """`url` with the signature (« ?s=…&e=… ») of the playlist that names it: some hosts sign its address only, refuse the rest
    without it, and their own player adds it (vidzy). None when there is none to add: it has its own, or is on another host."""
    from urllib.parse import urlsplit
    u, p = urlsplit(url), urlsplit(playlist)
    return u._replace(query=p.query).geturl() if p.query and not u.query and u[:2] == p[:2] else None


def signed_playlist(text, base):
    """A playlist, every address it names signed_like its own."""
    from urllib.parse import urljoin
    sign = lambda uri: signed_like(urljoin(base, uri), base) or uri
    return "\n".join(re.sub(r'URI="([^"]*)"', lambda m: f'URI="{sign(m[1])}"', l) if l.startswith("#") else l and sign(l)
                     for l in map(str.strip, text.splitlines()))


def _seg_ext(entries):
    """Pieces of MP4 (they have a head, #EXT-X-MAP) or MPEG-TS: a recent ffmpeg refuses one named like the other."""
    return ".m4s" if any(e[0] == "map" for e in entries) else ".ts"


def hls_local_playlist(entries):
    """The playlist ffmpeg reads: every URI points to the local copies (seg00001.ts, key1.bin…)."""
    out, n_seg, n_key, n_map, ext = [], 0, 0, 0, _seg_ext(entries)
    for e in entries:
        if e[0] == "seg":
            n_seg += 1
            out.append(f"seg{n_seg:05d}{ext}")
        elif e[0] == "key":
            a = e[1]
            if e[2] is None:
                out.append("#EXT-X-KEY:METHOD=NONE")
                continue
            n_key += 1
            line = f'#EXT-X-KEY:METHOD=AES-128,URI="key{n_key}.bin"'
            if a.get("IV") and _HLS_IV.match(a["IV"]):
                line += f",IV={a['IV']}"
            out.append(line)
        elif e[0] == "map":
            n_map += 1
            out.append(f'#EXT-X-MAP:URI="init{n_map}.mp4"')
        elif re.match(r"#EXTINF:[\d.]+,?[^\r\n,\"]*$", e[1]) or (e[1].split(":")[0] in HLS_KEPT_TAGS and e[1].split(":")[0] != "#EXTINF"
                                                              and re.match(r"^#[A-Z0-9-]+(:[\w.:+-]*)?$", e[1])):
            out.append(e[1])
    return "\n".join(out) + "\n"


def _hls_files(entries):
    """[(local name, url, span)] to fetch, in playlist order."""
    files, n_seg, n_key, n_map, ext = [], 0, 0, 0, _seg_ext(entries)
    for e in entries:
        if e[0] == "seg":
            n_seg += 1
            files.append((f"seg{n_seg:05d}{ext}", e[1], e[2]))
        elif e[0] == "key" and e[2]:
            n_key += 1
            files.append((f"key{n_key}.bin", e[2], None))
        elif e[0] == "map":
            n_map += 1
            files.append((f"init{n_map}.mp4", e[1], e[2]))
    return files


_HLS_LOCAL = threading.local()


def _hls_open(url, headers, timeout=(10, 30)):
    """GET with one HTTP session per thread (connections kept open between segments): a public address
    only (each redirect too)."""
    import requests
    session = getattr(_HLS_LOCAL, "session", None)
    if session is None:
        session = _HLS_LOCAL.session = requests.Session()
    return safe_get(session, url, headers=headers, timeout=timeout, stream=True)


def _hls_get(url, headers, timeout=(10, 30), limit=HLS_MAX_SEGMENT):
    """-> (body, at most `limit` bytes, final url, encoding)"""
    with _hls_open(url, headers, timeout) as r:
        r.raise_for_status()
        return read_capped(r, limit), r.url, r.encoding


def _hls_save(target, url, headers, span=None, limit=HLS_MAX_SEGMENT):
    """Writes a piece to `target` as it comes (one of a 4K film weighs 25 MB, and eight come at a time). -> its size"""
    wanted = span[1] if span else None
    if wanted and wanted > limit:
        raise ValueError("morceau trop grand")
    if span:
        headers = {**headers, "Range": f"bytes={span[0]}-{sum(span) - 1}"}
    with _hls_open(url, headers) as r:
        r.raise_for_status()
        if not span and not r.headers.get("content-encoding"):
            said = r.headers.get("content-length") or ""
            wanted = int(said) if said.isdigit() else None
        skip = span[0] if span and r.status_code != 206 else 0        # the whole file was sent: the piece is cut out of it
        size = 0
        with open(target, "wb") as f:
            for chunk in r.iter_content(65536):
                if skip:
                    skip, chunk = max(0, skip - len(chunk)), chunk[skip:]
                if span:
                    chunk = chunk[:wanted - size]
                size += len(chunk)
                if size > limit:
                    raise ValueError("réponse trop grande")
                f.write(chunk)
                if span and size == wanted:
                    break
    if not size or (wanted and size != wanted):
        raise ValueError(f"morceau incomplet ({size} octets sur {wanted})" if size else "réponse vide")
    return size


def refused(url, headers):
    """Whether its host refuses this address (nothing of it is read)."""
    try:
        with _hls_open(url, headers) as r:
            return r.status_code in (401, 403)
    except Exception:
        return False


def _hls_entries(url, headers, texts=None):
    """What a stream is made of (hls_parse_media), its best variant when it has several; None when it is not one
    hls_download can take, said in the log. texts: playlists read already, by address."""
    text, base = ((texts or {}).get(url), url)
    if text is None:
        text, base = _hls_text(url, headers)
    if text is None:
        return None
    entries, reason = hls_parse_media(text, base)
    if entries is None:
        print(f"hls: {reason}, left to ffmpeg")
        return None
    first = next(e[1] for e in entries if e[0] == "seg")
    if signed_like(first, base) and refused(first, headers):
        entries, _ = hls_parse_media(signed_playlist(text, base), base)
    return entries


def _hls_text(url, headers):
    """(the playlist of a stream's pieces, its best variant when it has several, and its address); (None, url) when there is none."""
    import requests
    nothing = None, url
    try:
        # stream=True: a direct MP4 is only peeked at, never fetched whole here
        with safe_get(requests, url, headers=headers, timeout=(10, 30), stream=True) as r:
            r.raise_for_status()
            head = r.raw.read(64, decode_content=True) or b""
            if not head.lstrip(b"\xef\xbb\xbf \r\n\t").startswith(b"#EXTM3U"):
                return nothing
            body = head + (r.raw.read(HLS_MAX_PLAYLIST + 1, decode_content=True) or b"")
            if len(body) > HLS_MAX_PLAYLIST:
                raise ValueError("playlist trop grande")
            text, base = body.decode(r.encoding or "utf-8", "replace").lstrip("\ufeff"), r.url
    except Exception as e:
        print(f"hls: playlist {url[:80]}: {e}")
        return nothing
    for _ in range(3):
        if "#EXT-X-STREAM-INF" not in text:
            break
        best = hls_parse_master(text, base)
        if not best:
            return nothing
        variant, audio_group = best
        if audio_group:
            print("hls: separate audio track, left to ffmpeg")
            return nothing
        if signed_like(variant, base) and refused(variant, headers):
            variant = signed_like(variant, base)
        try:
            body, base, encoding = _hls_get(variant, headers, limit=HLS_MAX_PLAYLIST)
        except Exception as e:
            print(f"hls: variant {variant[:80]}: {e}")
            return nothing
        text = body.decode(encoding or "utf-8", "replace").lstrip("\ufeff")
    return text, base


def _hls_mark(inputs, source):
    """What tells a stream from another: `source`, and how each of its playlists is cut. Its addresses change at each try."""
    import hashlib
    cut = "\n".join(e[1] if e[0] == "line" and e[1].startswith("#EXTINF") else f"{e[0]} {e[2] if e[0] == 'seg' else ''}"
                    for entries in inputs for e in entries)
    return hashlib.sha1(f"{source or ''}\n{len(inputs)}\n{cut}".encode()).hexdigest()


def hls_download(url, output, item, headers=None, workers=HLS_WORKERS, more_inputs=(), output_args=(), fmt="mp4", source=None, texts=None):
    """Downloads an HLS stream several segments at a time, then assembles it into `output`.
    more_inputs, output_args, fmt: ffmpeg_download's (a sound in a playlist of its own, what is taken of each, the container).
    source: what names this stream among those of a title, whatever its tokens. texts: {address: playlist} of a host that answers
    nobody but the page that plays it (movix's Vodix), read there.
    True: written. False: failed (the caller may try plain ffmpeg). None: not a stream this
    can take (direct MP4, live, separate audio…): use ffmpeg. NoRoom: it does not fit."""
    from concurrent.futures import ThreadPoolExecutor, as_completed
    headers = dict(headers or {})
    inputs = []
    for address in (url, *more_inputs):
        entries = _hls_entries(address, headers, texts)
        if entries is None:
            return None
        inputs.append(entries)

    output = Path(output)
    # Hidden folder next to the file (same disk, skipped by the library scan). Kept after a
    # pause / stop: the next try only fetches the segments still missing — never those of another
    # stream of the title (they have the same names)
    work = _pieces(output)
    mark, known = work / "source", _hls_mark(inputs, source)
    try:
        same = mark.read_text(encoding="utf-8") == known
    except OSError:
        same = False
    if not same:
        shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True, exist_ok=True)
    mark.write_text(known, encoding="utf-8")
    # The second stream (a sound) has its own folder, and is fetched along with the first
    folders = [work, *(work / str(k) for k in range(1, len(inputs)))]
    files = []
    for folder, entries in zip(folders, inputs):
        folder.mkdir(exist_ok=True)
        listed = _hls_files(entries)
        files += [(i / len(listed), folder / name, src, span) for i, (name, src, span) in enumerate(listed)]
    files.sort(key=lambda f: f[0])
    spans = [span for _, path, _, span in files if path.name.startswith("seg")]
    segs, whole = len(spans), sum(x[1] for x in spans) if all(spans) else None
    if segs > HLS_MAX_SEGMENTS * len(inputs):
        print(f"hls: {segs} segments, too many")
        return False
    state = {"done": 0, "bytes": 0, "new": 0, "full": None, "once": False}
    lock = threading.Lock()
    stop = threading.Event()
    throttle = Throttle()
    t0 = time.monotonic()

    for _, p, _, _ in files:
        if p.name.startswith("seg") and p.exists() and p.stat().st_size > 0:
            state["done"] += 1
            state["bytes"] += p.stat().st_size

    def report(force=False):
        done = state["done"]
        speed = state["new"] / max(time.monotonic() - t0, 0.001)
        total = whole or (state["bytes"] * segs / done if done else None)
        eta = (total - state["bytes"]) / speed if total and speed > 0 else None
        # The pieces stay until the file made of them is written: twice its size, known after a few of them
        if total and (whole or done * 50 >= segs) and not state["full"]:
            left = total - state["bytes"]
            if not _room_for(work, left + total):
                state["full"], state["once"] = total, _room_for(work, left)
                stop.set()
        video_progress(item, state["bytes"], total, speed, percent=done * 100 / segs, eta=eta,
                       throttle=throttle, force=force)

    def fetch(target, src, span):
        name = target.name
        if target.exists() and target.stat().st_size > 0:
            return
        tmp = target.with_name(name + ".tmp")
        for attempt in range(HLS_RETRIES):
            if stop.is_set():
                return
            try:
                size = _hls_save(tmp, src, headers, span, HLS_MAX_KEY if name.startswith("key") else HLS_MAX_SEGMENT)
                os.replace(tmp, target)
                if name.startswith("seg"):
                    with lock:
                        state["done"] += 1
                        state["bytes"] += size
                        state["new"] += size
                        report()
                return
            except Exception as e:
                if attempt == HLS_RETRIES - 1:
                    raise RuntimeError(f"{name}: {e}") from e
                time.sleep(2 ** attempt)

    ok_ = True
    report()
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = [pool.submit(fetch, path, src, span) for _, path, src, span in files]
        for f in as_completed(futures):
            try:
                f.result()
            except Exception as e:
                print(f"hls: {e}")
                ok_ = False
                stop.set()
    if ok_:
        report(force=True)
    if state["full"]:
        shutil.rmtree(work, ignore_errors=True)
        if texts or not state["once"]:
            raise NoRoom(state["full"])
        print("hls: no room for the pieces and the film together, left to ffmpeg")
        return None
    if not ok_:
        return False

    emit("progress", item="Assemblage de la vidéo…", percent=100)
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-loglevel", "error", "-y"]
    for folder, entries in zip(folders, inputs):
        (folder / "local.m3u8").write_text(hls_local_playlist(entries), encoding="utf-8")
        cmd += [*_LOCAL, "-i", str(folder / "local.m3u8")]
    # Picture and sound apart start where their first pieces say: together only on the same clock (ffmpeg starts each
    # input at zero). A clock that jumps (a discontinuity) is put right by ffmpeg, which it does not do for a kept one
    if len(inputs) > 1 and not any(e == ("line", "#EXT-X-DISCONTINUITY") for entries in inputs for e in entries):
        cmd[1:1] = ["-copyts"]
        output_args = [*output_args, "-avoid_negative_ts", "make_zero"]
    codec = _length_and_codec(work / "local.m3u8", before=_LOCAL)[1]
    cmd += [*output_args, "-c", "copy", *_hevc_args(codec, fmt), "-f", fmt, str(output)]
    try:
        done = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=sys.stderr).returncode == 0
    except FileNotFoundError:
        emit("error", message="ffmpeg n'est pas installé", item=item, fatal=False)
        return False
    done = done and output.exists() and output.stat().st_size > 0
    shutil.rmtree(work, ignore_errors=True)
    return done


# ── One video or another ─────────────────────────────────────────────────────
# « Same size, same length » is also true of the copies two sites made of one episode: a sound taken with one would slip on
# the other. Copies of one stream have the same pictures, each of the same weight, but for the few bytes a container adds to it.

SAME_BYTES, SAME_SHARE = 48, 0.01       # what those marks are, at most
HEAD = 400                              # …with what one picture in ten, that stands by itself, carries of its stream's head
HEAVY, ENOUGH = 1500, 12                # as many pictures of that weight tell a video from another (a black screen says nothing)
LOOKED_AT = (0.5, 0.25, 0.75, 0.4, 0.6)  # where, in the order they are tried: two places must agree
_LOCAL = ("-allowed_extensions", "ALL", "-protocol_whitelist", "file,crypto")


def _packets(source, stream, part="", before=()):
    """[(second, bytes)] of the packets of one stream of a file, in the order they are written."""
    out = []
    for line in _ffprobe(source, "packet=pts_time,size", before=(
            *before, "-select_streams", stream, *(("-read_intervals", part) if part else ()), "-of", "csv=p=0")).splitlines():
        try:
            second, size = line.split(",")[:2]
            out.append((float(second), int(size)))
        except ValueError:              # a picture without its time
            return []
    return out


def picture_weights(path, start, seconds):
    """[(second, bytes)] of the pictures of a part of a video: from the last one before `start` that stands by itself."""
    return _packets(path, "v:0", f"{max(start, 0):.3f}%+{seconds:.3f}")


def same_pictures(few, many):
    """Where the pictures `few` are among `many`: the seconds from one clock to the other. None when they are not, or weigh too
    little to say."""
    if sum(size > HEAVY for _, size in few) < ENOUGH:
        return None
    found = []
    for k in range(len(many) - len(few) + 1):
        others = whole = 0
        for i, (_, size) in enumerate(few):
            differ = abs(size - many[k + i][1])
            others, whole = others + (differ > max(SAME_BYTES, size * SAME_SHARE)), whole + differ
            if (differ > HEAD and differ > size * SAME_SHARE) or others * 10 > len(few):
                break
        else:
            found.append((whole, many[k][0] - few[0][0]))
    return min(found)[1] if found else None


def _clock(path, seconds, pictures):
    """What to add to a clock for it to be that of `path`, a video of that length, when two places of it say the same. pictures(at): the
    pictures the other video has from second `at` of the film on, and that second on its clock."""
    said = None
    for share in LOOKED_AT if seconds else ():
        few, at = pictures(seconds * share)
        if not few:
            return None                 # it does not answer: nothing is sure
        around = seconds * share + few[0][0] - at       # (the film's second they are at, give or take a piece)
        shift = same_pictures(few, picture_weights(path, around - 15, few[-1][0] - few[0][0] + 30))
        if shift is None and sum(size > HEAVY for _, size in few) < ENOUGH:
            continue                    # a still picture says nothing: elsewhere
        if shift is None or (said is not None and abs(shift - said) > 0.02):
            return None
        if said is not None:
            return said
        said = shift
    return None


def same_film(path, other):
    """The seconds to add to the clock of a file for it to be that of `path`, when both are the same video for sure; else None."""
    return _clock(path, probe_duration(path), lambda at: (picture_weights(other, at, 4), at))


def _hls_part(entries, at, pieces=2):
    """(the playlist's entries of a few pieces of a stream from second `at` on, with what they are read by, the second they start at)."""
    now, seconds, start, number, head, part = 0.0, 0.0, 0.0, 0, {}, []
    for e in entries:
        if e[0] == "line":
            name, _, said = e[1].partition(":")
            if name == "#EXTINF":
                seconds = float(said.split(",")[0])
            elif name == "#EXT-X-MEDIA-SEQUENCE":
                number = int(said)
        elif e[0] == "seg":
            if part or now + seconds > at:
                if not part:            # (a key that says no more is used with the number of its piece)
                    start, part = now, [("line", "#EXTM3U"), ("line", "#EXT-X-TARGETDURATION:60"), ("line", f"#EXT-X-MEDIA-SEQUENCE:{number}"), *head.values()]
                part += [("line", f"#EXTINF:{seconds},"), e]
                pieces -= 1
                if not pieces:
                    break
            now, number = now + seconds, number + 1
        else:
            head[e[0]] = e
            if part:
                part.append(e)
    return [*part, ("line", "#EXT-X-ENDLIST")] if part else [], start


def _hls_packets(entries, headers, at, stream, pieces):
    """(the packets of a few pieces of a stream from second `at` on, the second the first piece starts at)."""
    import tempfile
    part, start = _hls_part(entries, at, pieces)
    with tempfile.TemporaryDirectory(prefix="nexus-") as d:
        for name, src, span in _hls_files(part):
            _hls_save(Path(d) / name, src, headers, span, HLS_MAX_KEY if name.startswith("key") else HLS_MAX_SEGMENT)
        local = Path(d) / "local.m3u8"
        local.write_text(hls_local_playlist(part), encoding="utf-8")
        return _packets(local, stream, before=_LOCAL), start


def same_video(path, url, sound, headers, texts=None):
    """When a file is the video of a stream for sure: the second of the file a sound of that stream (its playlist, apart) begins at; else
    None. A few pieces are fetched for it. texts: hls_download's."""
    try:
        video, voice = _hls_entries(url, headers, texts), _hls_entries(sound, headers, texts)
        if not video or not voice:
            return None

        def pictures(at):
            found, start = _hls_packets(video, headers, at, "v:0", 2)
            # (the last ones may be cut with their piece)
            return found[:-3], found[0][0] + at - start if found else 0
        clock = _clock(path, probe_duration(path), pictures)
        if clock is None:
            return None
        first = _hls_packets(voice, headers, 0, "a:0", 1)[0]
        return first[0][0] + clock if first else None
    except Exception as e:
        print(f"même vidéo ? {e}")
        return None


def http_download(session, url, output, item, headers=None, timeout=30):
    """Plain HTTP download with progress. True when complete."""
    throttle = Throttle()
    try:
        r = safe_get(session, url, headers=headers, stream=True, timeout=timeout)
        if r.status_code >= 400:
            return False
        total = int(r.headers.get("content-length", 0)) or None
        done, t0 = 0, time.monotonic()
        with open(output, "wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 256):
                if chunk:
                    f.write(chunk)
                    done += len(chunk)
                    speed = done / max(time.monotonic() - t0, 0.001)
                    video_progress(item, done, total, speed, throttle=throttle)
        video_progress(item, done, total or done, None, percent=100, force=True)
        return done > 0 and (total is None or done >= total)
    except Exception as e:
        print(f"http_download: {e}")
        return False


NXP = "NXP|"   # marker of yt-dlp progress lines

NXPP = "NXPP|"  # marker of yt-dlp post-processing lines (merge, thumbnail, metadata…)

YTDLP_PROGRESS = [
    "--newline", "--progress",
    "--progress-template",
    "download:" + NXP + "%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s",
    # Printed even when --print makes yt-dlp quiet (no « [Merger] » line then): tells when
    # the download is over and the long, silent merge of image and sound runs
    "--progress-template", "postprocess:" + NXPP + "%(progress.status)s|%(progress.postprocessor)s",
]


_js_args = None


def ytdlp_cmd():
    """yt-dlp with a JavaScript runtime it can use: YouTube's protections need one (else
    « HTTP Error 403 » / missing formats). deno is yt-dlp's default; when it is not
    installed, Node.js (usually there) is enabled. Only with a yt-dlp that knows the option."""
    global _js_args
    if _js_args is None:
        _js_args = []
        if not shutil.which("deno") and shutil.which("node"):
            try:
                help_text = subprocess.run(["yt-dlp", "--help"], capture_output=True, text=True, timeout=30).stdout
                if "--js-runtimes" in help_text:
                    _js_args = ["--js-runtimes", "node"]
            except (OSError, subprocess.SubprocessError):
                pass
    return ["yt-dlp", *_js_args]


# Last « ERROR: … » line of the last yt-dlp run (shown to the owner instead of a bare failure)
last_ytdlp_error = None

# yt-dlp's usual errors, in plain French
_YTDLP_ERRORS = [
    (r"sign in to confirm (you.re not a bot|your age)", "YouTube demande de prouver qu'on n'est pas un robot (le serveur est bloqué par YouTube)"),
    (r"private video", "Vidéo privée"),
    (r"video unavailable|this video is not available|has been removed", "Vidéo indisponible ou supprimée"),
    (r"members.only|join this channel", "Vidéo réservée aux membres de la chaîne"),
    (r"premieres in|live event will begin|this live event", "La vidéo n'est pas encore sortie (première ou direct à venir)"),
    (r"requested format is not available|no video formats found", "Aucun format téléchargeable (yt-dlp est sans doute trop ancien)"),
    (r"http error 403|forbidden", "YouTube refuse le téléchargement (403) — yt-dlp est sans doute trop ancien"),
    (r"nsig|signature extraction failed|unable to extract|javascript runtime|js runtime", "yt-dlp ne sait plus lire YouTube — il faut le mettre à jour"),
    (r"ffmpeg|ffprobe", "ffmpeg manque ou a échoué (assemblage de la vidéo)"),
    (r"no space left", "Plus de place sur le disque"),
]


def ytdlp_reason(line):
    """« ERROR: [youtube] abc: Sign in to confirm you're not a bot… » → a short French reason."""
    if not line:
        return None
    text = re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*)?([A-Za-z0-9_-]{11}:\s*)?", "", line.strip())
    for pattern, reason in _YTDLP_ERRORS:
        if re.search(pattern, text, re.I):
            return reason
    return text[:200]


# A dead connection makes yt-dlp give up (and retry) instead of waiting forever
YTDLP_NETWORK = ["--socket-timeout", "15", "--retries", "10", "--fragment-retries", "10"]
STALL_SECONDS = 15     # no data for this long while downloading: yt-dlp is restarted (it resumes)
STALL_RESTARTS = 10


def ytdlp_run(args, item, on_line=None, stall_seconds=None):
    """Runs yt-dlp with progress lines. Returns (returncode, other stdout lines).
    Its error output still goes to the log; the last ERROR line is kept in last_ytdlp_error.
    A download that stops receiving data (YouTube sometimes just stops sending) is
    restarted, like a pause / resume by hand: yt-dlp continues the partial file."""
    stall = STALL_SECONDS if stall_seconds is None else stall_seconds
    global last_ytdlp_error
    for attempt in range(STALL_RESTARTS + 1):
        code, others, stalled = _ytdlp_once(args, item, on_line, stall)
        if not stalled:
            return code, others
        if attempt < STALL_RESTARTS:
            print(f"yt-dlp: no data for {stall} s, restart {attempt + 1}/{STALL_RESTARTS}")
    last_ytdlp_error = f"YouTube n'envoie plus rien ({STALL_RESTARTS} relances)"
    return code, others


def _ytdlp_once(args, item, on_line, stall):
    global last_ytdlp_error
    last_ytdlp_error = None
    cmd = [*ytdlp_cmd(), *YTDLP_PROGRESS, *YTDLP_NETWORK, *args]
    # A pause / cancel (SIGTERM) arriving between the start of yt-dlp and its registration
    # would leave it running alone: the stop signals wait until it is registered
    stops = {signal.SIGTERM, signal.SIGHUP}
    blocked = threading.current_thread() is threading.main_thread()
    if blocked:
        signal.pthread_sigmask(signal.SIG_BLOCK, stops)
    try:
        # Own process group: a stalled yt-dlp is stopped with its children (ffmpeg…)
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True,
                                # yt-dlp itself must not inherit the blocked signals
                                preexec_fn=(lambda: signal.pthread_sigmask(signal.SIG_UNBLOCK, stops)) if blocked else None)
    except FileNotFoundError:
        emit("error", message="yt-dlp n'est pas installé", item=item, fatal=False)
        return 127, [], False
    else:
        _CHILD_GROUPS.add(proc.pid)
    finally:
        if blocked:
            signal.pthread_sigmask(signal.SIG_UNBLOCK, stops)     # a pending stop is handled now
    try:
        return _ytdlp_follow(proc, item, on_line, stall)
    finally:
        _CHILD_GROUPS.discard(proc.pid)


def _ytdlp_follow(proc, item, on_line, stall):
    global last_ytdlp_error
    throttle = Throttle()
    others = []
    # Watchdog: only while data is being downloaded (merging / embedding prints nothing for a while)
    state = {"last": time.monotonic(), "downloading": False, "stalled": False, "merging": False}

    def watchdog():
        while proc.poll() is None:
            time.sleep(1)
            if state["downloading"] and time.monotonic() - state["last"] > stall:
                state["stalled"] = True
                try:
                    os.killpg(proc.pid, 9)
                except OSError:
                    proc.kill()
                return
    threading.Thread(target=watchdog, daemon=True).start()

    tail = {"line": None}

    def post_processing(line):
        # Post-processing (merge, thumbnail…): nothing is downloaded any more, the long
        # silent merge of a big video must not be taken for a stall
        state["last"] = time.monotonic()
        state["downloading"] = False
        status, _, pp = line[len(NXPP):].strip().partition("|")
        if pp == "Merger":
            # stdout and stderr are read by two threads: a progress line read after this one
            # must not turn the watchdog back on while the (silent) merge runs
            state["merging"] = status == "started"
            if status == "started":
                emit("progress", item="Assemblage de l'image et du son…", percent=100)

    def read_errors():
        global last_ytdlp_error
        for err in proc.stderr:
            if err.startswith(NXPP):       # yt-dlp writes post-processing progress on stderr
                post_processing(err)
                continue
            sys.stderr.write(err)
            if err.startswith("ERROR"):
                last_ytdlp_error = err.strip()
            elif err.strip() and not err.startswith("WARNING"):
                tail["line"] = err.strip()      # « yt-dlp: error: … », a Python traceback's last line…
    reader = threading.Thread(target=read_errors, daemon=True)
    reader.start()
    num = lambda v: float(v) if v not in (None, "", "NA", "None") else None
    for line in proc.stdout:
        line = line.rstrip("\n")
        state["last"] = time.monotonic()
        if line.startswith(NXPP):        # (yt-dlp prints them on stderr; handled there too)
            post_processing(line)
            continue
        state["downloading"] = line.startswith(NXP) and not state["merging"]
        if line.startswith(NXP):
            parts = line[len(NXP):].split("|")
            if len(parts) >= 5:
                done, total, estimate, speed, eta = (num(x) for x in parts[:5])
                if total and done is not None and done >= total:
                    state["downloading"] = False      # this file is complete: what follows is not a stall
                video_progress(item, done or 0, total or estimate, speed, eta=eta, throttle=throttle)
        elif line:
            if line.startswith("[Merger]"):
                # Merging a big video takes a while with no progress: say so (do not pause it!)
                emit("progress", item="Assemblage de l'image et du son…", percent=100)
            others.append(line)
            if on_line:
                on_line(line)
            print(line)
    proc.wait()
    reader.join(timeout=5)
    if proc.returncode and not last_ytdlp_error:
        # Failed without an « ERROR: » line: keep what it said last, else its exit code
        last_ytdlp_error = tail["line"] or f"yt-dlp s'est arrêté (code {proc.returncode})"
    return proc.returncode, others, state["stalled"]


# ── Series folders ────────────────────────────────────────────────────────────

def norm_title(text: str) -> str:
    """« Georgie_&_Mandy's_First_Marriage » == « Georgie & Mandy's First Marriage »:
    no accents, case, spaces, underscores or punctuation."""
    import unicodedata
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", "", text)


# Words that tell no title from another: a site finds « les » and « de » inside any word
EMPTY_WORDS = set("a an and au aux d de des du en et ga in is l la le les ni no of on the to un une wa wo".split())
_ROMAN = {"ii": "2", "iii": "3", "iv": "4", "vi": "6", "vii": "7", "viii": "8", "ix": "9"}


def words_of(text) -> list:
    """« Re:Zero kara… » → re, zero, kara…; « L'Île infernale » → l, ile, infernale; « Rocky II » → rocky, 2."""
    import unicodedata
    text = unicodedata.normalize("NFKD", str(text or "").lower())
    return [_ROMAN.get(w, w) for w in re.findall(r"[a-z0-9]+", "".join(ch for ch in text if not unicodedata.combining(ch)))]


CLOSE = 0.6     # both words of two, two of three, three of four


def closeness(query, names) -> float:
    """How close a title is to what was typed, by the best of its names: 4 called that, 3 begins with it, 2 so without its
    spaces, 1 to 1.5 every word (or nearly: « kaizen »; the fewer others, the closer), else the part of the words it has.
    For the sites whose own search answers any title that has the letters of one word (scan-manga, « les gouttes de
    dieu »: 20 of them, none with « gouttes » nor « dieu »)."""
    from difflib import SequenceMatcher
    typed, best = words_of(query), 0
    if not typed:           # another alphabet: the site's own order
        return CLOSE
    told = [w for w in typed if w not in EMPTY_WORDS] or typed
    for have in filter(None, map(words_of, names)):
        if "".join(have) == "".join(typed):
            return 4
        if have[:len(typed)] == typed:
            best = max(best, 3)
        elif "".join(have).startswith("".join(typed)):
            best = max(best, 2)
        # (« dan » is a word of « Dan Da Dan », not the beginning of « Dancer »)
        found = sum(any(h == w or (len(w) > 3 and h.startswith(w)) or (len(w) > 4 and SequenceMatcher(None, w, h).ratio() >= 0.8)
                        for h in have) for w in told)
        # « solo levelling »: « Solo Leveling » before « Solo Leveling : Ragnarok »
        best = max(best, 1 + min(len(typed) / len(have), 1) / 2 if found == len(told) else found / len(told))
    return best


# Where a torrent's name stops being the title: « Georgie.and.Mandys.First.Marriage.S02.1080p… »
_RELEASE_TAIL = re.compile(
    r"(?i)(?:^|[\s._\-\[(])(?:s\d{1,2}(?:e\d{1,3})?|saisons?[\s._]*\d+|seasons?[\s._]*\d+|(?:19|20)\d{2}|\d{3,4}p|"
    r"complete|integrale|intégrale|multi|truefrench|french|vff|vostfr|vosta|webrip|web-?dl|bluray|hdtv)(?=$|[\s._\-\])])")


def release_title(name: str) -> str:
    """Title part of a folder name: « Georgie.and.Mandys.First.Marriage.S02.1080p » → « Georgie and Mandys First Marriage »."""
    m = _RELEASE_TAIL.search(name or "")
    head = name[:m.start()] if m and m.start() > 0 else (name or "")
    return re.sub(r"[._]+", " ", head).strip(" -")


# A folder named the way Jellyfin reads it (Nexus renames the library so: services/renamer.ts)
_JELLYFIN_NAME = re.compile(r"\[tmdbid-\d+\]$|^.+ \((?:19|20)\d{2}\)$")


def _hint_tmdb(folder: Path):
    try:
        return int(title_hint(folder)["tmdb_id"])
    except (ValueError, KeyError, TypeError):
        return None


def _files(folder: Path):
    """Files of a series folder that can be moved (not the ones still being written)."""
    return [p for p in folder.rglob("*") if p.is_file() and p.name != ".nexus.json"
            and not p.name.startswith(".part-") and not any(s.startswith(".part-") for s in p.relative_to(folder).parts[:-1])]


def library_folder(dest, folder):
    """The library title's own folder in `dest` (--folder: Nexus found the title there, whatever the site
    calls it), or None: only the plain name of a folder that is there (never a path, never hidden)."""
    if not isinstance(folder, str) or not folder or folder != Path(folder).name or folder.startswith((".", "-")):
        return None
    p = Path(dest) / folder
    return p if p.is_dir() else None


def series_folder(dest, title: str, default_name: str, tmdb_id=None, merge=True, folder=None) -> Path:
    """The folder of this series in `dest`, whatever downloaded it first.

    Each script names folders its own way (movix « Titre_avec_underscores »,
    OxTorrent « Titre avec espaces »), and TMDB's French title can change between
    two downloads: an automatic download then made a second folder, so the library
    showed the series twice. The folder already there for this series — same TMDB
    id in its .nexus.json, or same name once spaces / punctuation are ignored (and
    no other TMDB id) — is used; when there are several, the others are merged
    into the one with the most files (unless merge=False: only looked at). The library show's folder
    (`folder`, given by Nexus) comes first, as it is."""
    found = library_folder(dest, folder)
    if found:
        return found
    dest = Path(dest)
    # A name chosen by a site (TMDB title « .. », a « / » in it): never a folder outside `dest`, never hidden
    if not isinstance(default_name, str) or not default_name.strip(". ") or default_name != Path(default_name).name:
        default_name = Path(str(default_name or "")).name.lstrip(".").strip() or "Sans titre"
    default_name = default_name.lstrip(".").strip() or "Sans titre"
    default = dest / default_name
    names = {norm_title(title), norm_title(default_name)} - {""}
    matches = []
    try:
        entries = sorted(dest.iterdir())
    except OSError:
        entries = []
    for d in entries:
        if not d.is_dir() or d.name.startswith("."):
            continue
        tid = _hint_tmdb(d)
        same_name = norm_title(d.name) in names or norm_title(release_title(d.name)) in names
        if (tmdb_id and tid == int(tmdb_id)) or (same_name and (not tmdb_id or tid in (None, int(tmdb_id)))):
            matches.append(d)
    if not matches:
        return default
    # Keep the folder Nexus renamed for Jellyfin (« Titre (2008) [tmdbid-1396] »), else one named
    # after the series (not a torrent's release name), then the fullest one
    target = max(matches, key=lambda d: (bool(_JELLYFIN_NAME.search(d.name)), release_title(d.name) == d.name.replace("_", " ").strip(),
                                         len(_files(d)), d == default))
    for other in (matches if merge else []):
        if other == target:
            continue
        for f in _files(other):
            to = target / f.relative_to(other)
            if to.exists():
                continue
            try:
                to.parent.mkdir(parents=True, exist_ok=True)
                f.replace(to)
            except OSError as e:
                print(f"series merge: {e}")
        if not _files(other):
            (other / ".nexus.json").unlink(missing_ok=True)
            for sub in sorted((p for p in other.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
                try:
                    sub.rmdir()
                except OSError:
                    pass
            try:
                other.rmdir()
            except OSError:
                pass
    return target


# ── Manga folders ─────────────────────────────────────────────────────────────
# « <Titre>/VF/Chapitre 12.pdf » or « .cbz »: each site saves its chapters its own way, in the same folder

def title_hint(folder) -> dict:
    """What the scripts left next to a title (.nexus.json: « anime_sama », « comics »), {} without one."""
    try:
        data = json.loads((Path(folder) / ".nexus.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_title_hint(folder, key: str, value: dict) -> None:
    """Keeps `value` under `key` in the title's .nexus.json, what the other scripts wrote there stays.
    Never a reason to fail a download."""
    try:
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        data = title_hint(folder)
        if data.get(key) == value:
            return
        data[key] = value
        (folder / ".nexus.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as e:
        print(f"hint: {e}")


def manga_folder(dest, title: str, default_name: str, folder=None, mine=None) -> Path:
    """The folder of this manga in `dest`, whichever site its chapters came from: the library title's own
    one (`folder`: Nexus found it), else the one this site's downloads went to (`mine`: says so from its
    .nexus.json; with chapters still in it), else the one named `default_name`, else the only one with that
    name written otherwise (accents, case, punctuation; never a comic's), else a new `default_name`."""
    found = library_folder(dest, folder)
    if found:
        return found
    dest = Path(dest)
    # A name chosen by a site (TMDB title « .. », a « / » in it): never a folder outside `dest`, never hidden
    if not isinstance(default_name, str) or not default_name.strip(". ") or default_name != Path(default_name).name:
        default_name = Path(str(default_name or "")).name.lstrip(".").strip() or "Sans titre"
    default_name = default_name.lstrip(".").strip() or "Sans titre"
    default = dest / default_name
    try:
        dirs = [d for d in sorted(dest.iterdir()) if d.is_dir() and not d.name.startswith(".")]
    except OSError:
        dirs = []
    hints = {d: title_hint(d) for d in dirs}
    if mine:
        for d in dirs:
            if mine(hints[d]) and _files(d):
                return d
    if default in hints:
        return default
    want = norm_title(title)
    alike = [d for d in dirs if want and norm_title(d.name) == want and not hints[d].get("comics")]
    return alike[0] if len(alike) == 1 else default


def chapter_there(folder, name: str):
    """A chapter (« Chapitre 12 ») already in this version's folder (« One Piece/VF »), in any form the
    library reads — .pdf, .cbz, .zip, a folder of pages —, whichever site it came from; else None."""
    folder = Path(folder)
    for ext in (".pdf", ".cbz", ".zip"):
        p = folder / f"{name}{ext}"
        if p.is_file():
            return p
    p = folder / name
    try:
        return p if any(f.is_file() and not f.name.startswith(".") for f in p.iterdir()) else None
    except OSError:
        return None
