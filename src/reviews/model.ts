import * as z from 'zod/v4';
import { reviewBody } from './body.js';

export const reviewShop = 'iwiss';
export const reviewLimit = 10;
export const snapshotRowLimit = 3000;
export const reviewKind = z.enum(['product', 'shop']);
export const replyStatus = z.enum(['unreplied', 'replied', 'unknown']);
export const rating = z.number().int().min(1).max(5);
// An individual review key, excluding listing paths such as 1.1.
export const reviewId = z.string().max(96).regex(/^[a-z0-9]{4}-[a-z0-9]+-[a-z0-9]+(?:_[0-9]+)*$/i).toLowerCase();
export const jstDate = z.iso.date();
const postedAt = z.iso.datetime({ offset: true, precision: 0 }).refine(value => value.endsWith('+09:00'));

export const reviewRow = z.strictObject({
  reviewId,
  kind: reviewKind,
  rating,
  postedAt,
  replyStatus,
  replyCheckedAt: z.iso.datetime().optional(),
  body: reviewBody.default({ status: 'not_collected', text: null }),
});
export type ReviewRow = z.infer<typeof reviewRow>;

// Raw body text, URLs and buyer/order columns never enter a snapshot.
export const snapshotSchema = z.strictObject({
  version: z.literal(1),
  shop: z.literal(reviewShop),
  source: z.enum(['official_csv', 'mock_csv', 'mock_html']),
  importedAt: z.iso.datetime(),
  rows: z.array(reviewRow).max(snapshotRowLimit),
}).superRefine((snapshot, ctx) => {
  const invalidStatus = snapshot.rows.some(row => snapshot.source === 'official_csv' ?
    (row.replyStatus !== 'unknown' && !row.replyCheckedAt) :
    (Boolean(row.replyCheckedAt) || (snapshot.source === 'mock_csv' && row.replyStatus !== 'unknown')));
  if (invalidStatus) {
    ctx.addIssue({ code: 'custom', message: 'Reply status has no valid confirmation for this source' });
  }
  if (new Set(snapshot.rows.map(row => row.reviewId)).size !== snapshot.rows.length) {
    ctx.addIssue({ code: 'custom', message: 'Duplicate review ID in snapshot' });
  }
});
export type ReviewSnapshot = z.infer<typeof snapshotSchema>;

export function makeSnapshot(source: ReviewSnapshot['source'], rows: ReviewRow[]): ReviewSnapshot {
  const unique = new Map<string, ReviewRow>();
  for (const row of rows) {
    const previous = unique.get(row.reviewId);
    if (previous && (previous.kind !== row.kind || previous.rating !== row.rating ||
        previous.postedAt !== row.postedAt || previous.replyStatus !== row.replyStatus ||
        previous.body.status !== row.body.status || previous.body.text !== row.body.text)) {
      throw new Error('Conflicting duplicate review ID');
    }
    unique.set(row.reviewId, row);
  }
  return snapshotSchema.parse({
    version: 1,
    shop: reviewShop,
    source,
    importedAt: new Date().toISOString(),
    rows: [...unique.values()],
  });
}

export function reviewSummary(row: ReviewRow) {
  return { reviewId: row.reviewId, kind: row.kind, rating: row.rating, postedAt: row.postedAt,
    replyStatus: row.replyStatus, bodyStatus: row.body.status };
}

export function confirmPublicReply(snapshot: ReviewSnapshot, importedAt: string, id: string, status: string) {
  if (snapshot.source !== 'official_csv' || importedAt !== snapshot.importedAt) {
    throw new Error('Official CSV snapshot changed');
  }
  const key = reviewId.parse(id);
  const row = snapshot.rows.find(row => row.reviewId === key);
  if (!row) throw new Error('Review ID not in official CSV snapshot');
  row.replyStatus = replyStatus.parse(status);
  row.replyCheckedAt = new Date().toISOString();
  return row;
}
