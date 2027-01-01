"""Builds the Nexus IPTV catalogue from the iptv-org data.

Rules (what is shown is what the data says, nothing is made up):
- one channel per iptv-org channel id, with every stream it has (duplicates by URL removed),
  the main feed's stream first, then by quality;
- categories and languages only come from the database (channels.json, feeds.json);
- the country is the one the stream is for. The database only says where a channel comes from
  (« Ciné Action by Pluto TV »: Germany, home of Pluto TV Europe) and nothing of a stream without
  channel (« Allociné »); the names of the project's own lists say the rest (streams/fr_pluto.m3u:
  Pluto TV France). So a channel broadcast in other countries than its own is one channel in each:
  `OnePiece.us` with its American streams, `OnePiece.us@FR` with the French one, under the title
  its list gives it. Streams without channel go in the country of their list, those of the same
  name there together (« Les Anges » of Pluto TV and of Rakuten TV: one channel, two streams);
- left out: channels of the blocklist (withdrawn on the rights holder's request — DMCA — or
  adult content), channels marked is_nsfw or in the « xxx » category, closed channels, and
  DASH streams (.mpd: the player reads HLS, they would be listed and never start);
- logo: the channel's logo in use (feed-specific last), PNG/JPEG/WebP first;
- when the API cannot be had at all but the M3U playlist can, the catalogue is built from the
  playlist alone (names, logos, categories of group-title; no country, no language).
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
from typing import Dict, Iterable, List, Optional, Tuple

from .models import Channel, PlaylistEntry, Stream
from .playlist_parser import channel_id, group_titles

# The free services with one version per country (Pluto TV France, Pluto TV Canada…): what such a list
# holds is broadcast in its country, even when the database only knows the channel's American feed
EDITIONS = {'pluto', 'samsung', 'rakuten'}
# {address of a stream: (country, service)}, from the project's lists (sources.read_lists)
Places = Dict[str, Tuple[str, str]]

_QUALITY = re.compile(r'(\d{3,4})p')
_TITLE_SUFFIX = re.compile(r'\s*[\[(](\d{3,4}p|geo-blocked|not 24/7)[\])]\s*', re.I)
_LOGO_RANK = {'PNG': 0, 'JPEG': 0, 'WEBP': 0, 'AVIF': 1, 'SVG': 1, 'GIF': 2, 'APNG': 2}


def _quality(q: Optional[str]) -> int:
    m = _QUALITY.search(q or '')
    return int(m.group(1)) if m else 0


def _clean_title(title: str) -> str:
    return _TITLE_SUFFIX.sub(' ', title or '').strip()


def _unlisted_id(key: str) -> str:
    """Of a stream without channel: made from its address, or from its name and country when they are known
    (its favourites stay when its address changes)."""
    return 'stream-' + hashlib.sha1(key.encode()).hexdigest()[:12]


_NOISE = {'hd', 'fhd', 'uhd', 'sd', '4k'}


def norm(name: str) -> str:
    """'France 2 HD' and 'FRANCE 2' compare equal; 'Canal+' and 'Canal' do not."""
    text = unicodedata.normalize('NFKD', (name or '').replace('+', ' plus ').replace('&', ' and '))
    text = ''.join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    return ' '.join(t for t in re.findall(r'\w+', text) if t not in _NOISE)


def _reaches(area: List[str], country: Optional[str], sure: bool = False) -> bool:
    """Whether a feed is broadcast in a country: its area names it (c/FR, s/FR-IDF, ct/FRPAR), or a region
    (r/EUR) or nothing at all — unless `sure` is asked."""
    if not country:
        return False
    codes = {country, 'GB'} if country == 'UK' else {country}         # the areas of the United Kingdom say GB
    if any(not a.startswith('r/') and a.split('/', 1)[-1][:2] in codes for a in area):
        return True
    return not sure and (not area or any(a.startswith('r/') for a in area))


def _country_of(origin: Optional[str], feed: Optional[dict], listed: Optional[Tuple[str, str]]) -> Optional[str]:
    """The country a stream is for: its list's for the services with one version per country; else the
    channel's own, unless this feed is not broadcast there; else its list's."""
    country, service = listed or (None, '')
    if country and service in EDITIONS:
        return country
    if origin and _reaches((feed or {}).get('broadcast_area') or [], origin):
        return origin
    return country or origin


_PLUTO = re.compile(r'^https://jmp2\.uk/plu-([0-9a-f]{20,32})\.m3u8$')


def _service_logo(url: str) -> Optional[str]:
    """Pluto TV keeps the logo of each of its channels at one address (the database gives it for hundreds of them)."""
    m = _PLUTO.match(url)
    return f'https://images.pluto.tv/channels/{m.group(1)}/colorLogoPNG.png' if m else None


def _is_web_url(url: str) -> bool:
    return url.startswith('http://') or url.startswith('https://')


def _is_dash(url: str) -> bool:
    """A DASH manifest (.mpd): the player reads HLS, such a stream would never start."""
    return url.split('?', 1)[0].split('#', 1)[0].lower().endswith('.mpd')


def excluded_ids(channels: List[dict], blocklist: List[dict]) -> set:
    out = {b.get('channel') for b in blocklist if b.get('channel')}
    for c in channels:
        if c.get('is_nsfw') or 'xxx' in (c.get('categories') or []) or c.get('closed'):
            out.add(c['id'])
    return out


def pick_logo(entries: Iterable[dict], main_feed: Optional[str]) -> Optional[str]:
    best, best_key = None, None
    for lg in entries:
        url = lg.get('url')
        if not url or not _is_web_url(url):
            continue
        feed = lg.get('feed')
        key = (
            0 if lg.get('in_use', True) else 1,
            0 if feed is None else (1 if feed == main_feed else 2),
            _LOGO_RANK.get(str(lg.get('format') or '').upper(), 1),
            -min(int(lg.get('width') or 0), 1000),
        )
        if best_key is None or key < best_key:
            best, best_key = url, key
    return best


def logo_index(api: Dict[str, list]) -> list:
    """[name, other names, country, logo] of every channel the database has a logo for, with or
    without a free stream (Canal+, beIN…): the channels added in Nexus (« Mes chaînes ») find
    their logo there. Adult and closed channels are left out."""
    logos: Dict[str, List[dict]] = {}
    for lg in api.get('logos') or []:
        if lg.get('channel'):
            logos.setdefault(lg['channel'], []).append(lg)
    main_feed = {f['channel']: f.get('id') for f in api.get('feeds') or [] if f.get('channel') and f.get('is_main')}
    out = []
    for c in api.get('channels') or []:
        cid = c.get('id')
        if not cid or c.get('is_nsfw') or 'xxx' in (c.get('categories') or []) or c.get('closed'):
            continue
        logo = pick_logo(logos.get(cid, []), main_feed.get(cid))
        if logo:
            out.append([c.get('name') or cid, list(c.get('alt_names') or [])[:5], c.get('country') or None, logo])
    return out


def build_from_api(api: Dict[str, list], playlist: Optional[List[PlaylistEntry]] = None,
                   places: Optional[Places] = None) -> List[Channel]:
    """`places`: what the project's lists say of each stream; without it, a channel keeps the database's
    country and a stream without channel has none."""
    places = places or {}
    channels = {c['id']: c for c in api.get('channels') or [] if c.get('id')}
    skip = excluded_ids(list(channels.values()), api.get('blocklist') or [])

    feeds_by_channel: Dict[str, Dict[str, dict]] = {}
    for f in api.get('feeds') or []:
        if f.get('channel'):
            feeds_by_channel.setdefault(f['channel'], {})[f.get('id')] = f
    main_feed = {cid: next((fid for fid, f in feeds.items() if f.get('is_main')), None) for cid, feeds in feeds_by_channel.items()}
    logos_by_channel: Dict[str, List[dict]] = {}
    for lg in api.get('logos') or []:
        if lg.get('channel'):
            logos_by_channel.setdefault(lg['channel'], []).append(lg)
    # The playlist's logos (tvg-logo) for channels the API has none for
    playlist_logo = {}
    for e in playlist or []:
        cid, logo = channel_id(e), e.attrs.get('tvg-logo')
        if cid and logo and _is_web_url(logo):
            playlist_logo.setdefault(cid, logo)

    def feed_of(cid: str, stream: Stream) -> dict:
        feeds = feeds_by_channel.get(cid, {})
        return feeds.get(stream.feed or main_feed.get(cid)) or feeds.get(main_feed.get(cid)) or {}

    out: Dict[str, Channel] = {}
    of: Dict[str, Optional[str]] = {}          # catalogue id -> the database's channel (None: a stream without channel)
    seen_urls = set()
    for s in api.get('streams') or []:
        url = (s.get('url') or '').strip()
        if not url or not _is_web_url(url) or url in seen_urls or _is_dash(url):
            continue
        cid = s.get('channel')
        if cid and (cid in skip or cid not in channels):
            if cid in skip:
                continue
            cid = None            # unknown id: keep the stream, without metadata
        seen_urls.add(url)
        stream = Stream(url=url, title=_clean_title(s.get('title') or ''), feed=s.get('feed'),
                        quality=s.get('quality'), referrer=s.get('referrer') or None,
                        user_agent=s.get('user_agent') or None, labels=list(s.get('labels') or []))
        if not cid:
            name = stream.title or url
            country = places.get(url, (None, ''))[0]
            key = norm(stream.title)
            ident = _unlisted_id(f'{key}|{country}' if key and country else url)
            ch = out.get(ident)
            if ch is None:
                ch = out[ident] = Channel(id=ident, name=name, country=country)
                of[ident] = None
            ch.streams.append(stream)
            continue
        meta = channels[cid]
        origin = meta.get('country') or None
        country = _country_of(origin, feed_of(cid, stream), places.get(url))
        ident = cid if country == origin else f'{cid}@{country}'
        ch = out.get(ident)
        if ch is None:
            alt_names = list(meta.get('alt_names') or [])
            name = meta.get('name') or cid
            if ident != cid and stream.title and stream.title != name:
                # Another country's version: under the name its list gives it, the channel's own still found by a search
                name, alt_names = stream.title, [name, *alt_names]
            ch = out[ident] = Channel(
                id=ident, name=name, country=country,
                categories=[c for c in meta.get('categories') or [] if c != 'xxx'],
                website=meta.get('website') or None, network=meta.get('network') or None, alt_names=alt_names,
            )
            of[ident] = cid
        ch.streams.append(stream)

    # A stream without channel takes the logo of the only channel of that name (a series' own channel, in any country)
    named: Dict[str, set] = {}
    for c in channels.values():
        named.setdefault(norm(c.get('name') or ''), set()).add(c['id'])

    for ident, ch in out.items():
        cid = of[ident]
        if cid is None:
            same = named.get(norm(ch.name), set()) if norm(ch.name) else set()
            # One name written in several ways: the one with its accents
            ch.name = max((st.title or ch.name for st in ch.streams), key=lambda t: sum(c > '\x7f' for c in t))
            ch.streams.sort(key=_best_first)
            ch.logo = (pick_logo(logos_by_channel.get(next(iter(same)), []), None) if len(same) == 1 else None) \
                or next((lg for lg in map(_service_logo, (st.url for st in ch.streams)) if lg), None)
            continue
        main = main_feed.get(cid)
        elsewhere = ident != cid          # the version of another country than the channel's own
        langs: List[str] = []
        for st in ch.streams:
            feed = feed_of(cid, st)
            # A list may have it under the channel's American feed: that one's language says nothing of this version
            if elsewhere and not _reaches(feed.get('broadcast_area') or [], ch.country, sure=True):
                continue
            for lang in feed.get('languages') or []:
                if lang not in langs:
                    langs.append(lang)
        ch.languages = langs
        # Best stream first: main feed (the country's own feed for another country's version), no « Geo-blocked »,
        # https, then the highest quality
        ch.streams.sort(key=lambda st: (
            (0 if _reaches(feed_of(cid, st).get('broadcast_area') or [], ch.country, sure=True) else 1) if elsewhere
            else (0 if (st.feed or main) == main else 1),
            *_best_first(st),
        ))
        ch.logo = pick_logo(logos_by_channel.get(cid, []), ch.streams[0].feed if elsewhere else main) or playlist_logo.get(cid)
    return sorted(out.values(), key=lambda c: c.name.casefold())


def _best_first(st: Stream) -> tuple:
    return (1 if 'Geo-blocked' in st.labels else 0, 0 if st.url.startswith('https://') else 1, -_quality(st.quality))


def build_from_playlist(entries: List[PlaylistEntry]) -> List[Channel]:
    """Fallback without the API: only what the playlist itself says."""
    out: Dict[str, Channel] = {}
    seen = set()
    for e in entries:
        if not _is_web_url(e.url) or e.url in seen or _is_dash(e.url):
            continue
        seen.add(e.url)
        groups = group_titles(e)
        if any(g.lower() in ('xxx', 'adult') for g in groups):
            continue
        cid = channel_id(e) or _unlisted_id(e.url)
        stream = Stream(url=e.url, title=_clean_title(e.name), referrer=e.referrer, user_agent=e.user_agent,
                        quality=(_QUALITY.search(e.name).group(0) if _QUALITY.search(e.name) else None))
        ch = out.get(cid)
        if ch is None:
            logo = e.attrs.get('tvg-logo')
            ch = out[cid] = Channel(id=cid, name=_clean_title(e.name) or e.url,
                                    categories=[g.lower() for g in groups],
                                    logo=logo if logo and _is_web_url(logo) else None)
        ch.streams.append(stream)
    return sorted(out.values(), key=lambda c: c.name.casefold())


def facets(channels: List[Channel], api: Dict[str, list]) -> dict:
    """Countries, categories and languages that have at least one channel, with their counts
    and names from the API."""
    def count(values):
        counts: Dict[str, int] = {}
        for v in values:
            counts[v] = counts.get(v, 0) + 1
        return counts
    c_country = count(c.country for c in channels if c.country)
    c_cat = count(cat for c in channels for cat in c.categories)
    c_lang = count(lang for c in channels for lang in c.languages)
    countries = {x['code']: x for x in api.get('countries') or [] if x.get('code')}
    cats = {x['id']: x for x in api.get('categories') or [] if x.get('id')}
    langs = {x['code']: x for x in api.get('languages') or [] if x.get('code')}
    return {
        'countries': sorted(({'code': k, 'name': countries.get(k, {}).get('name', k), 'flag': countries.get(k, {}).get('flag'),
                              'count': n} for k, n in c_country.items()), key=lambda x: -x['count']),
        'categories': sorted(({'id': k, 'name': cats.get(k, {}).get('name', k.capitalize()), 'count': n}
                              for k, n in c_cat.items()), key=lambda x: -x['count']),
        'languages': sorted(({'code': k, 'name': langs.get(k, {}).get('name', k), 'count': n}
                             for k, n in c_lang.items()), key=lambda x: -x['count']),
    }
