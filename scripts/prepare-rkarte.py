"""Prepare two approved R-Karte shop CSVs for the existing sales importer."""
import argparse
import csv
from datetime import date, timedelta
import io
from pathlib import Path
import re
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
COLUMNS = ('日付', '曜日', 'デバイス', '売上金額', '売上件数')
DEVICES = {'すべて', 'PC', 'スマートフォン', '楽天市場アプリ'}
NUMERIC_OR_BLANK = re.compile(r'[-+−–]?\d[\d,]*(?:\.\d+)?%?|-|—|')
IDENTIFIER = re.compile(r'注文番号|氏名|住所|電話番号|メール|購入者名|顧客ID|郵便番号|受注番号')

def read_window(filename):
    path = (ROOT / filename).resolve(strict=True)
    if path.parent != ROOT or path.suffix.lower() != '.csv' or not path.is_file():
        raise ValueError('CSV must be in the approved folder')
    with path.open('rb') as stream:
        content = stream.read(512 * 1024 + 1)
    if len(content) > 512 * 1024:
        raise ValueError('CSV exceeds size limit')
    text = content.decode('utf-8-sig')
    records = list(csv.reader(io.StringIO(text, newline=''), strict=True))
    header = next((r for r in records[:8] if set(COLUMNS).issubset(r)), [])
    if not header or len(header) != len(set(header)) or any(IDENTIFIER.search(h) for h in header):
        raise ValueError('Unexpected aggregate header')
    d, weekday, device, sales, orders = (header.index(c) for c in COLUMNS)
    others = set(range(len(header))) - {d, weekday, device}
    seen = set()
    result = {}
    for row in records[records.index(header) + 1:]:
        if (len(row) != len(header) or row[weekday] not in '月火水木金土日' or len(row[weekday]) != 1
                or row[device] not in DEVICES or any(not NUMERIC_OR_BLANK.fullmatch(row[i]) for i in others)):
            raise ValueError('Unexpected detail or text data')
        day = date.fromisoformat(row[d].replace('/', '-'))
        key = day, row[device]
        if key in seen:
            raise ValueError('Duplicate date and device')
        seen.add(key)
        if row[device] == 'すべて':
            numbers = (row[sales], row[orders])
            if any(not re.fullmatch(r'\d+|\d{1,3}(?:,\d{3})+', number) for number in numbers):
                raise ValueError('Missing or invalid sales or count')
            result[day] = tuple(int(number.replace(',', '')) for number in numbers)
    return result

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('first')
    parser.add_argument('second')
    parser.add_argument('last_closed_day', type=date.fromisoformat)
    args = parser.parse_args()
    a, b = (read_window(x) for x in (args.first, args.second))
    end = args.last_closed_day
    expected = {end - timedelta(days=i) for i in range(60)}
    if a.keys() & b.keys() or a.keys() | b.keys() != expected:
        raise ValueError('Expected sixty unique closed dates without gaps')
    rows = a | b
    output = ROOT / f'r-karte-{min(expected):%Y%m%d}-{end:%Y%m%d}-normalized.csv'
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8-sig',newline='', dir=ROOT,
                                     prefix='.rk-', suffix='.tmp',delete=False) as handle:
        temp = Path(handle.name)
        writer = csv.writer(handle)
        writer.writerow(('日付','売上金額','売上件数'))
        writer.writerows((d.isoformat(), *rows[d]) for d in sorted(expected))
    try:
        if output.exists():
            if output.read_bytes() != temp.read_bytes():
                raise ValueError('Existing normalized file differs; review and archive it first')
        else:
            temp.rename(output)
        print('Validated:', output.name)
    finally:
        temp.unlink(missing_ok=True)

if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, csv.Error, UnicodeError):
        print('Normalization stopped; input, dates or destination did not pass checks.', file=sys.stderr)
        raise SystemExit(1)
