"""Fake download script for the E2E tests: same --json protocol as downloaders/, no internet."""
import json, os, re, shutil, sys, time
args = sys.argv[1:]
name = os.path.basename(sys.argv[0]).split('.')[0]
IMG = 'http://localhost:4010/img'
def out(**o): print(json.dumps(o, ensure_ascii=False), flush=True)
def arg(k): return args[args.index(k) + 1] if k in args else None
# movix's address, as in downloaders/movix.py (Réglages › Bibliothèque › movix)
DEFAULT_SITE_URL = "https://movix.example"

if '--search' in args:
    q = arg('--search')
    time.sleep({'anisama': 0.3, 'movix': 0.8, 'films': 1.5, 'oxtorrent': 1.2, 'torrent911': 1.3, 'youtube': 1.0}[name])
    if name == 'anisama' and q.lower() != 'one piece':
        slug = re.sub(r'[^a-z0-9]+', '-', q.lower()).strip('-')
        out(type='result', id=f'anisama:anime:{slug}', source='anisama', kind='anime', title=q, poster_url=f'{IMG}/as/{slug}.png', seasons=[{'id': 'saison1', 'label': 'Saison 1', 'langs': ['VOSTFR']}])
        out(type='result', id=f'anisama:manga:{slug}', source='anisama', kind='manga', title=q, poster_url=f'{IMG}/as/{slug}-scan.png', langs=['VF'])
    elif name == 'anisama':
        out(type='result', id='anisama:anime:one-piece', source='anisama', kind='anime', title='One Piece', poster_url=f'{IMG}/as/one-piece.png',
            description='Monkey D. Luffy rêve de devenir le Roi des Pirates.', seasons=[{'id': 'saison1', 'label': 'Saison 1', 'langs': ['VOSTFR', 'VF']}, {'id': 'saison2', 'label': 'Saison 2', 'langs': ['VOSTFR']}])
        out(type='result', id='anisama:manga:one-piece', source='anisama', kind='manga', title='One Piece', poster_url=f'{IMG}/as/one-piece-scan.png', langs=['VF'])
    elif name == 'movix':
        out(type='result', id='movix:tv:37854', source='movix', kind='serie', title='One Piece', year=1999, poster_url=f'{IMG}/tmdb/op-tv.png', langs=['VF', 'VOSTFR'], seasons=[{'id': 1, 'label': 'Saison 1', 'episodes_count': 8}])
        out(type='result', id='movix:movie:900667', source='movix', kind='film', title='One Piece Film - Red', year=2022, poster_url=f'{IMG}/tmdb/op-red.png', langs=['VF', 'VOSTFR'])
    elif name == 'films':
        out(type='result', id='films:aHR0cHM6Ly9leGFtcGxlLmNvbS9iL3gvMQ', source='films', kind='film', title='One Piece Stampede', year=None, poster_url='https://broken.invalid/x.jpg')
    elif name == 'oxtorrent' and q.lower() == 'one piece':
        def v(i, res, lang, fam, seeds, size):
            return {'id': f'oxtorrent:serie:{i}', 'release': f'One.Piece.S01.{lang}.{res}', 'resolution': res, 'source': 'WEB-DL', 'codec': 'x264',
                    'language': lang, 'language_family': fam, 'size': size, 'size_bytes': 1, 'seeders': seeds, 'leechers': 1}
        out(type='result', id='oxtorrent:group:serie:one-piece', source='oxtorrent', kind='serie', title='One Piece', year=1999, poster_url=f'{IMG}/tmdb/op-tv.png',
            seasons=[{'number': 1, 'packs': [{'label': 'Saison complète', 'episodes': None, 'versions': [v(5550, '1080p', 'MULTI', 'MULTI', 40, '12.4 GB')]}],
                      'episodes': [{'number': n, 'title': f'Épisode {n}', 'versions': [v(5560 + n, '1080p', 'MULTI', 'MULTI', 30, '1.2 GB'),
                                                                                       v(5570 + n, '720p', 'VOSTFR', 'VOSTFR', 12, '400 MB')]} for n in (1, 2)]}])
    elif name == 'oxtorrent' and q.lower() == 'breaking bad':
        # A library series (« Télécharger » on its page): seasons 1 and 2 on the site
        def v(i, s, n):
            return {'id': f'oxtorrent:serie:{i}', 'release': f'Breaking.Bad.S0{s}E0{n}.MULTi.1080p', 'resolution': '1080p', 'source': 'WEB-DL', 'codec': 'x264',
                    'language': 'MULTI', 'language_family': 'MULTI', 'size': '1.1 GB', 'size_bytes': 1, 'seeders': 25, 'leechers': 1}
        out(type='result', id='oxtorrent:group:serie:breaking-bad', source='oxtorrent', kind='serie', title='Breaking Bad', year=2008,
            seasons=[{'number': s, 'packs': [], 'episodes': [{'number': n, 'title': f'Épisode {n}', 'versions': [v(7000 + s * 10 + n, s, n)]} for n in ((1, 2, 3) if s == 1 else (1, 2))]}
                     for s in (1, 2)])
    elif name == 'torrent911' and q.lower() == 'one piece':
        def v(i, res, lang, fam, seeds, size):
            return {'id': f'torrent911:film:{i}-one-piece-film-red-{res}', 'release': f'One.Piece.Film.Red.2022.{lang}.{res}.WEB.x264', 'resolution': res,
                    'source': 'WEB-DL', 'codec': 'x264', 'language': lang, 'language_family': fam, 'size': size, 'size_bytes': 1, 'seeders': seeds, 'leechers': 1}
        out(type='result', id='torrent911:group:film:one-piece-film-red-2022', source='torrent911', kind='film', title='One Piece Film - Red', year=2022,
            poster_url=f'{IMG}/tmdb/op-red.png', versions=[v(91001, '1080p', 'MULTI', 'MULTI', 120, '4.1Go'), v(91002, '720p', 'TRUEFRENCH', 'VF', 60, '1.9Go')])
    elif name == 'youtube':
        for i in range(3):
            out(type='result', id=f'youtube:abcdefghij{i}', source='youtube', kind='youtube', title=f'{q} — vidéo {i + 1}', channel='Chaîne Test',
                duration=212 + i * 60, thumbnail_url=f'{IMG}/yt/wide-{i}.png', poster_url=f'{IMG}/yt/wide-{i}.png')
    out(type='done')
elif '--details' in args:
    ident = arg('--details')
    if ident.startswith('anisama:manga'):
        out(type='details', id=ident, kind='manga', title='One Piece', langs=[{'lang': 'VF', 'chapters': [{'n': n, 'pages': 18, 'downloaded': n == 1} for n in range(1, 41)]}])
    elif ident.startswith('anisama:anime'):
        out(type='details', id=ident, kind='anime', title='One Piece', seasons=[
            {'id': 'saison1', 'lang': 'VOSTFR', 'label': 'Saison 1 — VOSTFR', 'episodes': [{'n': n, 'label': f'Episode {n}', 'downloaded': False} for n in range(1, 62)]},
            {'id': 'saison1', 'lang': 'VF', 'label': 'Saison 1 — VF', 'episodes': [{'n': n, 'label': f'Episode {n}', 'downloaded': False} for n in range(1, 62)]},
            {'id': 'saison2', 'lang': 'VOSTFR', 'label': 'Saison 2 — VOSTFR', 'episodes': [{'n': n, 'label': f'Episode {n}', 'downloaded': False} for n in range(1, 78)]}])
    elif ident.startswith(('oxtorrent:', 'torrent911:')):
        out(type='details', id=ident, kind='serie', title='One Piece', release='One.Piece.S01.MULTi.1080p.WEB.x264', size='12.4 GB',
            seeds=40, leech=3, langs=['MULTI'], quality='1080p', season=1, downloadable=True, description='Saison 1 complète.')
    elif ident == 'movix:tv:37854':
        out(type='details', id=ident, kind='serie', title='One Piece', langs=['VF', 'VOSTFR'], seasons=[{'id': 1, 'label': 'Saison 1', 'episodes': [{'n': n, 'label': f'E{n:02d}', 'downloaded': []} for n in range(1, 9)]}])
    elif ident == 'movix:tv:9100':
        # « Remplacer », « Toutes les saisons »: more than 1080p in VF for the second one
        out(type='details', id=ident, kind='serie', title='Série 9100', langs=['VF', 'VOSTFR'], seasons=[
            {'id': s, 'label': f'Saison {s}', 'langs': ['VF', 'VOSTFR'], 'more': {'VF': '4K'} if s == 2 else {},
             'episodes': [{'n': n, 'label': f'E{n:02d}', 'downloaded': []} for n in range(1, s + 2)]} for s in (1, 2)])
    elif ident.startswith('movix:tv'):
        # A library series found by its TMDB id (« Télécharger » on its page): two seasons of three episodes
        out(type='details', id=ident, kind='serie', title='Breaking Bad', langs=['VF', 'VOSTFR'], seasons=[
            {'id': s, 'label': f'Saison {s}', 'langs': ['VF', 'VOSTFR'], 'episodes': [{'n': n, 'label': f'E{n:02d}', 'downloaded': []} for n in range(1, 4)]} for s in (1, 2)])
    else:
        # (900667: the one the search finds; another: a library film, « Remplacer » on its page)
        out(type='details', id=ident, kind='film', title='One Piece Film - Red' if ident.endswith(':900667') else f"Film {ident.split(':')[-1]}", langs=[{'lang': 'VF', 'downloaded': False, 'more': '4K'}, {'lang': 'VOSTFR', 'downloaded': False, 'more': None}])
    out(type='done')
elif '--download' in args:
    ident, dest = arg('--download'), arg('--dest')
    sel = arg('--chapters') or arg('--episodes') or '1'
    nums = []
    for part in sel.split(','):
        a, _, b = part.partition('-')
        nums += list(range(int(a), int(b or a) + 1))
    # « Remplacer »: the library's files that give way to a better picture (none for the second episode)
    old, made = json.loads(next((a[10:] for a in args if a.startswith('--replace=')), '{}')), 0
    for i, n in enumerate(nums, 1):
        item = f'Chapitre {n}' if ident.startswith('anisama:manga') else 'One.Piece.S01.MULTi.1080p.WEB.x264' if ident.startswith(('oxtorrent:', 'torrent911:')) else f'Episode {n}'
        out(type='item_start', name=item, index=i, total=len(nums))
        there = old.get('film' if ident.startswith('movix:movie') else str(n))
        out(type='progress', item=item, percent=None, note='Recherche de la meilleure image…')
        time.sleep(1)
        if there and n == 2:
            out(type='item_skipped', name=item, reason='best', path=there)
            continue
        made += 1
        for step in range(1, 6):
            time.sleep(0.25)
            if ident.startswith('anisama:manga'):
                out(type='progress', item=item, chapter=i, chapters_total=len(nums), page=step * 4, pages_total=20)
            else:
                out(type='progress', item=item, percent=step * 20, downloaded_mb=step * 60.0, total_mb=300.0, speed='4.2 MB/s', eta=f'{(5 - step)}s')
        path = os.path.join('/tmp/nexus-e2e-downloads', os.path.basename(dest), f'{item}.bin')   # never in the test library
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if there:
            shutil.copyfile(there, path)
            shutil.copyfile(path, there)
            path = there
        else:
            open(path, 'w').write('x')
        out(type='item_done', name=item, path=path, quality='4K' if arg('--quality') == 'max' else '1080p')
    out(type='done', ok=made, failed=0, skipped=len(nums) - made)
