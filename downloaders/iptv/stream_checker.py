"""Careful stream availability checks.

A stream works when its pictures come, asked like the player does (with its Referer / User-Agent
when the catalogue gives them), a few KB in all:
- an HLS playlist (.m3u8) must answer #EXTM3U; a master playlist is followed to a variant (one with
  a picture first, another one when it does not answer); then the key of its segments (when they are
  encrypted) and the beginning of one segment are asked for: many dead channels still have a
  playlist, and many that are kept for their country only refuse their segments. Segments under DRM
  are said as such, no player of Nexus reads them;
- any other stream must answer 200/206 with bytes that can be played: a web page or a DASH
  manifest answer, but nothing plays them here — they are reported offline with the reason,
  instead of « available » on a channel that never starts. A bare MPEG-TS stream is fine: no
  browser plays it as it is, the Nexus server converts it when it is watched;
- a « page » stream (YouTube, Twitch, Dailymotion live) is first looked up with yt-dlp, then
  the stream found is checked like the others. Without yt-dlp the answer is « unknown ».
Few checks run at a time (4 by default, three on the same host) with short timeouts: the servers of
the channels are not hammered and the Nexus server stays responsive. Local / private addresses are
refused (a catalogue entry must never make the server probe its own network), except for tests.
"""
from __future__ import annotations

import collections
import ipaddress
import os
import re
import socket
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Callable, Dict, Iterable, Iterator, List, Optional, Tuple

from . import resolver

READ_BYTES = 64 * 1024
SEGMENT_BYTES = 8 * 1024
PER_HOST = 3
_PAGES = threading.Semaphore(2)      # yt-dlp is heavy: two look-ups at a time, whatever the workers
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'


def _global(text: str) -> bool:
    """A public address of the Internet (IPv4 written inside IPv6 — ::ffff:a.b.c.d, NAT64… — read as IPv4)."""
    try:
        ip = ipaddress.ip_address(text.split('%')[0].strip('[]'))
    except ValueError:
        return False
    inner = getattr(ip, 'ipv4_mapped', None) or getattr(ip, 'sixtofour', None)
    if inner is None and ip.version == 6 and (ip.packed[:12] == bytes(12) and int(ip) > 1
                                              or ip.packed[:12] == bytes.fromhex('0064ff9b0000000000000000')):
        inner = ipaddress.ip_address(ip.packed[12:])
    return (inner or ip).is_global


def _private_host(host: str) -> bool:
    """True for this machine, its network or any address that is not public (every address of the name)."""
    if os.environ.get('IPTV_ALLOW_PRIVATE') == '1':
        return False
    host = (host or '').strip('[]').lower().rstrip('.')
    if not host or host == 'localhost' or host.endswith(('.localhost', '.local', '.internal', '.lan', '.home.arpa')):
        return True
    try:
        ipaddress.ip_address(host.split('%')[0])
        return not _global(host)
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False          # the request will fail on its own
    return not infos or any(not _global(info[4][0]) for info in infos)


def _allowed(url: str) -> bool:
    parts = urllib.parse.urlsplit(url)
    return parts.scheme in ('http', 'https') and bool(parts.hostname) and not _private_host(parts.hostname)


class _CheckedRedirects(urllib.request.HTTPRedirectHandler):
    """Each redirect is checked like the first address: http(s), a public host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _allowed(newurl):
            raise urllib.error.URLError('adresse locale refusée')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_CheckedRedirects)


def _get(url: str, ua: Optional[str], referrer: Optional[str], timeout: float, size: int = READ_BYTES):
    headers = {'User-Agent': ua or UA, 'Accept': '*/*'}
    if referrer:
        headers['Referer'] = referrer
    req = urllib.request.Request(url, headers=headers)
    end = time.monotonic() + timeout
    with _OPENER.open(req, timeout=timeout) as res:
        body = bytearray()
        while len(body) < size:
            part = res.read1(size - len(body))
            if not part:
                break
            body += part
            if time.monotonic() > end:       # a live that drips (a radio), or a server that holds us: enough
                break
        return res.status, res.geturl(), res.headers.get('Content-Type', ''), bytes(body)


def _why(err: Exception) -> Tuple[str, Optional[int]]:
    """An answer that did not come, in words: (reason, HTTP status)."""
    if isinstance(err, urllib.error.HTTPError):
        code = err.code
        if code in (401, 403, 451):
            return 'accès refusé (souvent géo-bloqué)', code
        if code in (404, 410):
            return f'n’existe plus (HTTP {code})', code
        return (f'son serveur est en panne (HTTP {code})' if code >= 500 else f'HTTP {code}'), code
    why = getattr(err, 'reason', None) or err
    if isinstance(why, str):
        return why, None
    if isinstance(why, TimeoutError) or 'timed out' in str(why):
        return 'délai dépassé', None
    if isinstance(why, socket.gaierror):
        return 'adresse introuvable', None
    if isinstance(why, ssl.SSLError):
        return 'connexion sécurisée refusée', None
    if isinstance(why, ConnectionError):
        return 'connexion refusée ou coupée', None
    return f'injoignable ({why})', None


_ERRORS = (urllib.error.URLError, TimeoutError, OSError, ValueError)          # HTTPError is a URLError


def _is_html(ctype: str, body: bytes) -> bool:
    head = body[:2048].lstrip(b'\xef\xbb\xbf \t\r\n').lower()
    return 'text/html' in ctype.lower() or head.startswith((b'<!doctype html', b'<html')) or (head.startswith(b'<') and b'<html' in head)


def _readable(ctype: str, body: bytes, path: str) -> Tuple[str, str]:
    """A stream that is not an HLS playlist: can the browser player read these bytes?"""
    ctype = ctype.lower()
    head = body[:2048].lstrip(b'\xef\xbb\xbf \t\r\n').lower()
    if 'dash+xml' in ctype or path.endswith('.mpd') or head.startswith(b'<mpd') or (head.startswith(b'<?xml') and b'<mpd' in head):
        return 'offline', 'format DASH, non pris en charge par le lecteur'
    if _is_html(ctype, body):
        return 'offline', 'page web, pas un flux vidéo'
    if head.startswith((b'<', b'{', b'[')):
        return 'offline', 'réponse inattendue, pas un flux vidéo'
    return 'online', ''


_KEYFORMAT = re.compile(r'KEYFORMAT="([^"]*)"', re.I)
_URI = re.compile(r'URI="([^"]*)"')
Answer = Tuple[str, str, Optional[int]]                                       # status, reason, HTTP status
Get = Callable[..., Tuple[int, str, str, bytes]]


def _key(lines: List[str], base: str) -> Tuple[bool, Optional[str]]:
    """What the segments need to be read: (protected by a DRM, the address of their key)."""
    keys = [line for line in lines if line.startswith('#EXT-X-KEY:') and 'METHOD=NONE' not in line]
    plain = []
    for line in keys:
        kind = _KEYFORMAT.search(line)
        uri = _URI.search(line)
        if (kind is None or kind.group(1).lower() == 'identity') and uri and not uri.group(1).startswith('skd:'):
            plain.append(uri.group(1))
    if not keys or not plain:
        return bool(keys), None
    return False, None if plain[-1].startswith('data:') else urllib.parse.urljoin(base, plain[-1])


def _segments(lines: List[str], base: str, get: Get) -> Answer:
    """A playlist of segments: does one of them come, with what it takes to read it?"""
    drm, key = _key(lines, base)
    if drm:
        return 'offline', 'chaîne protégée (DRM), illisible dans Nexus', None
    segments = [urllib.parse.urljoin(base, line) for line in lines if line and not line.startswith('#')]
    if not segments:
        return 'offline', 'variante sans segments', None
    # Where a player starts: three segments from the end (the first ones of a live may be gone, the last one not there yet)
    segment = segments[-3] if len(segments) >= 3 else segments[0]
    for url in (key, segment):
        if url and not _allowed(url):
            return 'offline', 'adresse locale refusée', None
    if key and len(get(key, 64)[3]) != 16:
        return 'offline', 'clé de lecture refusée', None
    code, _, _, body = get(segment, SEGMENT_BYTES)
    if not body or _is_html('', body):                       # (many servers name their segments anyhow)
        return 'offline', 'ses images ne viennent pas', code
    return 'online', '', code


def _playlist(body: bytes, base: str, get: Get, depth: int = 0) -> Answer:
    lines = [line.strip() for line in body.decode('utf-8', 'replace').splitlines()]
    if any(line.startswith('#EXTINF') for line in lines):
        return _segments(lines, base, get)
    # Master playlist: its variants, those with a picture first
    variants = []
    about = ''
    for line in lines:
        if line.startswith('#EXT-X-STREAM-INF'):
            about = line
        elif line and not line.startswith('#'):
            variants.append((0 if 'RESOLUTION=' in about or re.search(r'avc|hvc|hev', about) else 1, urllib.parse.urljoin(base, line)))
            about = ''
    if not variants:
        return 'offline', 'playlist sans flux', None
    first: Optional[Answer] = None
    for _, url in sorted(variants, key=lambda v: v[0])[:2]:
        # http(s) on a public host only (a playlist could name file:, ftp: or the local network)
        if not _allowed(url):
            answer: Answer = ('offline', 'adresse locale refusée', None)
        else:
            try:
                code, final, _, inner = get(url)
                if not inner.lstrip().startswith(b'#EXTM3U') or depth >= 2:
                    answer = ('offline', 'variante sans segments', code)
                else:
                    answer = _playlist(inner, final, get, depth + 1)
            except _ERRORS as err:
                answer = ('offline', *_why(err))
        if answer[0] == 'online':
            return answer
        first = first or answer
    return first


def check(url: str, user_agent: Optional[str] = None, referrer: Optional[str] = None, timeout: float = 8) -> dict:
    started = time.monotonic()

    def result(status: str, reason: str = '', code: Optional[int] = None) -> dict:
        return {'status': status, 'reason': reason, 'code': code, 'ms': int((time.monotonic() - started) * 1000)}

    def get(address: str, size: int = READ_BYTES):
        left = 3 * timeout - (time.monotonic() - started)      # the whole check, whatever the number of steps
        if left <= 0:
            raise TimeoutError('timed out')
        return _get(address, user_agent, referrer, min(timeout, left), size)

    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ('http', 'https') or not parts.hostname:
        return result('offline', 'adresse non prise en charge')
    if _private_host(parts.hostname):
        return result('offline', 'adresse locale refusée')
    try:
        code, final, ctype, body = get(url)
        if not body:
            return result('offline', 'réponse vide', code)
        if body.lstrip().startswith(b'#EXTM3U'):
            return result(*_playlist(body, final, get))
        if '.m3u8' in parts.path.lower() or 'mpegurl' in ctype.lower():
            return result('offline', 'pas une playlist HLS', code)
        return result(*_readable(ctype, body, urllib.parse.urlsplit(final).path.lower()), code)
    except _ERRORS as err:
        return result('offline', *_why(err))


def check_item(item: dict, timeout: float = 8) -> dict:
    """One catalogue stream: {url, kind?, user_agent?, referrer?}."""
    if item.get('kind') != 'page':
        return check(item['url'], item.get('user_agent'), item.get('referrer'), timeout)
    started = time.monotonic()
    with _PAGES:
        found = resolver.resolve(item['url'])
    if not found['ok']:
        # yt-dlp missing: nothing is known about the channel, it is not reported offline
        return {'status': 'unknown' if found['reason'] == 'missing' else 'offline', 'reason': found['message'],
                'code': None, 'ms': int((time.monotonic() - started) * 1000)}
    res = check(found['url'], found.get('user_agent'), found.get('referrer'), timeout)
    res['ms'] = int((time.monotonic() - started) * 1000)
    return res


def _answer(item: dict, timeout: float) -> dict:
    try:
        res = check_item(item, timeout)
    except Exception as err:      # never let one check stop the others
        res = {'status': 'offline', 'reason': str(err), 'code': None, 'ms': 0}
    return {'id': item.get('id'), 'url': item['url'], **res}


def check_many(items: Iterable[dict], workers: int = 4, timeout: float = 8) -> Iterator[dict]:
    """items: {id, url, kind?, user_agent?, referrer?}. Yields {id, url, status, …} as they finish."""
    with ThreadPoolExecutor(max_workers=max(1, min(workers, 8))) as pool:
        for fut in as_completed([pool.submit(_answer, it, timeout) for it in items]):
            yield fut.result()


def check_channels(items: Iterable[dict], workers: int = 4, timeout: float = 8, within: float = 0) -> Iterator[dict]:
    """The same items, channel by channel (their `id`): the streams of a channel one after the other, in their
    order, until one works. Yields {id, streams: [{url, status, …}]} as the channels finish. `within` seconds:
    no channel is begun after that (those left are not in the answers)."""
    end = time.monotonic() + within if within > 0 else float('inf')
    channels: Dict[str, List[dict]] = {}
    for it in items:
        channels.setdefault(str(it.get('id')), []).append(it)
    hosts = {cid: urllib.parse.urlsplit(streams[0]['url']).hostname or '' for cid, streams in channels.items()}
    gates = {host: threading.Semaphore(PER_HOST) for host in set(hosts.values())}
    # One channel of each host, then a second of each…: many in a row on the same one would wait for each other
    seen: Dict[str, int] = collections.Counter()
    turns = []
    for cid in channels:
        turns.append((seen[hosts[cid]], cid))
        seen[hosts[cid]] += 1

    def run(cid: str) -> dict:
        out = []
        with gates[hosts[cid]]:
            for it in channels[cid] if time.monotonic() < end else []:
                res = _answer(it, timeout)
                res.pop('id')
                out.append(res)
                if res['status'] == 'online':
                    break
        return {'id': cid, 'streams': out}

    with ThreadPoolExecutor(max_workers=max(1, min(workers, 8))) as pool:
        for fut in as_completed([pool.submit(run, cid) for _, cid in sorted(turns, key=lambda t: t[0])]):
            if fut.result()['streams']:
                yield fut.result()
