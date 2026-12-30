"""Build the local deck recognizer's index from a complete set of card faces.

Run with Python 3 and Pillow. No network access or source images are needed at
play time to identify a card from a deck screenshot.
"""

import base64
import json
from pathlib import Path

from PIL import Image, ImageStat

DATA = Path(__file__).resolve().parents[1] / 'mushi_cards'


def signature(image):
    # Version 1: 8 x 8 cells in the illustration, excluding title and footer.
    # Match JavaScript's Math.round for the positive cell coordinates.
    xs = [int(image.width * (0.05 + 0.90 * i / 8) + 0.5) for i in range(9)]
    ys = [int(image.height * (0.18 + 0.48 * i / 8) + 0.5) for i in range(9)]
    cells = [
        ImageStat.Stat(image.crop((xs[x], ys[y], xs[x + 1], ys[y + 1]))).mean
        for y in range(8) for x in range(8)
    ]
    # Three relative brightness planes and a red-vs-blue plane. Each byte
    # represents one row, with the leftmost comparison in the high bit.
    result = bytearray()
    for channel in zip(*cells):
        mean = sum(channel) / 64
        result.extend(pack_rows([value > mean for value in channel]))
    result.extend(pack_rows([r > b for r, _, b in cells]))
    return base64.b64encode(result).decode('ascii')


def pack_rows(bits):
    for start in range(0, 64, 8):
        yield sum(bit << (7 - x) for x, bit in enumerate(bits[start:start + 8]))


def main():
    cards = json.loads((DATA / 'cards.json').read_text(encoding='utf-8'))
    paths = {card['card_id']: DATA / 'images' / (card['card_id'] + '.png') for card in cards}
    if not paths or len(paths) != len(cards):
        raise SystemExit('Empty catalog or duplicate card IDs.')
    missing = [path for path in paths.values() if not path.is_file()]
    if missing:
        raise SystemExit(f'Missing {len(missing)} local card images, including {missing[0]}. '
                         'The existing index was left unchanged.')

    index = {}
    for card_id, path in paths.items():
        with Image.open(path) as image:
            index[card_id] = signature(image.convert('RGBA').convert('RGB'))
    output = DATA / 'deck-index.json'
    output.write_text(json.dumps({'version': 1, 'cards': index}, indent=2) + '\n', encoding='utf-8')
    print(f'Wrote {len(index)} signatures to {output}')


if __name__ == '__main__':
    main()
