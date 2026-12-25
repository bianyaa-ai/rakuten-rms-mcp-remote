import { parseCsv } from '../rpp/csv.js';
import { sanitizeReviewBody } from './body.js';
import { makeSnapshot, reviewRow, snapshotRowLimit } from './model.js';

const reviewPaths = {
  product: /^\/item\/1\/([0-9]+)_[0-9]+\/([^/]+)\/?$/,
  shop: /^\/shop\/4\/([0-9]+)_\1\/([^/]+)\/?$/,
};

function normalizeJst(raw: string): string {
  const match = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\+09:00)?$/.exec(raw);
  if (!match) throw new Error('Unverified review timestamp');
  const [, year, month, day, hour, minute, second = '00'] = match;
  const pad = (value: string) => value.padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${minute}:${second}+09:00`;
}

export function importReviewCsv(
  bytes: Uint8Array,
  shopNumber: string,
  source: 'official_csv' | 'mock_csv',
  encoding: 'utf-8' | 'shift_jis',
  includeBody = true,
) {
  return parseReviewCsv(bytes, shopNumber, source, encoding, includeBody).snapshot;
}

export function parseReviewCsv(
  bytes: Uint8Array,
  shopNumber: string,
  source: 'official_csv' | 'mock_csv',
  encoding: 'utf-8' | 'shift_jis',
  includeBody: boolean,
) {
  if (!/^\d{1,12}$/.test(shopNumber)) throw new Error('Numeric shop ID required');
  const [rawHeader, ...records] = parseCsv(new TextDecoder(encoding, { fatal: true }).decode(bytes));
  if (!rawHeader || records.length > snapshotRowLimit) throw new Error('Missing header or too many rows');
  const header = rawHeader.map(value => value.trim());
  if (new Set(header).size !== header.length) throw new Error('Duplicate CSV columns');
  const typeColumn = header.indexOf('レビュータイプ');
  const urlColumn = header.indexOf('レビュー詳細URL');
  const ratingColumn = header.indexOf('評価');
  const bodyColumn = header.indexOf('レビュー本文');
  const dateColumns = header.flatMap((value, index) => ['投稿時間', '投稿日時'].includes(value) ? [index] : []);
  if ([typeColumn, urlColumn, ratingColumn].includes(-1) || dateColumns.length !== 1) {
    throw new Error('Official CSV columns could not be verified');
  }
  // A real export cannot be relabeled as a mock CSV by changing the CLI mode.
  const origin = source === 'official_csv' ? 'https://review.rakuten.co.jp' : 'https://reviews.example.invalid';
  const pathsByReviewId = new Map<string, string>();

  const rows = records.map(record => {
    if (record.length !== header.length) throw new Error('Invalid CSV row width');
    const type = record[typeColumn].trim();
    const kind = ['商品', '商品レビュー'].includes(type) ? 'product' :
      ['店舗', 'ショップ', '店舗レビュー', 'ショップレビュー'].includes(type) ? 'shop' : null;
    if (!kind) throw new Error('Unrecognized review type');

    // Interpret only recognized individual public review links. The operator
    // supplies the numeric shop ID independently of the file being imported.
    const url = new URL(record[urlColumn].trim());
    const match = reviewPaths[kind].exec(url.pathname);
    if (url.origin !== origin || url.username || url.password || !match) {
      throw new Error('Individual review URL could not be verified');
    }
    if (match[1] !== shopNumber) throw new Error('Review shop mismatch');
    const stars = record[ratingColumn].trim().normalize('NFKC');
    if (!/^[1-5]$/.test(stars)) throw new Error('Invalid review rating');
    const row = reviewRow.parse({
      reviewId: match[2],
      kind,
      rating: Number(stars),
      postedAt: normalizeJst(record[dateColumns[0]].trim()),
      replyStatus: 'unknown',
      body: !includeBody || bodyColumn === -1 ? undefined : sanitizeReviewBody(record[bodyColumn]),
    });
    // A token is only a local lookup key. Collapsing different detail paths
    // would assume it is unique across products and review types.
    const canonicalPath = url.pathname.replace(/\/$/, '');
    const previousPath = pathsByReviewId.get(row.reviewId);
    if (previousPath !== undefined && previousPath !== canonicalPath) {
      throw new Error('Review ID appears in different detail URLs');
    }
    pathsByReviewId.set(row.reviewId, canonicalPath);
    return row;
  });
  return { snapshot: makeSnapshot(source, rows), origin, pathsByReviewId };
}
