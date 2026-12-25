import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { importReviewCsv } from '../src/reviews/csv.js';
import { confirmPublicReply } from '../src/reviews/model.js';
import { manageReply } from '../src/reviews/reply-workflow.js';

const id = 'aaaa-bbbb-synthetic';
const header = 'レビュータイプ,レビュー詳細URL,評価,投稿時間,レビュー本文';
const csv = Buffer.from(`${header}\n商品,https://review.rakuten.co.jp/item/1/372464_123/${id}/,2,2026/12/24 09:00,TEST_PRIVATE_BODY\n`);
let directory: string;
let csvPath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'reply-workflow-'));
  csvPath = join(directory, 'sample.csv');
  await writeFile(csvPath, csv);
});

afterEach(async () => {
  // Delete only the fixed paths created by this fixture.
  await rm(join(directory, `${id}.json`), { force: true });
  await rm(csvPath, { force: true });
  await rmdir(directory);
});

function sample() {
  const snapshot = importReviewCsv(csv, '372464', 'official_csv', 'utf-8', false);
  snapshot.importedAt = '2026-12-25T08:00:00.000Z';
  return snapshot;
}

function draft(snapshot = sample(), template: 'general-v1' | 'product-v1' = 'general-v1') {
  return manageReply(directory, { action: 'draft', reviewId: id, template, csvPath, encoding: 'utf-8',
    importedAt: snapshot.importedAt }, 'local-operator', snapshot);
}

it('binds approval to the exact template revision and confirmed snapshot', async () => {
  const snapshot = sample();
  await expect(draft(snapshot)).rejects.toThrow('REPLY_NOT_VERIFIED_UNREPLIED');
  confirmPublicReply(snapshot, snapshot.importedAt, id, 'unreplied');
  snapshot.rows[0].replyCheckedAt = '2026-12-25T08:01:00.000Z';
  const act = (action: 'approve' | 'revoke' | 'reserve', version: number) =>
    manageReply(directory, { action, version, reviewId: id }, 'local-operator', snapshot);
  await expect(draft(snapshot)).resolves.toMatchObject({ state: 'draft', version: 1, postingEnabled: false });
  await expect(act('reserve', 1)).rejects.toThrow('REPLY_NOT_APPROVED');
  await expect(act('approve', 1)).resolves.toMatchObject({ state: 'approved' });
  await expect(draft(snapshot)).resolves.toMatchObject({ state: 'approved', version: 1 });
  await expect(draft(snapshot, 'product-v1')).resolves.toMatchObject({ state: 'draft', version: 2 });
  await expect(act('reserve', 1)).rejects.toThrow('REPLY_VERSION_CHANGED');
  await expect(act('approve', 2)).resolves.toMatchObject({ state: 'approved' });
  await expect(act('revoke', 2)).resolves.toMatchObject({ state: 'revoked' });
  await expect(act('reserve', 2)).rejects.toThrow('REPLY_APPROVAL_EXPIRED');
  await draft(snapshot, 'product-v1');
  await act('approve', 3);
  snapshot.rows[0].replyCheckedAt = '2026-12-25T08:02:00.000Z';
  await expect(act('reserve', 3)).rejects.toThrow('REPLY_APPROVAL_EXPIRED');
  const current = await draft(snapshot, 'product-v1');
  expect(current).toMatchObject({ state: 'draft', version: 4 });
  await act('approve', 4);
  snapshot.importedAt = '2026-12-25T08:03:00.000Z';
  await expect(act('reserve', 4)).rejects.toThrow('REPLY_APPROVAL_EXPIRED');
  expect(await readFile(join(directory, `${id}.json`), 'utf-8')).not.toMatch(/TEST_PRIVATE_BODY|https:\/\//);
});

it('rejects a changed individual path and reserves only once, including after an unknown result', async () => {
  const snapshot = sample();
  confirmPublicReply(snapshot, snapshot.importedAt, id, 'unreplied');
  await draft(snapshot);
  await writeFile(csvPath, csv.toString().replace('372464_123', '372464_456'));
  await expect(draft(snapshot, 'product-v1')).rejects.toThrow('REVIEW_ID_MISMATCH');
  await writeFile(csvPath, csv);
  const act = (action: 'approve' | 'reserve' | 'mark-unknown' | 'record-posted') =>
    manageReply(directory, { action, version: 1, reviewId: id }, 'local-operator', snapshot);
  await act('approve');
  const attempts = await Promise.allSettled([act('reserve'), act('reserve')]);
  expect(attempts.filter(attempt => attempt.status === 'fulfilled')).toHaveLength(1);
  const unknown = await act('mark-unknown');
  expect(unknown).toMatchObject({ state: 'outcome_unknown', postingEnabled: false });
  await expect(act('reserve')).rejects.toThrow('REPLY_EXECUTION_LOCKED');
  await expect(draft(snapshot, 'product-v1')).rejects.toThrow('REPLY_EXECUTION_LOCKED');
  await expect(act('record-posted')).rejects.toThrow('REPLY_POSTED_NOT_VERIFIED');
  const reservedAt = unknown.execution!.reserved.at;
  confirmPublicReply(snapshot, snapshot.importedAt, id, 'replied');
  snapshot.rows[0].replyCheckedAt = new Date(Date.parse(reservedAt) + 1000).toISOString();
  await expect(act('record-posted')).resolves.toMatchObject({ state: 'posted', postingEnabled: false });
  await expect(act('reserve')).rejects.toThrow('REPLY_EXECUTION_LOCKED');
});
