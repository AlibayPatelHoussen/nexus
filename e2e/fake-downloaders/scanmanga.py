"""Fake download script for the E2E tests: same --json protocol as downloaders/scanmanga.py, no internet."""
import json, os, sys, time
args = sys.argv[1:]
ID = 'scanmanga:manga:11446~Warning-Beware-of-the-Dog'
def out(**o): print(json.dumps(o, ensure_ascii=False), flush=True)
def arg(k): return args[args.index(k) + 1] if k in args else None

if '--search' in args:
    time.sleep(0.5)
    if 'beware' in arg('--search').lower():
        out(type='result', id=ID, source='scanmanga', kind='manga', title='Warning! Beware of the Dog', langs=['VF'],
            poster_url='http://localhost:4010/img/as/dog-scan.png', description='Manhua · En cours · Ch. 41')
    out(type='done')
elif '--details' in args:
    out(type='details', id=ID, kind='manga', title='Warning! Beware of the Dog', langs=[{'lang': 'VF', 'label': 'VF', 'chapters': [
        {'n': n, 'pages': None, 'label': f'Chapitre {n}', 'downloaded': n == 1} for n in (1, 2, 2.5, 3)]}])
    out(type='done')
elif '--download' in args:
    item = f"Chapitre {arg('--chapters')}"
    out(type='item_start', name=item, index=1, total=1)
    for page in (10, 20):
        time.sleep(0.25)
        out(type='progress', item=item, chapter=1, chapters_total=1, page=page, pages_total=20)
    path = os.path.join('/tmp/nexus-e2e-downloads', os.path.basename(arg('--dest')), f'{item}.bin')   # never in the test library
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'w').write('x')
    out(type='item_done', name=item, path=path)
    out(type='done', ok=1, failed=0, skipped=0)
