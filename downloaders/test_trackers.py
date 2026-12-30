"""trackers.py, and oxtorrent.py's download with it: trackers, people and files made up on this machine, no network.
Run with python3 -m unittest discover downloaders"""
import hashlib
import http.server
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.parse import parse_qsl, quote, quote_from_bytes, urlparse
from urllib.request import ProxyHandler, build_opener
from urllib.error import HTTPError

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import nexus_cli
    import trackers
except ImportError:      # requests missing on this machine
    trackers = None
try:
    import oxtorrent as ox
    from test_oxtorrent import CO_DETAIL, CO_ID
except ImportError:      # bs4 / requests missing on this machine
    ox = None

HASH, PEER = bytes(range(20)), b"-A2-1-37-0-abcdefghi"
SEEDER, OTHER, THIRD = ("1.2.3.4", 6881), ("5.6.7.8", 51413), ("9.9.9.9", 7000)


def bencode(x):
    if isinstance(x, int):
        return b"i%de" % x
    if isinstance(x, str):
        x = x.encode()
    if isinstance(x, bytes):
        return b"%d:" % len(x) + x
    if isinstance(x, list):
        return b"l" + b"".join(map(bencode, x)) + b"e"
    return b"d" + b"".join(bencode(k) + bencode(x[k]) for k in sorted(x)) + b"e"


def packed(people):
    return b"".join(socket.inet_aton(ip) + port.to_bytes(2, "big") for ip, port in people)


class Udp(threading.Thread):
    """A tracker over UDP (BEP 15). `silent`: gone; `error`: it answers, but refuses."""

    def __init__(self, people=(), seeds=0, silent=False, error=None):
        super().__init__(daemon=True)
        self.people, self.seeds, self.silent, self.error, self.asked = people, seeds, silent, error, []
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(("127.0.0.1", 0))
        self.url = f"udp://127.0.0.1:{self.sock.getsockname()[1]}/announce"
        self.start()

    def run(self):
        while True:
            try:
                data, who = self.sock.recvfrom(2048)
            except OSError:
                return
            self.asked.append(data)
            action, number = struct.unpack(">II", data[8:16])
            if self.silent:
                continue
            if self.error:
                self.sock.sendto(struct.pack(">II", 3, number) + self.error, who)
            elif action == 0:
                assert struct.unpack(">Q", data[:8])[0] == 0x41727101980
                self.sock.sendto(struct.pack(">IIQ", 0, number, 77), who)
            else:
                assert struct.unpack(">Q", data[:8])[0] == 77 and len(data) == 98
                self.sock.sendto(struct.pack(">IIIII", 1, number + 1, 0, 0, 0), who)      # an answer to something else
                self.sock.sendto(struct.pack(">IIIII", 1, number, 1800, 4, self.seeds) + packed(self.people), who)


class Http:
    """A tracker over HTTP. `hides`: who says there is nothing left to receive is not told who has everything
    (chihaya and others do)."""

    def __init__(self, people=(), seeds=0, hides=False, body=None):
        tracker = self
        self.people, self.seeds, self.asked = people, seeds, []

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                q = dict(parse_qsl(urlparse(self.path).query, keep_blank_values=True, encoding="latin-1"))
                tracker.asked.append(q)
                named = () if hides and q["left"] == "0" else tracker.people
                data = body or bencode({"interval": 900, "complete": seeds, "peers": packed(named)})
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.server.server_port}/announce"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


def magnet(*named, info_hash=HASH):
    return f"magnet:?xt=urn:btih:{info_hash.hex()}&dn=x" + "".join(f"&tr={quote(t.url, safe='')}" for t in named)


@unittest.skipIf(trackers is None, "requests missing")
class Local(unittest.TestCase):
    """Made-up trackers are on 127.0.0.1, refused otherwise."""

    def setUp(self):
        for target, name, value in ((nexus_cli, "ALLOW_PRIVATE", True), (trackers, "TESTS", True),
                                    (trackers, "UDP_WAITS", (0.3, 0.3))):
            patch = mock.patch.object(target, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def tracker(self, kind, *a, **kw):
        t = kind(*a, **kw)
        self.addCleanup(t.server.server_close if kind is Http else t.sock.close)
        if kind is Http:
            self.addCleanup(t.server.shutdown)
        return t

    def swarm(self, *named):
        s = trackers.Swarm(magnet(*named))
        self.addCleanup(s.close)
        return s


class Asking(Local):
    def ask(self, swarm, **more):
        """What aria2 asks its tracker, when it only has the magnet (left=0)."""
        (address,) = [o.split("=", 1)[1] for o in swarm.aria2_options() if o.startswith("--bt-tracker=")]
        q = {"port": 6890, "left": 0, "downloaded": 0, "uploaded": 0, "compact": 1, "event": "started", **more}
        url = (f"{address}?info_hash={quote_from_bytes(HASH, safe='')}&peer_id={quote_from_bytes(PEER, safe='')}&"
               + "&".join(f"{k}={v}" for k, v in q.items()))
        answer = trackers.bdecode(build_opener(ProxyHandler({})).open(url, timeout=10).read())
        return answer, trackers._people(answer[b"peers"])

    def test_every_tracker_is_asked_at_once(self):
        gone, udp = self.tracker(Udp, silent=True), self.tracker(Udp, [SEEDER, OTHER], seeds=1)
        web = self.tracker(Http, [OTHER, THIRD], seeds=3)
        s = self.swarm(gone, udp, web)
        t0 = time.monotonic()
        answer, people = self.ask(s)
        self.assertLess(time.monotonic() - t0, 2)
        self.assertEqual(people, {SEEDER, OTHER, THIRD})
        self.assertEqual((answer[b"complete"], answer[b"min interval"]), (3, 10))      # few people: aria2 asks again soon
        # aria2's own identity and port; never « nothing left to receive »: some trackers then hide who has everything
        _, action, _, info_hash, peer, _, left, _, event, _, _, want, port = struct.unpack(">QII20s20sQQQIIIiH", udp.asked[1])
        self.assertEqual((action, info_hash, peer, left, event, want, port), (1, HASH, PEER, 1, 2, 200, 6890))
        self.assertEqual((web.asked[0]["left"], web.asked[0]["port"], web.asked[0]["peer_id"].encode("latin-1")), ("1", "6890", PEER))
        # The trackers' own delay is kept: aria2 asking again only gets what is known, and leaving asks nobody
        self.assertEqual(self.ask(s, event="", left=5000)[1], people)
        self.assertEqual(self.ask(s, event="stopped")[1], people)
        self.assertEqual((len(udp.asked), len(web.asked)), (2, 1))
        self.assertFalse(s.network_blocked())
        self.assertIn("2 of 3 answered, 3 people, 3 seeds", s.summary())

    def test_the_last_people_named(self):
        """A download may last for hours: who was named first has often left."""
        crowd = [(f"1.{n // 250}.{n % 250}.1", 6881) for n in range(1, 1201)]
        s = self.swarm(*(self.tracker(Http, crowd[i:i + 300]) for i in range(0, 1200, 300)))
        for t in s.trackers.values():                 # one tracker after the other
            for other in s.trackers.values():
                other.next = 0.0 if other is t else float("inf")
            self.ask(s)
            with s.change:
                s.change.wait_for(lambda: not t.asking, 5)
        people = self.ask(s, event="stopped")[1]
        self.assertEqual(len(people), trackers.HANDED)
        self.assertEqual(len(s.people), trackers.KEPT)
        self.assertTrue(set(crowd[300:]) <= set(s.people))       # the first tracker's go first
        self.assertTrue(people <= set(crowd[600:]))              # the last 400 named: the last two trackers'

    def test_a_network_that_blocks_torrents(self):
        s = self.swarm(self.tracker(Udp, silent=True), self.tracker(Http, body=b"<html>Connexion refus\xc3\xa9e</html>"))
        self.assertEqual(self.ask(s)[1], set())
        self.assertTrue(s.network_blocked())
        # A refusal is an answer
        s = self.swarm(self.tracker(Udp, silent=True), self.tracker(Udp, error=b"not registered"))
        self.assertEqual(self.ask(s)[1], set())
        self.assertFalse(s.network_blocked())
        s = self.swarm(self.tracker(Http, body=bencode({"failure reason": "not registered"})))
        self.ask(s)
        self.assertFalse(s.network_blocked())

    def test_only_aria2_is_answered(self):
        s = self.swarm(self.tracker(Udp, [SEEDER]))
        root = f"http://127.0.0.1:{s.server.server_port}"
        for path in ("/announce?info_hash=" + "a" * 20, s.path, s.path + "?info_hash=short"):
            with self.assertRaises(HTTPError) as e:
                build_opener(ProxyHandler({})).open(root + path, timeout=5)
            self.assertEqual(e.exception.code, 404)
            e.exception.close()

    def test_nobody_on_the_servers_own_network(self):
        """A page chose the tracker, the tracker chose the people."""
        t = self.tracker(Http, [("192.168.1.10", 22), ("127.0.0.1", 3001), ("10.0.0.5", 80), ("169.254.1.1", 80), ("1.2.3.4", 0), SEEDER])
        self.assertEqual(len(trackers.ask_http(t.url, self.question())[2]), 5)      # port 0 is nobody
        nexus_cli.ALLOW_PRIVATE = False
        self.assertEqual(trackers._people(packed(t.people)), {SEEDER})
        for ask, url in ((trackers.ask_http, t.url), (trackers.ask_udp, t.url.replace("http:", "udp:"))):
            with self.assertRaises(nexus_cli.PrivateAddress):
                ask(url, self.question())
        self.assertEqual(len(t.asked), 1)

    def question(self):
        return SimpleNamespace(info_hash=HASH, peer_id=PEER, port=6890, left=1, downloaded=0)

    def test_the_long_form_of_the_people(self):
        t = self.tracker(Http, body=bencode({"interval": 60, "peers": [{"ip": "1.2.3.4", "port": 6881}, {"ip": "un nom", "port": 1}]}))
        self.assertEqual(trackers.ask_http(t.url, self.question()), (60, 0, {SEEDER}))


@unittest.skipIf(trackers is None, "requests missing")
class Which(unittest.TestCase):
    def test_named_by_the_magnet_or_the_torrent_file(self):
        self.assertEqual(trackers.named_by("magnet:?xt=urn:btih:abc&tr=udp%3A%2F%2Fa.org%3A1%2Fannounce&tr=http://b.org/x&tr.3=udp://c.org:2"),
                         ["udp://a.org:1/announce", "http://b.org/x", "udp://c.org:2"])
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "a.torrent"
            f.write_bytes(bencode({"announce": "udp://a.org:1", "announce-list": [["udp://a.org:1"], ["http://b.org/x"]], "info": {"name": "é"}}))
            self.assertEqual(trackers.named_by(str(f)), ["udp://a.org:1", "udp://a.org:1", "http://b.org/x"])
            f.write_bytes(b"<html>")
            self.assertEqual(trackers.named_by(str(f)), [])

    def test_what_is_not_bencoded(self):
        for data in (b"", b"<html>", b"i12", b"5:ab", b"d1:a", b"di1ei2ee", b"l" * 50, b"x"):
            with self.assertRaises(ValueError, msg=data):
                trackers.bdecode(data)

    def test_the_trackers_of_the_day(self):
        with tempfile.TemporaryDirectory() as d, \
                mock.patch.multiple(trackers, LIST_FILE=Path(d) / "data" / "trackers.json", LIST_URLS=("http://list/1", "http://list/2")), \
                mock.patch.object(trackers.requests, "get") as get:
            def gives(status, text):
                r = mock.MagicMock(status_code=status, headers={})
                r.__enter__.return_value = r
                r.iter_content.return_value = [text.encode()]
                return r
            # Nothing can be read: the ones known; then the second address answers, kept a day
            get.side_effect = trackers.requests.ConnectionError("no")
            self.assertEqual(trackers.public_ones(), trackers.KNOWN)
            good = ["udp://a.org:1/announce", "udp://b.org:2/announce", "https://c.org/announce"]
            get.side_effect = [gives(404, "404: Not Found"), gives(200, "\n\n".join([*good, "wss://no.org", "udp://bad host:1", "javascript:x"]))]
            self.assertEqual(trackers.public_ones(), good)
            get.side_effect = AssertionError("asked again")
            self.assertEqual(trackers.public_ones(), good)
            # A day later: another list, or the last one when it cannot be read
            trackers.LIST_FILE.write_text(json.dumps({"at": time.time() - 90000, "list": good}))
            get.side_effect = trackers.requests.ConnectionError("no")
            self.assertEqual(trackers.public_ones(), good)

    def test_a_magnets_trackers_come_first_and_once(self):
        with mock.patch.object(trackers, "TESTS", False), mock.patch.object(trackers, "dht_entry", return_value="1.2.3.4:6881"), \
                mock.patch.object(trackers, "public_ones", return_value=["udp://TRACKER.opentrackr.org:1337/announce", "udp://z.org:1/announce"]):
            s = trackers.Swarm("magnet:?xt=urn:btih:abc&tr=udp://tracker.opentrackr.org:1337/announce&tr=file:///etc/passwd&tr=udp://y.org:3")
            self.addCleanup(s.close)
            self.assertEqual(list(s.trackers), ["udp://tracker.opentrackr.org:1337/announce", "udp://y.org:3", *trackers.OVER_HTTP, "udp://z.org:1/announce"])
            self.assertIn("--dht-entry-point=1.2.3.4:6881", s.aria2_options())
            self.assertIn("--bt-exclude-tracker=*", s.aria2_options())
            self.assertFalse(s.network_blocked())           # the DHT answers

    def test_the_dht_node_that_answers(self):
        gone, node = (socket.socket(socket.AF_INET, socket.SOCK_DGRAM) for _ in range(2))
        for sock in (gone, node):
            sock.bind(("127.0.0.1", 0))
            self.addCleanup(sock.close)
        nodes = [("127.0.0.1", x.getsockname()[1]) for x in (gone, node)]

        def answer():
            data, who = node.recvfrom(500)
            if b"1:q4:ping" in data:
                node.sendto(b"d1:rd2:id20:" + b"x" * 20 + b"e1:t2:nx1:y1:re", who)
        threading.Thread(target=answer, daemon=True).start()
        with mock.patch.object(trackers, "DHT_NODES", nodes):
            self.assertIsNone(trackers.dht_entry(0.2))      # this machine is no node of the Internet
            with mock.patch.object(nexus_cli, "ALLOW_PRIVATE", True):
                self.assertEqual(trackers.dht_entry(3), "127.0.0.1:%d" % nodes[1][1])


@unittest.skipIf(ox is None, "bs4 / requests missing")
class WhyNobodyComes(unittest.TestCase):
    def test_the_reasons(self):
        def why(waited, people=0, seeds=0, blocked=False, called=0):
            swarm = SimpleNamespace(people=set(range(people)), seeds=seeds, network_blocked=lambda: blocked)
            return ox.nobody_comes(swarm, waited, called)
        self.assertIsNone(why(50, blocked=True))
        self.assertEqual(why(61, blocked=True), "Le réseau du serveur bloque les torrents : aucun annuaire de sources ne répond")
        self.assertIsNone(why(299))
        nobody = "Personne ne partage ce torrent en ce moment : choisis une autre version"
        self.assertEqual(why(301), nobody)
        self.assertEqual(why(301, people=1, called=1), nobody)      # the server itself, now known to the trackers
        self.assertIsNone(why(301, people=1, seeds=1))
        self.assertIsNone(why(599, people=34, seeds=12))
        self.assertEqual(why(601, people=1, seeds=1), "1 source trouvée, mais aucune ne répond : choisis une autre version")
        self.assertEqual(why(601, people=34, seeds=12),
                         "34 sources trouvées, mais aucune ne répond : le réseau du serveur bloque peut-être les torrents")
        self.assertEqual(why(601, called=3), "3 sources trouvées, mais aucune ne répond : choisis une autre version")     # aria2's own finds


class Download(Local):
    """oxtorrent.py's download: what it tells Nexus, in a folder of its own."""

    def setUp(self):
        super().setUp()
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.work = self.dir / "work"
        self.work.mkdir()
        self.events = []
        for patch in (mock.patch.object(nexus_cli, "emit", lambda type_, **f: self.events.append((type_, f))),
                      mock.patch.dict(os.environ, {"HOME": tmp.name})):          # aria2 keeps its DHT there
            patch.start()
            self.addCleanup(patch.stop)


STAND_IN = f"""#!{sys.executable}
import json, os, sys, time
steps, code = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "steps.json")))
folder = next(a[6:] for a in sys.argv if a.startswith("--dir="))
for s in steps:
    if isinstance(s, float):
        time.sleep(s)
    elif s.startswith("+"):
        open(os.path.join(folder, s[1:]), "w").write("x")
    else:
        print(s, flush=True)
        time.sleep(0.05)
sys.exit(code)
"""


@unittest.skipIf(ox is None, "bs4 / requests missing")
class WhatTheQueueSays(Download):
    """aria2's own lines, said by a stand-in."""

    def setUp(self):
        super().setUp()
        program = self.dir / "aria2c"
        program.write_text(STAND_IN)
        program.chmod(0o755)
        throttle = nexus_cli.Throttle
        for patch in (mock.patch.dict(os.environ, {"PATH": f"{self.dir}{os.pathsep}{os.environ['PATH']}"}),
                      mock.patch.object(nexus_cli, "Throttle", lambda: throttle(0)), mock.patch.object(ox, "QUIET_S", 0.4)):
            patch.start()
            self.addCleanup(patch.stop)

    def aria2_says(self, code, *steps):
        (self.dir / "steps.json").write_text(json.dumps([steps, code]))

    def test_from_the_magnet_to_the_last_person(self):
        self.aria2_says(7, "12/30 01:02:03 [NOTICE] Downloading 1 item(s)", "[#a1b2c3 0B/0B CN:0 SD:0]", "[#a1b2c3 16KiB/32KiB(50%) CN:3 SD:0 DL:2KiB]",
                        "+0a0b.torrent", "[#d4e5f6 0B/100MiB(0%) CN:3 SD:2]", "[#d4e5f6 35MiB/100MiB(35%) CN:3 SD:2 DL:5MiB ETA:13s]", 0.5,
                        "[#d4e5f6 35MiB/100MiB(35%) CN:1 SD:0]")
        why = ox.aria2(magnet(), str(self.work), "Film")
        self.assertEqual(why, "Plus personne n'envoie la suite (35 % reçus) : relance-le plus tard, il reprendra là")
        self.assertEqual([(f["percent"], f.get("note") or f["downloaded_mb"]) for _, f in self.events], [
            (None, "Recherche de sources…"), (None, "Recherche de sources…"), (None, "3 sources trouvées, connexion…"),
            (0, 0.0), (35, 35.0), (35, "Plus personne n'envoie pour l'instant…")])

    def test_resumed_with_its_list_of_files(self):
        """The magnet is not asked for its list again: the bar shows what was received before."""
        (self.work / "0a0b.torrent").touch()
        self.aria2_says(0, "[#d4e5f6 35MiB/100MiB(35%) CN:0 SD:0]", "[#d4e5f6 36MiB/100MiB(36%) CN:1 SD:1]")
        self.assertIsNone(ox.aria2(magnet(), str(self.work), "Film"))
        self.assertEqual([(f["percent"], f.get("note") or f["downloaded_mb"]) for _, f in self.events], [
            (None, "Recherche de sources…"), (35, "Recherche de sources…"), (36, 36.0)])

    def test_why_aria2_stopped(self):
        for code, why in ((0, None), (9, "Plus de place sur le disque du serveur"), (7, "Les sources trouvées n'envoient rien : choisis une autre version"),
                          (17, "Le serveur n'a pas pu écrire les fichiers (droits du dossier ?)"), (28, "Le torrent s'est arrêté (aria2 : code 28)")):
            self.aria2_says(code)
            self.assertEqual(ox.aria2(magnet(), str(self.work), "Film"), why)

    def test_a_job(self):
        """The reason alone, without the torrent's long name; only a folder with something of the files is kept."""
        page = CO_DETAIL.replace("22.4GB", "1.2MB")
        job = SimpleNamespace(download=f"oxtorrent:film:{CO_ID}", dest=str(self.dir / "films"), folder=None)
        part = self.dir / "films" / f".part-oxtorrent-{CO_ID.split('-')[0]}"
        with mock.patch.object(ox, "get_page", return_value=(page, "http://127.0.0.1")), mock.patch.object(ox, "tmdb_match", return_value=None):
            self.aria2_says(9, "+0a0b.torrent", "+a.mkv.aria2")
            self.assertEqual(ox.json_download(job), 2)
            self.assertEqual([e for e in self.events if e[0] != "progress"], [
                ("item_start", {"name": "Avatar Fire and Ash", "index": 1, "total": 1}),
                ("error", {"message": "Plus de place sur le disque du serveur", "fatal": False}), ("done", {"ok": 0, "failed": 1, "skipped": 0})])
            self.assertFalse(part.exists())
            self.aria2_says(9, "+0a0b.torrent", "+a.mkv")
            self.assertEqual(ox.json_download(job), 2)
            self.assertEqual({f.name for f in part.iterdir()}, {"0a0b.torrent", "a.mkv"})
            self.aria2_says(0)
            self.assertEqual(ox.json_download(job), 0)
            self.assertFalse(part.exists())
            self.assertEqual([f.name for f in (self.dir / "films").rglob("*") if f.suffix in (".mkv", ".torrent")], ["a.mkv"])
            with mock.patch.object(ox, "fetch_torrent", return_value=None):
                self.assertEqual(ox.json_download(job), 2)
            self.assertEqual(self.events[-2], ("error", {"message": "Le fichier torrent de cette page est illisible", "fatal": False}))


@unittest.skipUnless(ox and shutil.which("aria2c"), "aria2 / bs4 / requests missing")
class WithAria2(Download):
    """From a magnet, by a real aria2."""
    NAME = "Film.Libre.2024.FRENCH.1080p.WEB.H264-NEXUS"

    def share(self):
        """Somebody who has the file. (its info hash, its address)"""
        folder = self.dir / "seed" / self.NAME
        folder.mkdir(parents=True)
        self.data = os.urandom(1_500_000)
        (folder / f"{self.NAME}.mkv").write_bytes(self.data)
        size = 65536
        info = {"files": [{"length": len(self.data), "path": [f"{self.NAME}.mkv"]}], "name": self.NAME, "piece length": size,
                "pieces": b"".join(hashlib.sha1(self.data[i:i + size]).digest() for i in range(0, len(self.data), size))}
        torrent = self.dir / "a.torrent"
        torrent.write_bytes(bencode({"announce": "http://127.0.0.1:9/announce", "info": info}))
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        proc = subprocess.Popen(["aria2c", "--seed-ratio=0", "--check-integrity=true", f"--listen-port={port}", "--enable-dht=false",
                                 "--bt-enable-lpd=false", f"--dir={self.dir / 'seed'}", str(torrent)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        for _ in range(50):
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", port)) == 0:
                    break
            time.sleep(0.1)
        return hashlib.sha1(bencode(info)).digest(), ("127.0.0.1", port)

    def notes(self):
        return [f.get("note") for t, f in self.events if t == "progress"]

    def test_a_magnet_whose_first_trackers_are_gone(self):
        info_hash, seeder = self.share()
        # What aria2 alone never got through: silent trackers first, then one that hides who has everything
        # from who says there is nothing left to receive (what aria2 says as long as it only has the magnet)
        source = magnet(self.tracker(Udp, silent=True), self.tracker(Udp, silent=True),
                        self.tracker(Http, [seeder], seeds=1, hides=True), info_hash=info_hash)
        t0, work = time.monotonic(), self.work
        self.assertIsNone(ox.aria2(source, str(work), "Film"))
        self.assertLess(time.monotonic() - t0, 25)
        self.assertEqual((work / self.NAME / f"{self.NAME}.mkv").read_bytes(), self.data)
        self.assertEqual(self.notes()[0], "Recherche de sources…")
        self.assertTrue(all(f["item"] == "Film" for _, f in self.events))
        # The list of files is kept for a resumed download, and stays out of the library
        self.assertEqual([p.name for p in work.glob("*.torrent")], [f"{info_hash.hex()}.torrent"])
        folder, videos = ox.place(work, "serie", "Film Libre", 2024, str(self.dir / "series"))
        self.assertEqual([p.name for p in folder.iterdir()], [self.NAME])
        self.assertEqual([v.name for v in videos], [f"{self.NAME}.mkv"])

    def test_nobody_has_it(self):
        with mock.patch.object(ox, "NOBODY_S", 1):
            why = ox.aria2(magnet(self.tracker(Udp)), str(self.work), "Film")
        self.assertEqual(why, "Personne ne partage ce torrent en ce moment : choisis une autre version")
        self.assertEqual(set(self.notes()), {"Recherche de sources…"})


if __name__ == "__main__":
    unittest.main()
