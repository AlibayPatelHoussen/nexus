"""Tests of the IPTV module (no internet: a local HTTP server plays iptv-org and Free-TV,
a small script plays yt-dlp).
Run: python3 -m unittest discover downloaders"""
import datetime as dt
import gzip
import http.server
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from iptv import catalogue, epg, freetv, resolver, sources, stream_checker  # noqa: E402
from iptv.playlist_parser import channel_id, group_titles, parse_m3u  # noqa: E402

M3U = '''﻿#EXTM3U
#EXTINF:-1 tvg-id="TF1.fr@SD" tvg-logo="https://img.example/tf1.png" group-title="General;News",TF1, la une (1080p)
#EXTVLCOPT:http-user-agent=Agent/1.0
#EXTVLCOPT:http-referrer=https://ref.example/
https://tv.example/tf1/index.m3u8
#EXTINF:-1 tvg-id="" group-title="Undefined",Sans id
http://tv.example/noid.m3u8
this is not an url
#EXTINF:-1 tvg-id="Broken.fr@SD",Broken without url
#EXTINF:-1 tvg-id="Adult.us@SD" group-title="XXX",Adult
https://tv.example/adult.m3u8
https://tv.example/bare.m3u8
#EXTINF:-1 tvg-id="NoLogo.fr@HD" group-title="Kids",No logo\r
https://tv.example/nologo.m3u8
'''

API = {
    'channels': [
        {'id': 'TF1.fr', 'name': 'TF1', 'country': 'FR', 'categories': ['general'], 'is_nsfw': False, 'closed': None, 'alt_names': ['La Une'], 'website': 'https://tf1.fr', 'network': 'TF1'},
        {'id': 'Kids.fr', 'name': 'Kids TV', 'country': 'FR', 'categories': ['kids'], 'is_nsfw': False, 'closed': None},
        {'id': 'Adult.us', 'name': 'Adult', 'country': 'US', 'categories': ['xxx'], 'is_nsfw': True, 'closed': None},
        {'id': 'Pirate.us', 'name': 'Pirate', 'country': 'US', 'categories': ['movies'], 'is_nsfw': False, 'closed': None},
        {'id': 'Old.de', 'name': 'Old', 'country': 'DE', 'categories': ['news'], 'is_nsfw': False, 'closed': '2020-01-01'},
        {'id': 'Plain.it', 'name': 'Plain', 'country': 'IT', 'categories': [], 'is_nsfw': False, 'closed': None},
    ],
    'feeds': [
        {'channel': 'TF1.fr', 'id': 'SD', 'is_main': True, 'languages': ['fra']},
        {'channel': 'TF1.fr', 'id': 'Alsace', 'is_main': False, 'languages': ['fra', 'gsw']},
        {'channel': 'Kids.fr', 'id': 'SD', 'is_main': True, 'languages': ['fra', 'eng']},
    ],
    'streams': [
        {'channel': 'TF1.fr', 'feed': 'Alsace', 'title': 'TF1 Alsace (720p)', 'url': 'https://tv.example/tf1-alsace.m3u8', 'quality': '720p', 'labels': []},
        {'channel': 'TF1.fr', 'feed': 'SD', 'title': 'TF1 (480p)', 'url': 'http://tv.example/tf1-sd.m3u8', 'quality': '480p', 'labels': []},
        {'channel': 'TF1.fr', 'feed': 'SD', 'title': 'TF1 (1080p) [Geo-blocked]', 'url': 'https://tv.example/tf1-hd.m3u8', 'quality': '1080p', 'labels': ['Geo-blocked']},
        {'channel': 'TF1.fr', 'feed': 'SD', 'title': 'TF1 duplicate', 'url': 'http://tv.example/tf1-sd.m3u8', 'quality': '480p', 'labels': []},
        {'channel': 'Kids.fr', 'feed': None, 'title': 'Kids', 'url': 'https://tv.example/kids.m3u8', 'quality': None, 'labels': ['Not 24/7'], 'user_agent': 'UA/2', 'referrer': 'https://k.example/'},
        {'channel': 'Adult.us', 'feed': None, 'title': 'Adult', 'url': 'https://tv.example/adult.m3u8'},
        {'channel': 'Pirate.us', 'feed': None, 'title': 'Pirate', 'url': 'https://tv.example/pirate.m3u8'},
        {'channel': 'Old.de', 'feed': None, 'title': 'Old', 'url': 'https://tv.example/old.m3u8'},
        {'channel': None, 'feed': None, 'title': 'Unknown local TV (576p)', 'url': 'https://tv.example/unknown.m3u8'},
        {'channel': 'Ghost.xx', 'feed': None, 'title': 'Ghost', 'url': 'https://tv.example/ghost.m3u8'},
        {'channel': 'Plain.it', 'feed': None, 'title': 'Plain', 'url': 'rtmp://tv.example/plain'},
        {'channel': 'Plain.it', 'feed': None, 'title': 'Plain', 'url': 'https://tv.example/plain.m3u8'},
    ],
    'logos': [
        {'channel': 'TF1.fr', 'feed': 'Alsace', 'in_use': True, 'format': 'PNG', 'width': 500, 'url': 'https://img.example/tf1-alsace.png'},
        {'channel': 'TF1.fr', 'feed': None, 'in_use': False, 'format': 'PNG', 'width': 900, 'url': 'https://img.example/tf1-old.png'},
        {'channel': 'TF1.fr', 'feed': None, 'in_use': True, 'format': 'SVG', 'width': 0, 'url': 'https://img.example/tf1.svg'},
        {'channel': 'TF1.fr', 'feed': None, 'in_use': True, 'format': 'PNG', 'width': 400, 'url': 'https://img.example/tf1.png'},
    ],
    'blocklist': [{'channel': 'Pirate.us', 'reason': 'dmca'}],
    'categories': [{'id': 'general', 'name': 'General'}, {'id': 'kids', 'name': 'Kids'}],
    'countries': [{'code': 'FR', 'name': 'France', 'flag': '🇫🇷'}, {'code': 'IT', 'name': 'Italy', 'flag': '🇮🇹'}],
    'languages': [{'code': 'fra', 'name': 'French'}, {'code': 'eng', 'name': 'English'}, {'code': 'gsw', 'name': 'Swiss German'}],
}


class Playlist(unittest.TestCase):
    def test_entries_attributes_and_vlc_options(self):
        entries = parse_m3u(M3U)
        tf1 = entries[0]
        self.assertEqual(tf1.name, 'la une (1080p)')         # name after the last comma outside quotes
        self.assertEqual(channel_id(tf1), 'TF1.fr')
        self.assertEqual(tf1.attrs['tvg-logo'], 'https://img.example/tf1.png')
        self.assertEqual(group_titles(tf1), ['General', 'News'])
        self.assertEqual((tf1.user_agent, tf1.referrer), ('Agent/1.0', 'https://ref.example/'))

    def test_malformed_lines_are_skipped(self):
        urls = [e.url for e in parse_m3u(M3U)]
        # « Broken without url » is dropped, a bare URL is kept, CRLF and BOM do not matter
        self.assertEqual(urls, ['https://tv.example/tf1/index.m3u8', 'http://tv.example/noid.m3u8',
                                'https://tv.example/adult.m3u8', 'https://tv.example/bare.m3u8', 'https://tv.example/nologo.m3u8'])
        self.assertEqual(group_titles(parse_m3u(M3U)[1]), [])          # « Undefined » is no category
        self.assertEqual(parse_m3u(''), [])
        self.assertEqual(parse_m3u('garbage\n#EXTINF:-1,x\n'), [])


class Catalogue(unittest.TestCase):
    def setUp(self):
        self.channels = {c.id: c for c in catalogue.build_from_api(API, parse_m3u(M3U))}

    def test_blocked_adult_and_closed_channels_are_left_out(self):
        for cid in ('Adult.us', 'Pirate.us', 'Old.de'):
            self.assertNotIn(cid, self.channels)
        urls = {s.url for c in self.channels.values() for s in c.streams}
        self.assertFalse({'https://tv.example/adult.m3u8', 'https://tv.example/pirate.m3u8', 'https://tv.example/old.m3u8'} & urls)

    def test_metadata_only_from_the_database(self):
        tf1 = self.channels['TF1.fr']
        self.assertEqual((tf1.country, tf1.categories, tf1.network), ('FR', ['general'], 'TF1'))
        self.assertEqual(tf1.languages, ['fra', 'gsw'])        # languages of the feeds that have streams
        self.assertEqual(self.channels['Kids.fr'].languages, ['fra', 'eng'])   # stream without feed: main feed
        plain = self.channels['Plain.it']
        self.assertEqual((plain.categories, plain.languages, plain.logo), ([], [], None))   # nothing made up

    def test_streams_deduplicated_and_ordered(self):
        tf1 = self.channels['TF1.fr']
        urls = [s.url for s in tf1.streams]
        self.assertEqual(len(urls), len(set(urls)))
        # main feed first, geo-blocked after, the Alsace feed last
        self.assertEqual(urls, ['http://tv.example/tf1-sd.m3u8', 'https://tv.example/tf1-hd.m3u8', 'https://tv.example/tf1-alsace.m3u8'])
        self.assertEqual(self.channels['Kids.fr'].streams[0].user_agent, 'UA/2')
        self.assertEqual([s.url for s in self.channels['Plain.it'].streams], ['https://tv.example/plain.m3u8'])   # rtmp left out

    def test_logo_in_use_png_first_and_channels_without_logo(self):
        self.assertEqual(self.channels['TF1.fr'].logo, 'https://img.example/tf1.png')
        self.assertIsNone(self.channels['Kids.fr'].logo)

    def test_streams_without_known_channel_keep_their_title_only(self):
        unknown = [c for c in self.channels.values() if c.id.startswith('stream-')]
        self.assertEqual(sorted(c.name for c in unknown), ['Ghost', 'Unknown local TV'])
        self.assertTrue(all(not c.country and not c.categories for c in unknown))

    def test_logo_index_has_channels_without_streams_too(self):
        api = {
            'channels': [{'id': 'CanalPlus.fr', 'name': 'Canal+', 'alt_names': ['Canal Plus'], 'country': 'FR'},
                         {'id': 'Adult.fr', 'name': 'Adult', 'country': 'FR', 'is_nsfw': True},
                         {'id': 'Closed.fr', 'name': 'Closed', 'country': 'FR', 'closed': '2020-01-01'},
                         {'id': 'NoLogo.fr', 'name': 'No logo', 'country': 'FR'}],
            'logos': [{'channel': 'CanalPlus.fr', 'url': 'https://img.example/canal.png', 'format': 'PNG'},
                      {'channel': 'Adult.fr', 'url': 'https://img.example/adult.png'},
                      {'channel': 'Closed.fr', 'url': 'https://img.example/closed.png'}],
        }
        self.assertEqual(catalogue.logo_index(api), [['Canal+', ['Canal Plus'], 'FR', 'https://img.example/canal.png']])

    def test_facets_count_real_channels(self):
        f = catalogue.facets(list(self.channels.values()), API)
        self.assertEqual(f['countries'][0], {'code': 'FR', 'name': 'France', 'flag': '🇫🇷', 'count': 2})
        self.assertEqual({c['id']: c['count'] for c in f['categories']}, {'general': 1, 'kids': 1})
        self.assertIn({'code': 'gsw', 'name': 'Swiss German', 'count': 1}, f['languages'])

    def test_playlist_fallback(self):
        chans = {c.id: c for c in catalogue.build_from_playlist(parse_m3u(M3U))}
        self.assertNotIn('Adult.us', chans)                       # group-title XXX
        self.assertEqual(chans['TF1.fr'].categories, ['general', 'news'])
        self.assertIsNone(chans['TF1.fr'].country)
        self.assertIsNone(chans['NoLogo.fr'].logo)
        self.assertEqual(chans['TF1.fr'].streams[0].quality, '1080p')


def _channel(cid, name, country, **more):
    return {'id': cid, 'name': name, 'country': country, 'categories': ['series'], 'is_nsfw': False, 'closed': None, **more}


# What iptv-org says of the channels broadcast in several countries, and its lists (streams/<country>[_<service>].m3u)
WORLD = {
    'channels': [
        _channel('OnePiece.us', 'One Piece', 'US', alt_names=['OP']),
        _channel('CineAction.de', 'Pluto TV Cine Action', 'DE'),
        _channel('Diaspora.fr', 'Diaspora', 'FR'),
        _channel('Region.uk', 'Region', 'UK'),
        _channel('Europe.ch', 'Europe', 'CH'),
        _channel('Baywatch.uk', 'Baywatch', 'UK'),
        _channel('Twin.us', 'Twin', 'US'), _channel('Twin.ca', 'Twin', 'CA'),
    ],
    'feeds': [
        {'channel': 'OnePiece.us', 'id': 'US', 'is_main': True, 'broadcast_area': ['c/US'], 'languages': ['eng']},
        {'channel': 'OnePiece.us', 'id': 'FR', 'is_main': False, 'broadcast_area': ['c/FR'], 'languages': ['fra']},
        {'channel': 'CineAction.de', 'id': 'FR', 'is_main': True, 'broadcast_area': ['c/FR'], 'languages': ['fra']},
        {'channel': 'Diaspora.fr', 'id': 'SD', 'is_main': True, 'broadcast_area': ['r/EUR', 'r/AFR'], 'languages': ['fra']},
        {'channel': 'Region.uk', 'id': 'SD', 'is_main': True, 'broadcast_area': ['s/GB-NIR'], 'languages': ['eng']},
    ],
    'streams': [
        {'channel': 'OnePiece.us', 'feed': 'US', 'title': 'One Piece', 'url': 'https://pluto.example/op-us.m3u8', 'quality': '720p'},
        {'channel': 'OnePiece.us', 'feed': 'FR', 'title': 'One Piece (720p)', 'url': 'https://pluto.example/op-fr.m3u8', 'quality': '720p'},
        {'channel': 'OnePiece.us', 'feed': 'US', 'title': 'One Piece en français', 'url': 'https://rakuten.example/op-fr.m3u8', 'quality': '1080p'},
        {'channel': 'CineAction.de', 'feed': 'FR', 'title': 'Ciné Action by Pluto TV', 'url': 'https://pluto.example/cine.m3u8'},
        {'channel': 'Diaspora.fr', 'feed': 'SD', 'title': 'Diaspora', 'url': 'https://local.example/diaspora.m3u8'},
        {'channel': 'Region.uk', 'feed': 'SD', 'title': 'Region', 'url': 'https://local.example/region.m3u8'},
        {'channel': 'Europe.ch', 'feed': None, 'title': 'Europe', 'url': 'https://local.example/europe.m3u8'},
        {'channel': None, 'feed': None, 'title': 'Hélène et les garçons', 'url': 'https://jmp2.uk/plu-5f8ed2d1e8c5b2000766a001.m3u8', 'quality': '720p'},
        {'channel': None, 'feed': None, 'title': 'Helene Et Les Garcons HD', 'url': 'http://rakuten.example/helene.m3u8', 'quality': '1080p'},
        {'channel': None, 'feed': None, 'title': 'Hélène et les garçons', 'url': 'https://rakuten.example/helene-ch.m3u8'},
        {'channel': None, 'feed': None, 'title': 'Baywatch', 'url': 'https://pluto.example/baywatch.m3u8'},
        {'channel': None, 'feed': None, 'title': 'Twin', 'url': 'https://pluto.example/twin.m3u8'},
        {'channel': None, 'feed': None, 'title': 'Nowhere', 'url': 'https://local.example/nowhere.m3u8'},
    ],
    'logos': [
        {'channel': 'OnePiece.us', 'feed': None, 'in_use': True, 'format': 'PNG', 'width': 400, 'url': 'https://img.example/op.png'},
        {'channel': 'Baywatch.uk', 'feed': None, 'in_use': True, 'format': 'PNG', 'width': 400, 'url': 'https://img.example/baywatch.png'},
        {'channel': 'Twin.us', 'feed': None, 'in_use': True, 'format': 'PNG', 'width': 400, 'url': 'https://img.example/twin-us.png'},
    ],
}
LISTS = {
    'us_pluto': ['https://pluto.example/op-us.m3u8'],
    'fr_pluto': ['https://pluto.example/op-fr.m3u8', 'https://pluto.example/cine.m3u8', 'https://jmp2.uk/plu-5f8ed2d1e8c5b2000766a001.m3u8',
                 'https://pluto.example/baywatch.m3u8', 'https://pluto.example/twin.m3u8'],
    'fr_rakuten': ['https://rakuten.example/op-fr.m3u8', 'http://rakuten.example/helene.m3u8'],
    'ch_rakuten': ['https://rakuten.example/helene-ch.m3u8'],
    'be': ['https://local.example/diaspora.m3u8', 'https://local.example/europe.m3u8', 'https://local.example/region.m3u8'],
}


def archive(lists, top='iptv-master'):
    """The project's archive as GitHub gives it: a folder, its lists, other files."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode='w:gz') as tar:
        def add(name, text):
            info = tarfile.TarInfo(f'{top}/{name}')
            info.size = len(text.encode())
            tar.addfile(info, io.BytesIO(text.encode()))
        add('README.md', '# IPTV')
        add('tests/streams/zz.m3u', '#EXTM3U\n#EXTINF:-1,Test\nhttps://tests.example/x.m3u8\n')
        for name, urls in lists.items():
            add(f'streams/{name}.m3u', '#EXTM3U\n' + ''.join(f'#EXTINF:-1 tvg-id="",{name}\n{url}\n' for url in urls))
        link = tarfile.TarInfo(f'{top}/streams/yy.m3u')
        link.type, link.linkname = tarfile.SYMTYPE, '/etc/passwd'
        tar.addfile(link)
    return out.getvalue()


class ByCountry(unittest.TestCase):
    """A channel is in the country its stream is for: the lists of the project say it, not its API."""

    def setUp(self):
        self.places = sources.read_lists(archive(LISTS))
        self.built = catalogue.build_from_api(WORLD, None, self.places)
        self.channels = {c.id: c for c in self.built}

    def one(self, name, country):
        found = [c for c in self.built if c.name == name and c.country == country]
        self.assertEqual(len(found), 1, f'{name} ({country}): {[c.id for c in found]}')
        return found[0]

    def test_lists_read_from_the_archive(self):
        self.assertEqual(self.places['https://pluto.example/op-fr.m3u8'], ('FR', 'pluto'))
        self.assertEqual(self.places['https://local.example/region.m3u8'], ('BE', ''))
        for bad in (b'', b'<html>', b'\x1f\x8bnot gzip', gzip.compress(b'not a tar'), archive({})):
            with self.assertRaises(sources.FetchError):
                sources.read_lists(bad)

    def test_a_channel_of_several_countries_is_one_channel_in_each(self):
        us, fr = self.channels['OnePiece.us'], self.channels['OnePiece.us@FR']
        self.assertEqual((us.country, [s.url for s in us.streams], us.languages), ('US', ['https://pluto.example/op-us.m3u8'], ['eng']))
        # The French feed first, then the stream the French list has under the American one (which says nothing of the language)
        self.assertEqual((fr.country, [s.url for s in fr.streams], fr.languages),
                         ('FR', ['https://pluto.example/op-fr.m3u8', 'https://rakuten.example/op-fr.m3u8'], ['fra']))
        self.assertEqual((fr.name, fr.logo, fr.categories), ('One Piece', 'https://img.example/op.png', ['series']))

    def test_a_channel_only_broadcast_elsewhere_leaves_its_own_country(self):
        self.assertNotIn('CineAction.de', self.channels)
        cine = self.channels['CineAction.de@FR']                       # the title of its list, the database's name still found
        self.assertEqual((cine.name, cine.country, cine.alt_names), ('Ciné Action by Pluto TV', 'FR', ['Pluto TV Cine Action']))

    def test_a_list_of_another_country_does_not_move_a_channel_that_reaches_its_own(self):
        # Europe as its area, a part of its country (GB = UK), or no area at all
        self.assertEqual([self.channels[i].country for i in ('Diaspora.fr', 'Region.uk', 'Europe.ch')], ['FR', 'UK', 'CH'])

    def test_streams_without_channel_go_in_the_country_of_their_list(self):
        fr = self.one('Hélène et les garçons', 'FR')                    # two services, one channel; the name with its accents
        self.assertEqual([s.url for s in fr.streams], ['https://jmp2.uk/plu-5f8ed2d1e8c5b2000766a001.m3u8', 'http://rakuten.example/helene.m3u8'])
        self.assertEqual(fr.logo, 'https://images.pluto.tv/channels/5f8ed2d1e8c5b2000766a001/colorLogoPNG.png')
        self.assertEqual(len(self.one('Hélène et les garçons', 'CH').streams), 1)
        nowhere = self.one('Nowhere', None)                             # in no list: no country
        self.assertTrue(nowhere.id.startswith('stream-'))
        # The logo of the only channel of that name, never one among several
        self.assertEqual((self.one('Baywatch', 'FR').logo, self.one('Twin', 'FR').logo), ('https://img.example/baywatch.png', None))

    def test_ids_stay_when_an_address_changes_and_are_accepted_by_the_server(self):
        moved = json.loads(json.dumps(WORLD))
        for s in moved['streams']:
            s['url'] = s['url'].replace('plu-5f8ed2d1e8c5b2000766a001', 'plu-5f8ed2d1e8c5b2000766a002')
        lists = {k: [u.replace('766a001', '766a002') for u in v] for k, v in LISTS.items()}
        again = catalogue.build_from_api(moved, None, sources.read_lists(archive(lists)))
        self.assertEqual(sorted(c.id for c in again), sorted(self.channels))
        self.assertTrue(all(freetv._ID.match(c.id) for c in self.built))
        self.assertEqual(len({c.id for c in self.built}), len(self.built))

    def test_without_the_lists_the_database_alone_says_the_country(self):
        alone = {c.id: c for c in catalogue.build_from_api(WORLD)}
        self.assertEqual(alone['OnePiece.us'].country, 'US')
        self.assertEqual(sum(1 for c in alone.values() if c.country is None), 6)
        self.assertEqual(sum(len(c.streams) for c in alone.values()), sum(len(c.streams) for c in self.built))

    def test_free_tv_joins_the_version_of_its_country(self):
        entries = parse_m3u('#EXTM3U\n#EXTINF:-1 tvg-id="OnePiece.us" tvg-country="FR" group-title="France",One Piece\nhttps://free.example/op.m3u8\n'
                            '#EXTINF:-1 tvg-id="CineAction.de" tvg-country="DE" group-title="Germany",Cine Action\nhttps://pluto.example/cine.m3u8\n')
        merged = {c.id: c for c in freetv.merge(self.built, entries, WORLD)[0]}
        self.assertIn('https://free.example/op.m3u8', [s.url for s in merged['OnePiece.us@FR'].streams])
        self.assertNotIn('https://free.example/op.m3u8', [s.url for s in merged['OnePiece.us'].streams])
        # The same address: that channel, not one more in the country the database gives
        self.assertNotIn('CineAction.de', merged)
        self.assertEqual(len(merged['CineAction.de@FR'].streams), 1)


FREETV = '''#EXTM3U
#EXTINF:-1 tvg-name="TF1" tvg-logo="https://img.example/freetv-tf1.png" tvg-id="TF1.fr" tvg-country="FR" group-title="France",TF1 ⒼⓈ
https://free.example/tf1.m3u8
#EXTINF:-1 tvg-name="TF1" tvg-id="TF1.fr" tvg-country="FR" group-title="France",TF1 Ⓨ
https://www.youtube.com/@tf1/live
#EXTINF:-1 tvg-name="Kids" tvg-country="FR" group-title="France",Kids
https://tv.example/kids.m3u8
#EXTINF:-1 tvg-name="Plain HD" tvg-logo="https://img.example/plain.png" tvg-country="IT" group-title="Italy",PLAIN HD
https://free.example/plain.m3u8
#EXTINF:-1 tvg-name="Silent" tvg-id="Silent.fr" tvg-country="FR" group-title="France",Silent
https://free.example/silent.m3u8
#EXTINF:-1 tvg-name="Pirate" tvg-id="Pirate.us" tvg-country="US" group-title="USA",Pirate
https://free.example/pirate.m3u8
#EXTINF:-1 tvg-name="Pirate" tvg-country="US" group-title="USA",Pirate HD
https://free.example/pirate2.m3u8
#EXTINF:-1 tvg-name="Dash" tvg-id="Dash.ca" tvg-country="CA" group-title="Canada",Dash
https://free.example/live/manifest.mpd?token=1
#EXTINF:-1 tvg-name="BBC One" tvg-id="BBCOne.uk" tvg-country="GB" group-title="UK",BBC One Ⓖ
https://free.example/bbc1.m3u8
#EXTINF:-1 tvg-name="Rai Storia" group-title="Italy",Rai Storia
https://free.example/storia.m3u8
#EXTINF:-1 tvg-name="World News" tvg-logo="https://img.example/wn.png" group-title="News (AR)",World News Ⓨ
https://www.youtube.com/c/worldnews/live
#EXTINF:-1 tvg-name="Radio" group-title="France",Radio
rtmp://free.example/radio
'''


class FreeTv(unittest.TestCase):
    def setUp(self):
        self.api = {**API,
                    'channels': API['channels'] + [{'id': 'Silent.fr', 'name': 'Silent TV', 'country': 'FR', 'categories': ['culture'],
                                                    'is_nsfw': False, 'closed': None, 'website': 'https://silent.example'}],
                    'feeds': API['feeds'] + [{'channel': 'Silent.fr', 'id': 'SD', 'is_main': True, 'languages': ['fra']}],
                    'countries': API['countries'] + [{'code': 'UK', 'name': 'United Kingdom', 'flag': '🇬🇧'},
                                                     {'code': 'US', 'name': 'United States', 'flag': '🇺🇸'}]}
        merged, self.stats = freetv.merge(catalogue.build_from_api(self.api, parse_m3u(M3U)), parse_m3u(FREETV), self.api)
        self.channels = {c.id: c for c in merged}

    def test_marks_and_names(self):
        self.assertEqual(freetv.split_name('TF1 ⒼⓈ'), ('TF1', ['Geo-blocked'], 'SD'))
        self.assertEqual(freetv.split_name('franceinfo: Ⓨ'), ('franceinfo:', [], None))
        self.assertEqual(freetv.norm('France 2 HD'), freetv.norm('FRANCE 2'))
        self.assertEqual(freetv.norm('Télé Québec'), 'tele quebec')
        self.assertNotEqual(freetv.norm('Canal+'), freetv.norm('Canal'))
        self.assertEqual([freetv.url_kind(u) for u in ('https://youtu.be/x', 'https://www.dailymotion.com/video/x', 'https://a.example/x.mpd?t=1',
                                                       'https://a.example/x.m3u8', 'https://notyoutube.com.example/live')],
                         ['page', 'page', 'dash', 'hls', 'hls'])

    def test_same_id_adds_the_stream_first_and_keeps_the_database_data(self):
        tf1 = self.channels['TF1.fr']
        self.assertEqual([s.url for s in tf1.streams], [
            'https://free.example/tf1.m3u8',                                    # Free-TV first
            'http://tv.example/tf1-sd.m3u8', 'https://tv.example/tf1-hd.m3u8', 'https://tv.example/tf1-alsace.m3u8',
            'https://www.youtube.com/@tf1/live',                                 # the web page last
        ])
        first, page = tf1.streams[0], tf1.streams[-1]
        self.assertEqual((first.source, first.kind, first.quality, first.labels), ('free-tv', 'hls', 'SD', ['Geo-blocked']))
        self.assertEqual((page.source, page.kind), ('free-tv', 'page'))
        self.assertEqual((tf1.curated, tf1.logo, tf1.categories), (1, 'https://img.example/tf1.png', ['general']))
        as_json = tf1.to_json()
        self.assertEqual(as_json['streams'][-1]['kind'], 'page')
        self.assertNotIn('kind', as_json['streams'][0])                          # « hls » is the default: not written
        self.assertNotIn('source', as_json['streams'][1])                        # iptv-org streams are written as before

    def test_same_address_or_same_name_in_the_country(self):
        kids = self.channels['Kids.fr']                                          # same stream address
        self.assertEqual([(s.url, s.source, s.user_agent) for s in kids.streams], [('https://tv.example/kids.m3u8', 'free-tv', 'UA/2')])
        self.assertEqual(kids.curated, 3)
        plain = self.channels['Plain.it']                                        # « PLAIN HD » in Italy = « Plain »
        self.assertEqual([s.url for s in plain.streams], ['https://free.example/plain.m3u8', 'https://tv.example/plain.m3u8'])
        self.assertEqual(plain.logo, 'https://img.example/plain.png')            # it had none

    def test_channel_known_without_stream_and_new_channels(self):
        silent = self.channels['Silent.fr']                                      # in the database, no stream there
        self.assertEqual((silent.name, silent.country, silent.categories, silent.languages, silent.website),
                         ('Silent TV', 'FR', ['culture'], ['fra'], 'https://silent.example'))
        bbc = self.channels['BBCOne.uk']                                         # unknown: only what Free-TV says
        self.assertEqual((bbc.name, bbc.country, bbc.categories, bbc.languages, bbc.streams[0].labels), ('BBC One', 'UK', [], [], ['Geo-blocked']))
        storia = next(c for c in self.channels.values() if c.name == 'Rai Storia')
        self.assertTrue(storia.id.startswith('freetv-'))
        self.assertEqual(storia.country, 'IT')                                   # the group title is a country name
        news = next(c for c in self.channels.values() if c.name == 'World News')
        self.assertEqual((news.country, news.categories, news.languages, news.logo), (None, ['news'], ['ara'], 'https://img.example/wn.png'))
        self.assertEqual(news.streams[0].kind, 'page')

    def test_blocked_dash_and_other_protocols_are_left_out(self):
        urls = {s.url for c in self.channels.values() for s in c.streams}
        self.assertFalse({u for u in urls if 'pirate' in u or u.endswith('.mpd?token=1') or u.startswith('rtmp')})
        self.assertNotIn('Pirate.us', self.channels)
        self.assertNotIn('Dash.ca', self.channels)
        self.assertEqual(self.stats, {'entries': 8, 'matched': 3, 'added': 4, 'blocked': 2, 'dash': 1, 'pages': 2})

    def test_a_free_tv_entry_of_another_language_does_not_come_first(self):
        # France 24: one channel, French its main feed; Free-TV lists the Spanish feed's address
        api = {
            'channels': [{'id': 'France24.fr', 'name': 'France 24', 'country': 'FR', 'categories': ['news']}],
            'feeds': [{'channel': 'France24.fr', 'id': 'French', 'is_main': True, 'languages': ['fra']},
                      {'channel': 'France24.fr', 'id': 'Spanish', 'is_main': False, 'languages': ['spa']}],
            'streams': [{'channel': 'France24.fr', 'feed': 'Spanish', 'title': 'France 24 Español', 'quality': '1080p', 'url': 'https://f24.example/es.m3u8'},
                        {'channel': 'France24.fr', 'feed': 'French', 'title': 'France 24', 'quality': '720p', 'url': 'https://f24.example/fr.m3u8'}],
            'countries': [{'code': 'FR', 'name': 'France'}], 'logos': [], 'blocklist': [],
        }
        built = catalogue.build_from_api(api)
        entries = parse_m3u('#EXTM3U\n#EXTINF:-1 tvg-name="France 24" tvg-country="ES" group-title="Spain",France 24 Español\nhttps://f24.example/es.m3u8\n'
                            '#EXTINF:-1 tvg-name="France 24" tvg-id="France24.fr" tvg-country="FR" group-title="France",France 24\nhttps://f24.example/fr-free.m3u8\n')
        channels, _ = freetv.merge(built, entries, api)
        f24 = next(c for c in channels if c.id == 'France24.fr')
        self.assertEqual([st.url.rsplit('/', 1)[-1] for st in f24.streams], ['fr-free.m3u8', 'fr.m3u8', 'es.m3u8'])

    def test_merge_is_stable_and_works_alone(self):
        again, _ = freetv.merge(catalogue.build_from_api(self.api, parse_m3u(M3U)), parse_m3u(FREETV), self.api)
        self.assertEqual([c.to_json() for c in again], [c.to_json() for c in sorted(self.channels.values(), key=lambda c: c.name.casefold())])
        alone, stats = freetv.merge([], parse_m3u(FREETV), {})                   # iptv-org down: nothing is filtered or enriched
        self.assertEqual(stats['added'], len(alone))
        self.assertEqual({c.id: c.country for c in alone if c.id in ('TF1.fr', 'BBCOne.uk')}, {'TF1.fr': 'FR', 'BBCOne.uk': 'UK'})


class _Handler(http.server.BaseHTTPRequestHandler):
    routes = {}
    hits = []

    def do_HEAD(self):
        self.do_GET(body=False)

    def do_GET(self, body=True):
        _Handler.hits.append((self.path, self.headers.get('User-Agent'), self.headers.get('Referer'), self.headers.get('If-None-Match')))
        route = _Handler.routes.get(self.path.split('?')[0])
        if route is None:
            self.send_response(404); self.end_headers(); return
        status, payload, headers = route
        if self.headers.get('If-None-Match') and self.headers.get('If-None-Match') == headers.get('ETag'):
            self.send_response(304); self.end_headers(); return
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(payload)

    def log_message(self, *a):
        pass


FAKE_YTDLP = '''import json, sys
url = sys.argv[-1]
assert sys.argv[-2] == '--' and '-J' in sys.argv, sys.argv
if 'offline' in url:
    sys.stderr.write('WARNING: something\\nERROR: [youtube] x: The channel is not currently live\\n'); sys.exit(1)
if 'robot' in url:
    sys.stderr.write('ERROR: [youtube] x: Sign in to confirm you\\u2019re not a bot\\n'); sys.exit(1)
if 'garbage' in url:
    print('not json'); sys.exit(0)
formats = [{'protocol': 'https', 'url': 'BASE/video.mp4', 'height': 1080}]
if 'novideo' not in url:
    formats += [
        {'protocol': 'm3u8_native', 'url': 'BASE/live/low/index.m3u8', 'height': 360},
        {'protocol': 'm3u8_native', 'url': 'BASE/live/hd/index.m3u8', 'manifest_url': 'BASE/live/master.m3u8?expire=1900000000&x=1',
         'height': 1080, 'http_headers': {'User-Agent': 'YT/1', 'Referer': 'https://www.youtube.com/'}},
    ]
print(json.dumps({'title': 'France 24 en direct', 'formats': formats}))
'''


class _Drip(http.server.BaseHTTPRequestHandler):
    """A live that sends a few bytes at a time and never ends."""

    def do_GET(self):
        self.send_response(200); self.send_header('Content-Type', 'audio/mpeg'); self.end_headers()
        try:
            for _ in range(200):
                self.wfile.write(b'\xff\xfb\x90\x00'); self.wfile.flush()
                time.sleep(0.05)
        except OSError:
            pass

    def log_message(self, *a):
        pass


class StreamAddresses(unittest.TestCase):
    """A catalogue entry, a playlist or a redirect never makes the checker probe the server's network."""

    def test_private_hosts(self):
        saved = os.environ.pop('IPTV_ALLOW_PRIVATE', None)
        try:
            for host in ('127.0.0.1', '::ffff:127.0.0.1', '100.64.1.1', '169.254.169.254', 'localhost', 'box.local', '64:ff9b::7f00:1'):
                self.assertTrue(stream_checker._private_host(host), host)
            self.assertFalse(stream_checker._private_host('8.8.8.8'))
            self.assertFalse(stream_checker._allowed('file:///etc/passwd'))
            self.assertFalse(stream_checker._allowed('ftp://8.8.8.8/x'))
            self.assertTrue(stream_checker._allowed('https://8.8.8.8/x.m3u8'))
            with self.assertRaises(Exception):
                stream_checker._CheckedRedirects().redirect_request(None, None, 302, '', {}, 'http://127.0.0.1/')
        finally:
            if saved is not None:
                os.environ['IPTV_ALLOW_PRIVATE'] = saved


class LocalServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), _Handler)
        cls.base = f'http://127.0.0.1:{cls.server.server_address[1]}'
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = {'IPTV_DATA_DIR': self.tmp.name, 'IPTV_ALLOW_PRIVATE': '1', 'IPTV_FREETV_URL': 'off', 'IPTV_LISTS_URL': 'off', 'IPTV_YTDLP': ''}
        self.old = {k: os.environ.get(k) for k in self.env}
        os.environ.update(self.env)
        _Handler.routes, _Handler.hits = {}, []

    def tearDown(self):
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def fake_ytdlp(self) -> None:
        """A stand-in for yt-dlp: answers like `yt-dlp -J <page>` for a few made-up pages."""
        script = Path(self.tmp.name) / 'fake_ytdlp.py'
        script.write_text(FAKE_YTDLP.replace('BASE', self.base))
        os.environ['IPTV_YTDLP'] = f'{sys.executable} {script}'


class Sources(LocalServer):
    def test_cache_conditional_request_and_mirror_fallback(self):
        _Handler.routes['/a.json'] = (200, b'[1]', {'ETag': '"v1"'})
        self.assertEqual(sources.fetch(f'{self.base}/a.json'), b'[1]')
        self.assertEqual(sources.fetch(f'{self.base}/a.json'), b'[1]')       # 304 -> cached copy
        self.assertEqual(_Handler.hits[-1][3], '"v1"')
        # First mirror down, second one answers
        body, url, stale = sources.fetch_first([f'{self.base}/missing.json', f'{self.base}/a.json'])
        self.assertEqual((body, url.endswith('/a.json'), stale), (b'[1]', True, False))

    def test_network_errors_use_the_cache_or_fail_cleanly(self):
        _Handler.routes['/b.json'] = (200, b'[2]', {})
        sources.fetch(f'{self.base}/b.json')
        _Handler.routes['/b.json'] = (500, b'boom', {})
        body, _, stale = sources.fetch_first([f'{self.base}/b.json'])
        self.assertEqual((body, stale), (b'[2]', True))
        with self.assertRaises(sources.FetchError):
            sources.fetch_first(['http://127.0.0.1:9/none.json'], timeout=2)   # refused, nothing cached

    def test_gzip_answers(self):
        _Handler.routes['/g.json'] = (200, gzip.compress(b'[3]'), {'Content-Encoding': 'gzip'})
        self.assertEqual(sources.fetch(f'{self.base}/g.json'), b'[3]')

    def test_an_answer_that_is_not_the_archive_never_replaces_the_copy(self):
        url, good = f'{self.base}/iptv.tar.gz', archive(LISTS)
        _Handler.routes['/iptv.tar.gz'] = (200, good, {'Content-Type': 'application/x-gzip'})
        sources.fetch_first([url], check=sources.read_lists)
        _Handler.routes['/iptv.tar.gz'] = (200, b'<html>Une page</html>', {})
        self.assertEqual(sources.fetch_first([url], check=sources.read_lists), (good, url, True))

    def test_gzip_bomb_refused(self):
        _Handler.routes['/bomb.json'] = (200, gzip.compress(b'0' * (sources.MAX_BYTES + 10)), {'Content-Encoding': 'gzip'})
        with self.assertRaises(sources.FetchError):
            sources.fetch(f'{self.base}/bomb.json')


class Changed(LocalServer):
    def test_asks_without_downloading(self):
        url = f'{self.base}/streams.json'
        _Handler.routes['/streams.json'] = (200, b'[1]', {'ETag': '"v1"'})
        self.assertTrue(sources.changed([url]))                      # never downloaded
        sources.fetch(url)
        _Handler.hits = []
        self.assertFalse(sources.changed([url]))                     # 304: the same
        self.assertEqual(_Handler.hits[0][3], '"v1"')
        _Handler.routes['/streams.json'] = (200, b'[1, 2]', {'ETag': '"v2"'})
        self.assertTrue(sources.changed([url]))                      # a new version
        del _Handler.routes['/streams.json']
        self.assertIsNone(sources.changed([url]))                    # no answer: unknown

    def test_command_after_a_refresh(self):
        for name, data in API.items():
            _Handler.routes[f'/api/{name}.json'] = (200, json.dumps(data).encode(), {'ETag': f'"{name}-1"'})
        _Handler.routes['/index.m3u'] = (200, M3U.encode(), {'ETag': '"m3u-1"'})
        env = {**os.environ, 'IPTV_API_BASE': f'{self.base}/api', 'IPTV_PLAYLIST_URL': f'{self.base}/index.m3u'}
        cli = [sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json']
        subprocess.run([*cli, 'refresh'], capture_output=True, text=True, env=env, timeout=60, check=True)
        ask = lambda: json.loads(subprocess.run([*cli, 'changed'], capture_output=True, text=True, env=env, timeout=60).stdout.splitlines()[0])
        self.assertEqual((ask()['changed'], ask()['sources']), (False, []))
        _Handler.routes['/api/streams.json'] = (200, b'[]', {'ETag': '"streams-2"'})
        self.assertEqual((ask()['changed'], ask()['sources']), (True, ['iptv-org']))


TS = (b'\x47' + b'\x00' * 187) * 4


class Checker(LocalServer):
    def test_hls_master_variant_and_errors(self):
        _Handler.routes.update({
            '/live/master.m3u8': (200, b'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n', {'Content-Type': 'application/vnd.apple.mpegurl'}),
            '/live/low/index.m3u8': (200, b'#EXTM3U\n#EXTINF:6,\nseg1.ts\n', {}),
            '/live/low/seg1.ts': (200, TS, {'Content-Type': 'video/mp2t'}),
            '/dead/master.m3u8': (200, b'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmissing.m3u8\n', {}),
            '/geo.m3u8': (403, b'no', {}),
            '/html.m3u8': (200, b'<html>blocked</html>', {}),
            '/video.mp4': (200, b'\x00\x00\x00\x18ftypmp42', {'Content-Type': 'video/mp4'}),
            '/radio': (200, b'\xff\xfb\x90\x00' * 64, {'Content-Type': 'audio/mpeg'}),
            '/empty.ts': (200, b'', {}),
        })
        ok = stream_checker.check(f'{self.base}/live/master.m3u8', 'UA/9', 'https://r.example/')
        self.assertEqual(ok['status'], 'online')
        self.assertEqual(_Handler.hits[0][1:3], ('UA/9', 'https://r.example/'))      # headers of the catalogue sent
        self.assertEqual(stream_checker.check(f'{self.base}/dead/master.m3u8')['status'], 'offline')
        geo = stream_checker.check(f'{self.base}/geo.m3u8')
        self.assertEqual((geo['status'], geo['code']), ('offline', 403))
        self.assertIn('géo', geo['reason'])
        self.assertEqual(stream_checker.check(f'{self.base}/html.m3u8')['reason'], 'pas une playlist HLS')
        self.assertEqual(stream_checker.check(f'{self.base}/video.mp4')['status'], 'online')
        self.assertEqual(stream_checker.check(f'{self.base}/radio')['status'], 'online')
        self.assertEqual(stream_checker.check(f'{self.base}/empty.ts')['status'], 'offline')
        self.assertEqual(stream_checker.check('ftp://x.example/a')['status'], 'offline')
        self.assertEqual(stream_checker.check('http://127.0.0.1:9/x.m3u8', timeout=2)['status'], 'offline')

    def test_answers_a_browser_cannot_play_are_offline_with_their_reason(self):
        _Handler.routes.update({
            '/direct.ts': (200, TS, {'Content-Type': 'video/mp2t'}),
            '/direct': (200, TS, {'Content-Type': 'application/octet-stream'}),       # MPEG-TS without saying so
            '/direct-page': (200, b'\n<!DOCTYPE html><html><body>Le direct</body></html>', {'Content-Type': 'text/html; charset=utf-8'}),
            '/live.mpd': (200, b'<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>', {'Content-Type': 'application/dash+xml'}),
            '/error': (200, b'{"error": "geo"}', {'Content-Type': 'application/json'}),
        })
        reasons = {path: stream_checker.check(f'{self.base}{path}') for path in ('/direct-page', '/live.mpd', '/error')}
        self.assertEqual({r['status'] for r in reasons.values()}, {'offline'})
        # A bare MPEG-TS stream is a live stream all the same: the server converts it when it is watched
        self.assertEqual({stream_checker.check(f'{self.base}{path}')['status'] for path in ('/direct.ts', '/direct')}, {'online'})
        self.assertIn('page web', reasons['/direct-page']['reason'])
        self.assertIn('DASH', reasons['/live.mpd']['reason'])
        self.assertIn('inattendue', reasons['/error']['reason'])

    def test_a_playlist_that_answers_is_not_enough_its_pictures_must_come(self):
        def live(*lines):
            return (200, '\n'.join(['#EXTM3U', *lines]).encode(), {'Content-Type': 'application/vnd.apple.mpegurl'})
        five = [line for n in range(1, 6) for line in ('#EXTINF:6,', f'{n}.ts')]
        _Handler.routes.update({
            '/ok/index.m3u8': live(*five), '/ok/3.ts': (200, TS, {'Content-Type': 'text/html'}),          # (named anyhow)
            '/geo/index.m3u8': live(*five), '/geo/3.ts': (403, b'no', {}),
            '/gone/index.m3u8': live(*five),
            '/portal/index.m3u8': live('#EXTINF:6,', 'a.ts'), '/portal/a.ts': (200, b'<!doctype html><html></html>', {}),
            '/down/index.m3u8': live('#EXTINF:6,', 'a.ts'), '/down/a.ts': (503, b'', {}),
            # Encrypted: its key is asked for like a player does; a DRM has no key anyone could ask for
            '/aes/index.m3u8': live('#EXT-X-KEY:METHOD=AES-128,URI="key.bin"', '#EXTINF:6,', 'a.ts'), '/aes/a.ts': (200, TS, {}), '/aes/key.bin': (200, b'k' * 16, {}),
            '/nokey/index.m3u8': live('#EXT-X-KEY:METHOD=AES-128,URI="key.bin"', '#EXTINF:6,', 'a.ts'), '/nokey/a.ts': (200, TS, {}), '/nokey/key.bin': (200, b'login first', {}),
            '/clear/index.m3u8': live('#EXT-X-KEY:METHOD=NONE', '#EXTINF:6,', 'a.ts'), '/clear/a.ts': (200, TS, {}),
            '/drm/index.m3u8': live('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"', '#EXTINF:6,', 'a.ts'), '/drm/a.ts': (200, TS, {}),
        })
        got = {name: stream_checker.check(f'{self.base}/{name}/index.m3u8') for name in ('ok', 'geo', 'gone', 'portal', 'down', 'aes', 'nokey', 'clear', 'drm')}
        self.assertEqual({n for n, r in got.items() if r['status'] == 'online'}, {'ok', 'aes', 'clear'})
        for name, why in {'geo': 'géo', 'gone': 'n’existe plus', 'portal': 'images', 'down': 'en panne', 'nokey': 'clé', 'drm': 'DRM'}.items():
            self.assertIn(why, got[name]['reason'], name)
        self.assertEqual([h[0] for h in _Handler.hits if h[0].startswith('/ok/')], ['/ok/index.m3u8', '/ok/3.ts'])     # where a player starts

    def test_the_variant_with_a_picture_first_then_another_one(self):
        _Handler.routes.update({
            '/m.m3u8': (200, b'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS="mp4a.40.2"\nsound.m3u8\n'
                             b'#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nsd.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\nhd.m3u8\n', {}),
            '/hd.m3u8': (200, b'#EXTM3U\n#EXTINF:6,\nhd.ts\n', {}), '/hd.ts': (200, TS, {}),
        })
        self.assertEqual(stream_checker.check(f'{self.base}/m.m3u8')['status'], 'online')
        self.assertEqual([h[0] for h in _Handler.hits], ['/m.m3u8', '/sd.m3u8', '/hd.m3u8', '/hd.ts'])
        # Both dead: what the first one said
        _Handler.routes['/sd.m3u8'] = (403, b'', {})
        del _Handler.routes['/hd.m3u8']
        self.assertIn('géo', stream_checker.check(f'{self.base}/m.m3u8')['reason'])

    def test_playlists_that_go_round_in_circles_end(self):
        _Handler.routes['/loop.m3u8'] = (200, b'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nloop.m3u8\n', {})
        self.assertEqual(stream_checker.check(f'{self.base}/loop.m3u8')['status'], 'offline')
        self.assertLess(len(_Handler.hits), 6)

    def test_page_streams_are_looked_up_then_checked(self):
        _Handler.routes.update({
            '/live/master.m3u8': (200, b'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n', {}),
            '/live/low/index.m3u8': (200, b'#EXTM3U\n#EXTINF:6,\nseg1.ts\n', {}),
            '/live/low/seg1.ts': (200, TS, {'Content-Type': 'video/mp2t'}),
        })
        page = {'id': 'p', 'url': 'https://www.youtube.com/c/FRANCE24/live', 'kind': 'page'}
        os.environ['IPTV_YTDLP'] = str(Path(self.tmp.name) / 'no-such-yt-dlp')
        missing = stream_checker.check_item(page)                 # yt-dlp not installed: nothing known, not « offline »
        self.assertEqual((missing['status'], 'yt-dlp' in missing['reason']), ('unknown', True))
        self.fake_ytdlp()
        self.assertEqual(stream_checker.check_item(page)['status'], 'online')
        self.assertEqual(_Handler.hits[0][:2], ('/live/master.m3u8?expire=1900000000&x=1', 'YT/1'))   # the stream found, with its headers
        off = stream_checker.check_item({**page, 'url': 'https://www.youtube.com/c/offline/live'})
        self.assertEqual((off['status'], off['reason']), ('offline', 'pas de direct en cours'))
        res = {r['id']: r['status'] for r in stream_checker.check_many([page, {'id': 'h', 'url': f'{self.base}/live/master.m3u8'}])}
        self.assertEqual(res, {'p': 'online', 'h': 'online'})

    def test_local_addresses_refused_outside_tests(self):
        os.environ.pop('IPTV_ALLOW_PRIVATE')
        res = stream_checker.check(f'{self.base}/video.ts')
        self.assertEqual((res['status'], res['reason']), ('offline', 'adresse locale refusée'))

    def test_many_at_once_keeps_ids(self):
        _Handler.routes['/video.ts'] = (200, b'x', {})
        res = list(stream_checker.check_many([{'id': 'a', 'url': f'{self.base}/video.ts'}, {'id': 'b', 'url': f'{self.base}/nope'}]))
        self.assertEqual(sorted((r['id'], r['status']) for r in res), [('a', 'online'), ('b', 'offline')])

    def test_channel_by_channel_until_a_stream_works(self):
        _Handler.routes['/video.ts'] = (200, TS, {})
        ok, dead = f'{self.base}/video.ts', f'{self.base}/nope'
        items = [{'id': 'first', 'url': ok}, {'id': 'first', 'url': f'{ok}?b'}, {'id': 'second', 'url': dead}, {'id': 'second', 'url': ok},
                 {'id': 'none', 'url': dead}, {'id': 'none', 'url': f'{dead}2'}]
        res = {r['id']: [st['status'] for st in r['streams']] for r in stream_checker.check_channels(items, workers=3)}
        self.assertEqual(res, {'first': ['online'], 'second': ['offline', 'online'], 'none': ['offline', 'offline']})
        self.assertNotIn('/video.ts?b', [h[0] for h in _Handler.hits])         # not needed: not asked

    def test_few_at_once_on_the_same_server(self):
        busy, most, lock = [0], [0], threading.Lock()

        def slow(item, timeout):
            with lock:
                busy[0] += 1
                most[0] = max(most[0], busy[0])
            time.sleep(0.03)
            with lock:
                busy[0] -= 1
            return {'id': item['id'], 'url': item['url'], 'status': 'online', 'reason': '', 'code': 200, 'ms': 30}
        with mock.patch.object(stream_checker, '_answer', slow):
            res = list(stream_checker.check_channels([{'id': str(n), 'url': f'http://one.example/{n}'} for n in range(12)], workers=8))
        self.assertEqual((len(res), most[0]), (12, stream_checker.PER_HOST))

    def test_no_channel_begun_after_the_time_given(self):
        _Handler.routes['/video.ts'] = (200, TS, {})
        items = [{'id': str(n), 'url': f'{self.base}/video.ts'} for n in range(5)]
        self.assertEqual(list(stream_checker.check_channels(items, within=1e-9)), [])
        self.assertEqual(len(list(stream_checker.check_channels(items, within=30))), 5)

    def test_a_server_that_drips_does_not_hold_the_check(self):
        drip = http.server.ThreadingHTTPServer(('127.0.0.1', 0), _Drip)
        threading.Thread(target=drip.serve_forever, daemon=True).start()
        try:
            started = time.monotonic()
            res = stream_checker.check(f'http://127.0.0.1:{drip.server_address[1]}/radio', timeout=0.5)
            self.assertEqual(res['status'], 'online')                          # slow, but it does come
            self.assertLess(time.monotonic() - started, 3)
        finally:
            drip.shutdown()


class Resolver(LocalServer):
    def test_only_known_video_sites(self):
        self.assertTrue(resolver.is_page('https://www.youtube.com/c/FRANCE24/live'))
        self.assertTrue(resolver.is_page('https://www.twitch.tv/somebody'))
        self.assertTrue(resolver.is_page('http://dai.ly/x3b68jn'))
        for url in ('https://lcp.fr/le-live-lcp-tnt-5433', 'https://youtube.com.evil.example/live', 'ftp://youtube.com/x', '', 'youtube.com'):
            self.assertFalse(resolver.is_page(url), url)
        self.fake_ytdlp()
        self.assertEqual(resolver.resolve('https://lcp.fr/le-live-lcp-tnt-5433'), {'ok': False, 'reason': 'failed', 'message': 'page non prise en charge'})

    def test_finds_the_hls_stream_with_its_headers_and_expiry(self):
        self.fake_ytdlp()
        found = resolver.resolve('https://www.youtube.com/c/FRANCE24/live')
        self.assertEqual(found, {'ok': True, 'url': f'{self.base}/live/master.m3u8?expire=1900000000&x=1', 'user_agent': 'YT/1',
                                 'referrer': 'https://www.youtube.com/', 'expires': 1900000000, 'title': 'France 24 en direct'})

    def test_failures_say_why(self):
        self.fake_ytdlp()
        for page, message in (('offline', 'pas de direct en cours'), ('robot', 'le site demande une connexion depuis ce serveur'),
                              ('novideo', 'pas de direct en cours'), ('garbage', 'réponse de yt-dlp illisible')):
            res = resolver.resolve(f'https://www.youtube.com/c/{page}/live')
            self.assertEqual((res['ok'], res['reason'], res['message']), (False, 'failed', message))
        os.environ['IPTV_YTDLP'] = str(Path(self.tmp.name) / 'no-such-yt-dlp')
        self.assertEqual(resolver.resolve('https://youtu.be/abc')['reason'], 'missing')


class Guide(unittest.TestCase):
    XML = b'''<?xml version="1.0"?><tv>
      <channel id="TF1.fr@SD"><display-name>TF1</display-name></channel>
      <programme start="20251109200000 +0100" stop="20251109210000 +0100" channel="TF1.fr@SD"><title>Journal</title><desc>Infos</desc></programme>
      <programme start="20251109210000 +0100" stop="20251109230000 +0100" channel="TF1.fr@SD"><title>Film</title></programme>
      <programme start="20251101000000 +0000" stop="20251101010000 +0000" channel="TF1.fr@SD"><title>Old</title></programme>
      <programme start="20251109200000 +0000" stop="20251109210000 +0000" channel="Other.fr"><title>Skip</title></programme>
      <programme start="bad" stop="20251109210000 +0000" channel="TF1.fr"><title>Bad time</title></programme>
    </tv>'''

    def test_times_with_offsets(self):
        self.assertEqual(epg.parse_time('20251109200000 +0100').astimezone(dt.timezone.utc).hour, 19)
        self.assertEqual(epg.parse_time('20251109200000').tzinfo, dt.timezone.utc)
        self.assertIsNone(epg.parse_time('nope'))

    def test_only_wanted_channels_in_the_window(self):
        start = dt.datetime(2025, 11, 9, 12, tzinfo=dt.timezone.utc)
        for raw in (self.XML, gzip.compress(self.XML)):
            progs = epg.parse_xmltv(epg.open_maybe_gzip(raw), {'TF1.fr'}, start, start + dt.timedelta(days=1))
            self.assertEqual([p['title'] for p in progs['TF1.fr']], ['Journal', 'Film'])
            self.assertEqual(progs['TF1.fr'][0]['description'], 'Infos')
            self.assertNotIn('Other.fr', progs)

    def test_versions_of_a_channel_for_other_countries(self):
        xml = ('<tv>' + ''.join(f'<programme start="20251109200000 +0000" stop="20251109210000 +0000" channel="{c}"><title>{c}</title></programme>'
                                for c in ('OnePiece.us@US', 'OnePiece.us@FR', 'Cine.de@SD', 'Gags.ca@SD')) + '</tv>').encode()
        start = dt.datetime(2025, 11, 9, 12, tzinfo=dt.timezone.utc)
        progs = epg.parse_xmltv(io.BytesIO(xml), {'OnePiece.us', 'OnePiece.us@FR', 'Cine.de@FR', 'Gags.ca@FR', 'Gags.ca@BE'}, start, start + dt.timedelta(days=1))
        self.assertEqual({k: [p['title'] for p in v] for k, v in progs.items()}, {
            'OnePiece.us': ['OnePiece.us@US'], 'OnePiece.us@FR': ['OnePiece.us@FR'],
            'Cine.de@FR': ['Cine.de@SD'],            # the only version there is; of two, no one knows which
        })


class CommandLine(LocalServer):
    @staticmethod
    def lines(out):
        return [json.loads(line) for line in out.read_text().split('\n') if line]

    def test_refresh_builds_the_catalogue_from_the_api(self):
        for name, data in API.items():
            _Handler.routes[f'/api/{name}.json'] = (200, json.dumps(data).encode(), {})
        _Handler.routes['/index.m3u'] = (200, M3U.encode(), {})
        env = {**os.environ, 'IPTV_API_BASE': f'{self.base}/api', 'IPTV_PLAYLIST_URL': f'{self.base}/index.m3u'}
        out = Path(self.tmp.name) / 'cat.json'
        res = subprocess.run([sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'refresh', '--out', str(out)],
                             capture_output=True, text=True, env=env, timeout=60)
        last = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual(last['type'], 'done', res.stderr)
        self.assertEqual(last['source'], 'api')
        head, *channels = self.lines(out)
        self.assertIn('TF1.fr', {c['id'] for c in channels})
        self.assertEqual(len(channels), last['stats']['channels'])
        self.assertEqual(head['countries'][0]['code'], 'FR')
        self.assertNotIn('channels', head)

    def test_refresh_puts_the_channels_in_the_country_of_their_list(self):
        for name, data in WORLD.items():
            _Handler.routes[f'/api/{name}.json'] = (200, json.dumps(data).encode(), {})
        for name in ('categories', 'countries', 'languages', 'blocklist'):
            _Handler.routes[f'/api/{name}.json'] = (200, b'[]', {})
        _Handler.routes['/iptv.tar.gz'] = (200, archive(LISTS), {})
        env = {**os.environ, 'IPTV_API_BASE': f'{self.base}/api', 'IPTV_PLAYLIST_URL': f'{self.base}/none.m3u', 'IPTV_LISTS_URL': f'{self.base}/iptv.tar.gz'}
        out = Path(self.tmp.name) / 'cat.json'

        def refresh():
            res = subprocess.run([sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'refresh', '--out', str(out)],
                                 capture_output=True, text=True, env=env, timeout=60)
            return json.loads(res.stdout.strip().splitlines()[-1])['notes'], {c['id'] for c in self.lines(out)[1:]}

        notes, ids = refresh()
        self.assertFalse([n for n in notes if 'listes' in n])
        self.assertIn('OnePiece.us@FR', ids)
        del _Handler.routes['/iptv.tar.gz']                            # GitHub down: the copy is used, and it is said
        notes, again = refresh()
        self.assertEqual((again, [n for n in notes if 'listes' in n]), (ids, ['listes par pays : copie locale (source injoignable)']))
        env['IPTV_DATA_DIR'] = tempfile.mkdtemp()                      # never had: the catalogue all the same
        notes, ids = refresh()
        self.assertTrue(any(n.startswith('listes par pays : indisponibles') for n in notes))
        self.assertIn('OnePiece.us', ids)

    def test_refresh_falls_back_to_the_playlist_then_fails_cleanly(self):
        _Handler.routes['/index.m3u'] = (200, M3U.encode(), {})
        env = {**os.environ, 'IPTV_API_BASE': f'{self.base}/nothing', 'IPTV_PLAYLIST_URL': f'{self.base}/index.m3u'}
        res = subprocess.run([sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'refresh'], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(json.loads(res.stdout.strip().splitlines()[-1])['source'], 'playlist')
        env['IPTV_PLAYLIST_URL'] = f'{self.base}/none.m3u'
        os.environ['IPTV_DATA_DIR'] = env['IPTV_DATA_DIR'] = tempfile.mkdtemp()   # nothing cached
        res = subprocess.run([sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'refresh'], capture_output=True, text=True, env=env, timeout=60)
        last = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual((last['type'], res.returncode), ('error', 1))

    def test_refresh_merges_free_tv_and_works_with_free_tv_alone(self):
        for name, data in API.items():
            _Handler.routes[f'/api/{name}.json'] = (200, json.dumps(data).encode(), {})
        _Handler.routes['/index.m3u'] = (200, M3U.encode(), {})
        _Handler.routes['/freetv.m3u8'] = (200, FREETV.encode(), {})
        env = {**os.environ, 'IPTV_API_BASE': f'{self.base}/api', 'IPTV_PLAYLIST_URL': f'{self.base}/index.m3u',
               'IPTV_FREETV_URL': f'{self.base}/freetv.m3u8'}
        out = Path(self.tmp.name) / 'cat.json'
        cmd = [sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'refresh', '--out', str(out)]
        res = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=60)
        last = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual((last['type'], last['source'], last['sources']), ('done', 'api', ['iptv-org', 'free-tv']), res.stderr)
        self.assertEqual((last['stats']['freetv_matched'], last['stats']['freetv_blocked'], last['stats']['freetv_dash'], last['stats']['freetv_pages']), (3, 1, 1, 2))
        tf1 = next(c for c in self.lines(out)[1:] if c['id'] == 'TF1.fr')
        self.assertEqual((tf1['curated'], tf1['streams'][0]['url'], tf1['streams'][0]['source']), (1, 'https://free.example/tf1.m3u8', 'free-tv'))
        # iptv-org down, nothing cached: the catalogue is Free-TV alone, and says so
        env.update({'IPTV_API_BASE': f'{self.base}/nothing', 'IPTV_PLAYLIST_URL': f'{self.base}/none.m3u', 'IPTV_DATA_DIR': tempfile.mkdtemp()})
        res = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=60)
        last = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual((last['type'], last['source'], last['sources']), ('done', 'free-tv', ['free-tv']), res.stderr)
        self.assertTrue(any('Free-TV seul' in n for n in last['notes']))
        # Free-TV down: the iptv-org catalogue is kept, with a note
        env.update({'IPTV_API_BASE': f'{self.base}/api', 'IPTV_PLAYLIST_URL': f'{self.base}/index.m3u', 'IPTV_FREETV_URL': f'{self.base}/gone.m3u8'})
        res = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=60)
        last = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual((last['type'], last['sources']), ('done', ['iptv-org']), res.stderr)
        self.assertTrue(any(n.startswith('Free-TV : liste indisponible') for n in last['notes']))

    def test_resolve_command(self):
        self.fake_ytdlp()
        cmd = [sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'resolve', '--url']
        res = subprocess.run([*cmd, 'https://www.youtube.com/c/FRANCE24/live'], capture_output=True, text=True, env=os.environ.copy(), timeout=60)
        lines = [json.loads(line) for line in res.stdout.splitlines()]
        self.assertEqual((lines[0]['type'], lines[0]['url'], lines[0]['expires'], lines[-1]['type']),
                         ('resolved', f'{self.base}/live/master.m3u8?expire=1900000000&x=1', 1900000000, 'done'))
        res = subprocess.run([*cmd, 'https://www.youtube.com/c/offline/live'], capture_output=True, text=True, env=os.environ.copy(), timeout=60)
        last = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual((res.returncode, last['type'], last['reason'], last['message']), (1, 'error', 'failed', 'pas de direct en cours'))

    def test_check_command(self):
        _Handler.routes['/video.ts'] = (200, b'x', {})
        items = json.dumps([{'id': 'a', 'url': f'{self.base}/video.ts'}, {'bad': 1}])
        res = subprocess.run([sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'check'], input=items,
                             capture_output=True, text=True, env=os.environ.copy(), timeout=60)
        lines = [json.loads(line) for line in res.stdout.splitlines()]
        self.assertEqual(lines[0]['status'], 'online')
        self.assertEqual(lines[-1], {'type': 'done', 'checked': 1})
        # Channel by channel: the second stream only when the first one does not work
        items = json.dumps([{'id': 'a', 'url': f'{self.base}/video.ts'}, {'id': 'a', 'url': f'{self.base}/nope'},
                            {'id': 'b', 'url': f'{self.base}/nope'}, {'id': 'b', 'url': f'{self.base}/video.ts'}])
        res = subprocess.run([sys.executable, str(HERE.parent / 'iptv_cli.py'), '--json', 'check', '--by-channel', '--within', '60', '--workers', '1'],
                             input=items, capture_output=True, text=True, env=os.environ.copy(), timeout=60)
        lines = [json.loads(line) for line in res.stdout.splitlines()]
        self.assertEqual([(r['type'], r['id'], [st['status'] for st in r['streams']]) for r in lines[:-1]],
                         [('channel', 'a', ['online']), ('channel', 'b', ['offline', 'online'])])
        self.assertEqual(lines[-1], {'type': 'done', 'checked': 2})


if __name__ == '__main__':
    unittest.main()
