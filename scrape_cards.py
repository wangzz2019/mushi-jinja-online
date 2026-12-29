"""Refresh card metadata without replacing the project's local artwork."""
import argparse
import csv
import html
import json
import re
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import Request, urlopen

BASE = 'https://bsymntn.com'
OUT = Path('mushi_cards')
HEAD = {'User-Agent': 'Mozilla/5.0 (compatible; MushiJinjaResearch/1.0)'}


def fetch(url, retries=3):
    for i in range(retries):
        try:
            with urlopen(Request(url, headers=HEAD), timeout=30) as r:
                return r.read()
        except Exception:
            if i == retries - 1:
                raise
            time.sleep(0.5 * (i + 1))


def page_data(url):
    page = fetch(url).decode('utf-8')
    match = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', page, re.S)
    if not match:
        raise RuntimeError('NEXT_DATA not found: ' + url)
    data = json.loads(match.group(1))['props']['pageProps']
    # Card detail pages omit statusCode. Search pages may return errors inside HTTP 200.
    if data.get('statusCode', 200) != 200:
        raise RuntimeError(f"Status {data['statusCode']} for {url}")
    return data


def collect_pack(path):
    query = dict(parse_qsl(urlsplit(path).query, keep_blank_values=True))
    pack = query['pack_id']
    cards = {}
    total = None
    page = 1
    while True:
        query.update(page_no=page, page_size=100)
        url = BASE + '/search?' + urlencode(query)
        data = page_data(url)
        config, batch = data['pageConfig'], data['cards']
        if total is None:
            total = config['totalCount']
        # pageCount counts rows on this page, not the number of pages.
        if (data['query']['pack_id'] != pack or config['pageNo'] != page
                or config['totalCount'] != total or config['pageCount'] != len(batch)
                or not batch or len(batch) != min(config['pageSize'], total - len(cards))):
            raise RuntimeError(f'Incomplete or inconsistent pack {pack} on page {page}')
        for card in batch:
            cid = card['card_id']
            if not cid or cid in cards:
                raise RuntimeError(f'Missing or duplicate card ID {cid!r} in pack {pack} on page {page}')
            cards[cid] = card
        if len(cards) == total:
            return cards
        page += 1


def collect_index():
    index = fetch(BASE + '/cardlist').decode('utf-8')
    links = re.findall(r'href="(/search\?[^"]*pack_id=[^"]+)"', index)
    packs = list(dict.fromkeys(map(html.unescape, links)))
    if not packs:
        raise RuntimeError('No packs found in card index')
    cards = {}
    for n, path in enumerate(packs, 1):
        pack = collect_pack(path)
        cards.update(pack)  # Reprints can appear in several packs.
        print(f'  [{n:02d}/{len(packs)}] {len(pack)} cards')
    print(f'{len(packs)} packs, {len(cards)} unique cards')
    return packs, cards


def detail(cid):
    card = page_data(BASE + '/card/' + cid)['card']
    if (card['card_id'] != cid or not card['name'] or not card['card_no']
            or card['cost'] is None or not (card.get('mushi') or card.get('spell'))):
        raise RuntimeError('Invalid card detail for ' + cid)
    return card


def catalog_row(card, previous):
    cid = card['card_id']
    insect = card.get('mushi') or {}
    s1 = insect.get('skill1') or {}
    s2 = insect.get('skill2') or {}
    spell = card.get('spell') or {}
    row = dict(
        card_id=cid, card_no=card['card_no'], card_no_all=card['card_no_all'],
        name=card['name'], name_ruby=card.get('name_ruby'),
        card_type='虫' if insect else '術', color=card.get('type') or insect.get('color'),
        cost=card['cost'], hp=insect.get('hp'),
        skill1_name=s1.get('name'), skill1_damage=s1.get('damage'), skill1_text=s1.get('text'),
        skill2_name=s2.get('name'), skill2_damage=s2.get('damage'), skill2_text=s2.get('text'),
        spell_name=spell.get('name') or (previous or {}).get('spell_name'), spell_text=spell.get('text'),
        description=insect.get('description') or spell.get('description'),
        illustrator=(card.get('illustrator') or {}).get('name', ''),
        records_json=json.dumps(card.get('records', []), ensure_ascii=False),
        image_url=f'{BASE}/img/card/{cid}.png', image_path=f'mushi_cards/images/{cid}.png',
        source_url=BASE + '/card/' + cid,
    )
    # Keep the project's alternate card faces and their matching display text.
    if previous and previous['image_url'] == previous['image_path']:
        for key in ('image_url', 'image_path', 'spell_name', 'spell_text', 'illustrator'):
            row[key] = previous[key]
    return row


SCHEMA = '''CREATE TABLE cards (
 card_id TEXT PRIMARY KEY, card_no TEXT, card_no_all INTEGER, name TEXT, name_ruby TEXT,
 card_type TEXT, color TEXT, cost INTEGER, hp INTEGER,
 skill1_name TEXT, skill1_damage INTEGER, skill1_text TEXT,
 skill2_name TEXT, skill2_damage INTEGER, skill2_text TEXT,
 spell_name TEXT, spell_text TEXT, description TEXT, illustrator TEXT,
 records_json TEXT, image_url TEXT, image_path TEXT, source_url TEXT
)'''


def write_catalog(rows, out):
    # Finish all three exports before replacing any of the existing files.
    out.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=out) as directory:
        tmp = Path(directory)
        with closing(sqlite3.connect(tmp / 'cards.sqlite3')) as conn:
            conn.execute(SCHEMA)
            cols = [x[1] for x in conn.execute('PRAGMA table_info(cards)')]
            params = ','.join(':' + col for col in cols)
            conn.executemany(f'INSERT INTO cards VALUES ({params})', rows)
            conn.commit()
        with (tmp / 'cards.json').open('w', encoding='utf-8', newline='') as f:
            json.dump(rows, f, ensure_ascii=False, indent=2)
        with (tmp / 'cards.csv').open('w', encoding='utf-8-sig', newline='') as f:
            writer = csv.DictWriter(f, fieldnames=cols)
            writer.writeheader()
            writer.writerows(rows)
        for name in ('cards.sqlite3', 'cards.csv', 'cards.json'):
            (tmp / name).replace(out / name)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--index-only', action='store_true',
                        help='Check all pack pages without fetching details or writing any files.')
    args = parser.parse_args(argv)
    packs, cards = collect_index()
    catalog = OUT / 'cards.json'
    previous = {}
    if catalog.exists():
        previous = {c['card_id']: c for c in json.loads(catalog.read_text(encoding='utf-8'))}
        missing = previous.keys() - cards.keys()
        if missing:
            raise RuntimeError(f'Index omitted {len(missing)} existing cards: {sorted(missing)}')
    if args.index_only:
        if previous:
            additions = [cid for cid in cards if cid not in previous]
            print(f'{len(additions)} missing from the local catalog')
            for cid in additions:
                print(cards[cid].get('card_no', ''), cards[cid].get('name', ''), cid)
        return

    # Keep existing row order. Any failed detail request aborts before the first write.
    ids = list(previous) + [cid for cid in cards if cid not in previous]
    with ThreadPoolExecutor(max_workers=8) as pool:
        rows = [catalog_row(card, previous.get(card['card_id'])) for card in pool.map(detail, ids)]
    write_catalog(rows, OUT)
    meta = dict(source=BASE + '/cardlist', packs=len(packs), cards=len(rows), detail_errors=[],
                generated_at=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
    (OUT / 'scrape_meta.json').write_text(json.dumps(meta, indent=2), encoding='utf-8')
    print('done', meta)


if __name__ == '__main__':
    main()
