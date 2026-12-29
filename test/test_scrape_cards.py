"""Offline tests for the pack index, metadata refresh and local art preservation."""
import csv
import json
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import scrape_cards as scraper


def page(pack, number, total, ids):
    return dict(statusCode=200, query=dict(pack_id=pack),
                pageConfig=dict(pageNo=number, pageSize=100, totalCount=total, pageCount=len(ids)),
                cards=[dict(card_id=str(i)) for i in ids])


def html(data):
    payload = json.dumps({'props': {'pageProps': data}})
    return f'<script id="__NEXT_DATA__" type="application/json">{payload}</script>'.encode()


def sample_card():
    return dict(card_id='a', card_no='A 1/1', card_no_all=1, name='テスト', cost=0,
                type='術', spell={'text': 'source'}, illustrator={'name': 'source'})


class ScraperTests(unittest.TestCase):
    def test_project_exports_agree_and_cover_the_numbered_catalog(self):
        out = Path(__file__).resolve().parents[1] / 'mushi_cards'
        rows = json.loads((out / 'cards.json').read_text(encoding='utf-8'))
        meta = json.loads((out / 'scrape_meta.json').read_text(encoding='utf-8'))
        self.assertEqual(len(rows), meta['cards'])
        self.assertEqual(len({r['card_id'] for r in rows}), len(rows))
        self.assertEqual(sorted(r['card_no_all'] for r in rows), list(range(1, len(rows)+1)))
        with closing(sqlite3.connect((out / 'cards.sqlite3').as_uri() + '?mode=ro', uri=True)) as db:
            db.row_factory = sqlite3.Row
            self.assertEqual([dict(r) for r in db.execute('SELECT * FROM cards ORDER BY rowid')], rows)
        with (out / 'cards.csv').open(encoding='utf-8-sig', newline='') as f:
            self.assertEqual(list(csv.DictReader(f)), [
                {k: '' if v is None else str(v) for k, v in row.items()} for row in rows
            ])
        for row in rows:
            if row['image_url'] == row['image_path']:
                file = out.parent / row['image_path']
                with file.open('rb') as image:
                    self.assertEqual(image.read(8), b'\x89PNG\r\n\x1a\n', file)

    def test_pagination_and_cross_pack_reprints(self):
        index = b'<a href="/search?pack_id=A&amp;page_no=1&amp;page_size=30"></a>' * 2
        index += b'<a href="/search?pack_id=B"></a>'
        pages = [page('A', 1, 106, range(100)), page('A', 2, 106, range(100, 106)),
                 page('B', 1, 100, range(105, 205))]
        with patch.object(scraper, 'fetch', side_effect=[index, *map(html, pages)]) as fetch:
            packs, cards = scraper.collect_index()
        self.assertEqual(len(packs), 2)
        self.assertEqual(set(cards), set(map(str, range(205))))
        queries = [parse_qs(urlsplit(call.args[0]).query) for call in fetch.call_args_list[1:]]
        self.assertEqual([q['page_no'] for q in queries], [['1'], ['2'], ['1']])
        self.assertTrue(all(q['page_size'] == ['100'] for q in queries))

    def test_reject_partial_repeated_or_inconsistent_pack(self):
        first = page('A', 1, 106, range(100))
        for invalid in (first, page('A', 2, 106, []), page('A', 2, 106, range(5)),
                        page('A', 2, 106, range(6)), page('A', 2, 105, range(100, 105)),
                        page('B', 2, 106, range(100, 106)), {'statusCode': 500}):
            with self.subTest(response=invalid.get('pageConfig')), \
                    patch.object(scraper, 'fetch', side_effect=[html(first), html(invalid)]):
                with self.assertRaises(RuntimeError):
                    scraper.collect_pack('/search?pack_id=A')

    def test_abort_before_writing_on_incomplete_index_or_detail(self):
        with TemporaryDirectory() as tmp, patch.object(scraper, 'OUT', Path(tmp)):
            catalog = Path(tmp) / 'cards.json'
            catalog.write_bytes(b'[{"card_id":"a"}]')
            for responses in ([b''], [b'href="/search?pack_id=A"', html(page('A', 1, 1, ['b']))],
                              [b'href="/search?pack_id=A"', html(page('A', 1, 1, ['a'])),
                               html({'card': {'card_id': 'wrong'}})]):
                with patch.object(scraper, 'fetch', side_effect=responses):
                    with self.assertRaises(RuntimeError):
                        scraper.main([])
                self.assertEqual(list(Path(tmp).iterdir()), [catalog])
                self.assertEqual(catalog.read_bytes(), b'[{"card_id":"a"}]')

    def test_read_only_mode_and_consistent_exports(self):
        index = [b'href="/search?pack_id=A"', html(page('A', 1, 1, ['a']))]
        with TemporaryDirectory() as tmp, patch.object(scraper, 'OUT', Path(tmp)):
            out = Path(tmp)
            with patch.object(scraper, 'fetch', side_effect=index):
                scraper.main(['--index-only'])
            self.assertFalse(list(out.iterdir()))
            original = scraper.catalog_row(sample_card(), None)
            original.update(image_url=original['image_path'], illustrator='local', spell_text='local')
            (out / 'cards.json').write_text(json.dumps([original]), encoding='utf-8')
            card = sample_card()
            card['cost'] = 1
            with patch.object(scraper, 'fetch', side_effect=[*index, html(dict(card=card))]):
                scraper.main([])
            expected = dict(original, cost=1)
            self.assertEqual(json.loads((out / 'cards.json').read_text(encoding='utf-8')), [expected])
            with closing(sqlite3.connect(out / 'cards.sqlite3')) as db:
                db.row_factory = sqlite3.Row
                self.assertEqual([dict(row) for row in db.execute('SELECT * FROM cards')], [expected])
            with (out / 'cards.csv').open(encoding='utf-8-sig', newline='') as stream:
                csv_row = {k: '' if v is None else str(v) for k, v in expected.items()}
                self.assertEqual(list(csv.DictReader(stream)), [csv_row])
