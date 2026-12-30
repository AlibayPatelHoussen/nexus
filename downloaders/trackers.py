"""
trackers.py — every tracker of a torrent at once, for aria2 (oxtorrent.py, torrent911.py).

The sites give a magnet and nothing else (no .torrent file any more, December 2026): everything, the list
of files included, comes from the people who share the torrent, and it is the trackers that know them.
aria2 alone is bad at finding them: it asks one tracker, the first of the magnet that answers, for the whole
download (each silent one before it costs 15 s); as long as it only has the magnet it says that it has nothing
left to receive, and some trackers then name nobody who has the files; its DHT starts without knowing anybody. So aria2 is given a single tracker, this one, on 127.0.0.1: it asks the magnet's trackers and the
public ones that answer these days, all together, over UDP and over HTTP (a network that lets no UDP out
still finds people), and hands everybody they know to aria2.

It also knows why nobody comes, which aria2 never says: no tracker answers (the server's network), or
they answer that nobody shares this torrent any more.
"""

import json
import os
import random
import re
import secrets
import socket
import struct
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qsl, quote_from_bytes, unquote, urlparse

import requests

import nexus_cli

LIST_FILE = Path(__file__).resolve().parent / "data" / "trackers.json"
# The public trackers that answer, checked every day by this project
LIST_URLS = ("https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt",
             "https://cdn.jsdelivr.net/gh/ngosang/trackerslist@master/trackers_best.txt")
# When the list cannot be read: the ones of December 2026
KNOWN = """udp://tracker.opentrackr.org:1337/announce udp://open.stealth.si:80/announce
    udp://tracker.torrent.eu.org:451/announce udp://open.demonii.com:1337/announce udp://open.tracker.cl:1337/announce
    udp://exodus.desync.com:6969/announce udp://tracker.qu.ax:6969/announce udp://explodie.org:6969/announce""".split()
# Always asked: nearly every public tracker speaks UDP only
OVER_HTTP = """http://tracker.opentrackr.org:1337/announce http://open.tracker.cl:1337/announce
    http://tracker.qu.ax:6969/announce http://tracker.dler.org:6969/announce http://tracker2.dler.org:80/announce
    https://tracker.aburaya.live:443/announce""".split()
MAX_TRACKERS = 60
TESTS = nexus_cli.ALLOW_PRIVATE      # the magnet's own trackers only, on this machine: nobody else is asked

# aria2 takes one entry to the DHT and knows none itself
DHT_NODES = (("router.bittorrent.com", 6881), ("dht.transmissionbt.com", 6881), ("dht.libtorrent.org", 25401),
             ("router.utorrent.com", 6881), ("dht.aelitis.com", 6881))

UDP_WAITS = (4, 6)          # seconds; a lost packet is sent again once
FIRST_ANSWERS_S = 3         # aria2 waits this long for the first trackers
ENOUGH = 40                 # people known: aria2 comes back less often
HANDED = 200                # people given at a time, among the last ones named (a download may last for hours)
KEPT = 5 * HANDED
AGENT = "aria2/1.37.0"      # a few trackers refuse clients they do not know


class Refused(Exception):
    """The tracker answered, but not with people."""


# ── What a tracker says ───────────────────────────────────────────────────────

def bdecode(data):
    """The value of a .torrent file or of a tracker's answer (ValueError when it is not one)."""
    def read(i, depth):
        kind = data[i:i + 1]
        if kind == b"i":
            end = data.index(b"e", i)
            return int(data[i + 1:end]), end + 1
        if kind.isdigit():
            start = data.index(b":", i, i + 12) + 1
            end = start + int(data[i:start - 1])
            if end > len(data):
                raise ValueError("cut")
            return data[start:end], end
        if kind not in (b"l", b"d") or depth > 20:
            raise ValueError("not bencoded")
        i, items = i + 1, []
        while data[i:i + 1] != b"e":
            value, i = read(i, depth + 1)
            items.append(value)
        if kind == b"l":
            return items, i + 1
        if not all(isinstance(k, bytes) for k in items[::2]):
            raise ValueError("not bencoded")
        return dict(zip(items[::2], items[1::2])), i + 1
    return read(0, 0)[0]


def _people(packed):
    """« 4 bytes of address, 2 of port », one after the other -> {(ip, port)}, public addresses only."""
    found = set()
    for i in range(0, len(packed) - 5, 6):
        ip, port = socket.inet_ntoa(packed[i:i + 4]), int.from_bytes(packed[i + 4:i + 6], "big")
        if port and nexus_cli.public_host(ip):
            found.add((ip, port))
    return found


def _address(host):
    """The host's IPv4 address, refused when it is on the server's own network (the page chose the host)."""
    ip = socket.gethostbyname(host)
    if not nexus_cli.public_host(ip):
        raise nexus_cli.PrivateAddress(f"adresse refusée : {host}")
    return ip


def _exchange(sock, packet, action, number):
    """Sends a request to a UDP tracker, gives what follows « action, number » in its answer."""
    for wait in UDP_WAITS:
        sock.send(packet)
        end = time.monotonic() + wait
        while (left := end - time.monotonic()) > 0:
            sock.settimeout(left)
            try:
                data = sock.recv(65536)
            except socket.timeout:
                break
            if len(data) < 8 or struct.unpack(">I", data[4:8])[0] != number:
                continue
            if data[:4] == b"\0\0\0\3":
                raise Refused(data[8:].decode("utf-8", "replace")[:80])
            if struct.unpack(">I", data[:4])[0] == action:
                return data[8:]
    raise TimeoutError("no answer")


def ask_udp(url, q):
    """(interval, seeds, people) from a UDP tracker (BEP 15)."""
    u = urlparse(url)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.connect((_address(u.hostname), u.port or 80))
        number = secrets.randbits(32)
        connection = _exchange(sock, struct.pack(">QII", 0x41727101980, 0, number), 0, number)[:8]
        number = secrets.randbits(32)
        answer = _exchange(sock, connection + struct.pack(
            ">II20s20sQQQIIIiH", 1, number, q.info_hash, q.peer_id, q.downloaded, q.left, 0, 2, 0,
            secrets.randbits(32), HANDED, q.port), 1, number)
    interval, _, seeds = struct.unpack(">III", answer[:12])
    return interval, seeds, _people(answer[12:])


def ask_http(url, q):
    """(interval, seeds, people) from an HTTP(S) tracker (BEP 3 and 23)."""
    full = (f"{url}{'&' if '?' in url else '?'}info_hash={quote_from_bytes(q.info_hash, safe='')}"
            f"&peer_id={quote_from_bytes(q.peer_id, safe='')}&port={q.port}&uploaded=0&downloaded={q.downloaded}"
            f"&left={q.left}&compact=1&numwant={HANDED}&event=started")
    with requests.Session() as session:
        r = nexus_cli.safe_get(session, full, timeout=(6, 10), stream=True, headers={"User-Agent": AGENT})
        answer = bdecode(nexus_cli.read_capped(r, 512 * 1024))
    if not isinstance(answer, dict) or b"failure reason" in answer:
        raise Refused(str(answer.get(b"failure reason") if isinstance(answer, dict) else answer)[:80])
    people = answer.get(b"peers", b"")
    if isinstance(people, list):          # the long form: {ip, port} each
        people = b"".join(socket.inet_aton(p[b"ip"].decode()) + int(p[b"port"]).to_bytes(2, "big")
                          for p in people if re.fullmatch(rb"[\d.]{7,15}", p.get(b"ip", b"")))
    return int(answer.get(b"interval") or 0), int(answer.get(b"complete") or 0), _people(people)


# ── Which trackers ────────────────────────────────────────────────────────────

TRACKER = re.compile(r"(udp|https?)://[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?(/\S*)?")


def named_by(source):
    """The trackers a magnet or a .torrent file names."""
    if source.startswith("magnet:"):
        return [unquote(t).strip() for t in re.findall(r"[?&]tr(?:\.\d+)?=([^&]+)", source)]
    try:
        d = bdecode(Path(source).read_bytes())
        tiers = [[d.get(b"announce", b"")], *d.get(b"announce-list", [])]
        return [t.decode("utf-8", "replace").strip() for tier in tiers for t in tier]
    except (OSError, ValueError, TypeError, AttributeError) as e:
        print(f"trackers: {source}: {e}")
        return []


def public_ones():
    """Today's list (read once a day), else the last one read, else the known ones."""
    kept = {}
    try:
        kept = json.loads(LIST_FILE.read_text(encoding="utf-8"))
        if time.time() - kept["at"] < 86400 and kept["list"]:
            return kept["list"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    for url in LIST_URLS:
        try:
            with requests.get(url, timeout=(3, 4), stream=True) as r:
                found = nexus_cli.read_capped(r, 100_000).decode("utf-8", "replace").splitlines() if r.status_code == 200 else []
        except (requests.RequestException, ValueError) as e:
            print(f"trackers: {url}: {type(e).__name__}")
            continue
        found = [t.strip() for t in found if TRACKER.fullmatch(t.strip())][:40]
        if len(found) >= 3:
            try:
                LIST_FILE.parent.mkdir(exist_ok=True)
                LIST_FILE.write_text(json.dumps({"at": time.time(), "list": found}), encoding="utf-8")
            except OSError as e:
                print(f"{LIST_FILE}: {e}")
            return found
    return [t for t in kept.get("list") or [] if isinstance(t, str)] or KNOWN


def dht_entry(wait=2.5):
    """« address:port » of a DHT node that answers now, None when none does."""
    found, answered = [], threading.Event()
    ping = b"d1:ad2:id20:" + os.urandom(20) + b"e1:q4:ping1:t2:nx1:y1:qe"

    def one(host, port):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.settimeout(wait)
                sock.connect((_address(host), port))
                sock.send(ping)
                if b"1:y1:r" in sock.recv(2048):
                    found.append("%s:%d" % sock.getpeername())
                    answered.set()
        except (OSError, nexus_cli.PrivateAddress):
            pass

    for node in DHT_NODES:
        threading.Thread(target=one, args=node, daemon=True).start()
    answered.wait(wait)
    return found[0] if found else None


# ── The tracker given to aria2 ────────────────────────────────────────────────

class _Relay(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        swarm, u = self.server.swarm, urlparse(self.path)
        q = dict(parse_qsl(u.query, keep_blank_values=True, encoding="latin-1"))
        info_hash = q.get("info_hash", "").encode("latin-1", "replace")
        if u.path != swarm.path or len(info_hash) != 20:
            self.send_error(404)
            return
        number = {k: int(q[k]) if q.get(k, "").isdigit() else 0 for k in ("port", "left", "downloaded")}
        body = swarm.announce(SimpleNamespace(
            info_hash=info_hash, peer_id=q.get("peer_id", "").encode("latin-1", "replace")[:20].ljust(20, b"0"),
            port=min(number["port"], 65535), left=min(number["left"] or 1, 2 ** 63), downloaded=min(number["downloaded"], 2 ** 63)),
            leaving=q.get("event") == "stopped")
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Swarm:
    """Everybody the trackers know for one torrent (`source`: its magnet or its .torrent file)."""

    def __init__(self, source):
        self.trackers, seen = {}, set()
        for url in [*named_by(source), *([] if TESTS else [*OVER_HTTP, *public_ones()])]:
            u = urlparse(url) if TRACKER.fullmatch(url) else None
            key = u and (u.scheme == "udp", u.hostname.lower(), u.netloc.rpartition(":")[2] if ":" in u.netloc else "")
            if key and key not in seen and len(self.trackers) < MAX_TRACKERS:
                seen.add(key)
                self.trackers[url] = SimpleNamespace(asking=False, answered=False, fails=0, next=0.0)
        self.people = {}           # {(ip, port): True}, the last ones named at the end; the server itself too, once it has asked
        self.seeds = 0             # the most a tracker knows with all the files
        self.dht = None if TESTS else dht_entry()
        self.change = threading.Condition()
        self.path = f"/{secrets.token_urlsafe(12)}/announce"
        try:
            self.server = ThreadingHTTPServer(("127.0.0.1", 0), _Relay)
            self.server.daemon_threads, self.server.swarm = True, self
            threading.Thread(target=self.server.serve_forever, daemon=True).start()
        except OSError as e:       # aria2 then asks the magnet's trackers itself, as before
            print(f"trackers: {e}")
            self.server = None

    def aria2_options(self):
        """What makes aria2 ask here, and here only."""
        relay = [] if not self.server else [
            "--bt-exclude-tracker=*", f"--bt-tracker=http://127.0.0.1:{self.server.server_port}{self.path}", "--no-proxy=127.0.0.1"]
        return relay + ([f"--dht-entry-point={self.dht}"] if self.dht else [])

    def close(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()

    # aria2 asks

    def announce(self, q, leaving=False):
        """aria2's question, passed on to every tracker whose turn it is; the people known so far."""
        if not leaving:
            now = time.monotonic()
            with self.change:
                due = [(url, t) for url, t in self.trackers.items() if not t.asking and t.next <= now]
                for url, t in due:
                    t.asking = True
            for url, t in due:
                threading.Thread(target=self._ask, args=(url, t, q), daemon=True).start()
            with self.change:
                self.change.wait_for(lambda: len(self.people) >= ENOUGH or not any(t.asking for t in self.trackers.values()),
                                     FIRST_ANSWERS_S)
        with self.change:
            known = list(self.people)
        latest = known[-2 * HANDED:]
        chosen = random.sample(latest, min(len(latest), HANDED))
        packed = b"".join(socket.inet_aton(ip) + port.to_bytes(2, "big") for ip, port in chosen)
        again = 60 if len(known) >= ENOUGH else 10
        return b"d8:completei%de8:intervali%de12:min intervali%de5:peers%d:%be" % (self.seeds, again, again, len(packed), packed)

    def _ask(self, url, t, q):
        people = None
        try:
            interval, seeds, people = (ask_udp if url.startswith("udp:") else ask_http)(url, q)
        except Refused:                    # not with people, but it answered: the network lets the question through
            t.answered = True
        except Exception:                  # silent, gone, not a tracker any more
            pass
        with self.change:
            t.asking = False
            if people is None:             # asked again later, less and less often
                t.fails += 1
                t.next = time.monotonic() + min(60 * 2 ** t.fails, 900)
            else:
                t.fails, t.answered = 0, True
                t.next = time.monotonic() + min(max(interval, 120), 1800)
                self.seeds = max(self.seeds, seeds)
                for who in people:
                    self.people.pop(who, None)
                    self.people[who] = True
                for who in list(self.people)[:-KEPT]:
                    del self.people[who]
            self.change.notify_all()

    # Why nobody comes

    def summary(self):
        """For the server's log."""
        return (f"trackers: {sum(t.answered for t in self.trackers.values())} of {len(self.trackers)} answered, "
                f"{len(self.people)} people, {self.seeds} seeds, DHT {self.dht or 'silent'}")

    def network_blocked(self):
        """Neither a tracker nor the DHT answers: the server's network, not the torrent."""
        return not self.dht and not any(t.answered for t in self.trackers.values())
