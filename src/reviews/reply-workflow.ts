import { createHash } from 'node:crypto';
import { join } from 'node:path';
import * as z from 'zod/v4';
import { parseReviewCsv } from './csv.js';
import { rating, reviewId, reviewKind, reviewRow, reviewShop, type ReviewSnapshot } from './model.js';
import { readBoundedFile, readLocalJson, withLocalFileLock, writeLocalJson } from './snapshot.js';

// Keep the text of existing template versions fixed. Change it under a new key.
const templates = {
  'general-v1': 'このたびはレビューをお寄せいただき、ありがとうございます。いただいたご意見を今後の改善に活かしてまいります。',
  'product-v1': 'このたびは商品についてのご意見をお寄せいただき、ありがとうございます。いただいた内容は、商品やご案内の改善の参考にいたします。',
  'delivery-v1': 'このたびはお届けに関するご意見をお寄せいただき、ありがとうございます。いただいた内容は、梱包や発送の見直しの参考にいたします。',
};
const shopNumber = '372464';
const dateTime = z.iso.datetime();
const revisionNumber = z.number().int().positive();
const operator = z.string().min(1).max(256);
const decision = z.strictObject({ operator, at: dateTime });
const revisionSchema = z.strictObject({
  version: revisionNumber,
  template: z.enum(Object.keys(templates) as Array<keyof typeof templates>),
  importedAt: dateTime,
  replyCheckedAt: dateTime,
  createdAt: dateTime,
  approval: decision.optional(),
  revocation: decision.optional(),
});
const recordSchema = z.strictObject({
  shopNumber: z.literal(shopNumber),
  reviewId,
  kind: reviewKind,
  postedAt: reviewRow.shape.postedAt,
  rating,
  pathDigest: z.string().regex(/^[a-f0-9]{64}$/),
  revisions: z.array(revisionSchema).min(1),
  execution: z.strictObject({
    version: revisionNumber,
    reserved: decision,
    unknown: decision.optional(),
    posted: decision.optional(),
  }).optional(),
}).superRefine((record, ctx) => {
  const current = record.revisions.at(-1);
  if (record.revisions.some((revision, index) => revision.version !== index + 1 || (revision.revocation && !revision.approval)) ||
      (record.execution && (record.execution.version !== current?.version || !current.approval || current.revocation))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid reply history' });
  }
});
type ReplyRecord = z.infer<typeof recordSchema>;

const idInput = { reviewId };
const versionInput = { ...idInput, version: revisionNumber };
export const replyCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('show'), ...idInput }),
  z.strictObject({ action: z.literal('draft'), ...idInput, csvPath: z.string().min(1), importedAt: dateTime,
    template: revisionSchema.shape.template, encoding: z.enum(['shift_jis', 'utf-8']) }),
  z.strictObject({ action: z.enum(['approve', 'revoke', 'reserve', 'mark-unknown', 'record-posted']), ...versionInput }),
]);
type ReplyCommand = z.infer<typeof replyCommand>;

export class ReplyWorkflowError extends Error {}

function requireReply(condition: unknown, code: string): asserts condition {
  if (!condition) throw new ReplyWorkflowError(code);
}

async function readRecord(path: string) {
  try {
    return recordSchema.parse(await readLocalJson(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}

function sameReview(record: Pick<ReplyRecord, 'kind' | 'postedAt' | 'rating'>, row: ReviewSnapshot['rows'][number]) {
  return record.kind === row.kind && record.postedAt === row.postedAt && record.rating === row.rating;
}

function view(record: ReplyRecord, currentEvidence: boolean) {
  const latest = record.revisions.at(-1)!;
  const state = record.execution?.posted ? 'posted' : record.execution?.unknown ? 'outcome_unknown' :
    record.execution ? 'reserved' : latest.revocation ? 'revoked' :
      !currentEvidence ? 'expired' : latest.approval ? 'approved' : 'draft';
  return {
    reviewId: record.reviewId,
    kind: record.kind,
    state,
    version: latest.version,
    revisions: record.revisions.map(({ template, ...revision }) => ({ ...revision, template, text: templates[template] })),
    execution: record.execution ?? null,
    postingEnabled: false,
  };
}

export async function manageReply(directory: string, command: ReplyCommand, actor: string, snapshot?: ReviewSnapshot) {
  const id = reviewId.parse(command.reviewId);
  const path = join(directory, `${id}.json`);
  const operatorName = operator.parse(actor);
  return withLocalFileLock(path, async () => {
    let record = await readRecord(path);
    requireReply(!record || record.reviewId === id, 'REVIEW_ID_MISMATCH');
    const official = snapshot?.source === 'official_csv' && snapshot.shop === reviewShop ? snapshot : undefined;
    const row = official?.rows.find(candidate => candidate.reviewId === id);
    const latest = record?.revisions.at(-1);
    const evidenceMatches = Boolean(record && latest && row && sameReview(record, row) && row.replyStatus === 'unreplied' &&
      official?.importedAt === latest.importedAt && row.replyCheckedAt === latest.replyCheckedAt);
    if (command.action === 'show') {
      requireReply(record, 'REPLY_DRAFT_MISSING');
      return view(record, evidenceMatches);
    }

    const now = new Date().toISOString();
    const decisionRecord = { operator: operatorName, at: now };
    if (command.action === 'draft') {
      requireReply(!record?.execution, 'REPLY_EXECUTION_LOCKED');
      requireReply(official?.importedAt === command.importedAt && row?.replyStatus === 'unreplied' &&
        row.replyCheckedAt && row.rating <= 3, 'REPLY_NOT_VERIFIED_UNREPLIED');
      const csv = parseReviewCsv(await readBoundedFile(command.csvPath), shopNumber, 'official_csv', command.encoding, false);
      const csvPath = csv.pathsByReviewId.get(id);
      const csvRow = csv.snapshot.rows.find(candidate => candidate.reviewId === id);
      requireReply(csvPath && csvRow && sameReview(row, csvRow), 'REVIEW_ID_MISMATCH');
      const pathDigest = createHash('sha256').update(csvPath).digest('hex');
      requireReply(!record || (sameReview(record, row) && record.pathDigest === pathDigest), 'REVIEW_ID_MISMATCH');
      if (record && latest?.template === command.template && evidenceMatches && !latest.revocation) return view(record, true);
      record ??= { shopNumber, reviewId: id, kind: row.kind, postedAt: row.postedAt, rating: row.rating, pathDigest, revisions: [] };
      record.revisions.push({ version: record.revisions.length + 1, template: command.template, importedAt: command.importedAt,
        replyCheckedAt: row.replyCheckedAt, createdAt: now });
      await writeLocalJson(path, recordSchema.parse(record));
      return view(record, true);
    }

    requireReply(record && latest && command.version === latest.version, 'REPLY_VERSION_CHANGED');
    if (command.action === 'mark-unknown' || command.action === 'record-posted') {
      const execution = record.execution;
      requireReply(execution && !execution.posted, 'REPLY_OUTCOME_LOCKED');
      if (command.action === 'mark-unknown') {
        execution.unknown ??= decisionRecord;
      } else {
        requireReply(row && sameReview(record, row) && row.replyStatus === 'replied' && row.replyCheckedAt &&
          official?.importedAt === latest.importedAt && row.replyCheckedAt > execution.reserved.at, 'REPLY_POSTED_NOT_VERIFIED');
        execution.posted = decisionRecord;
      }
    } else {
      requireReply(!record.execution, 'REPLY_EXECUTION_LOCKED');
      if (command.action === 'revoke') {
        requireReply(latest.approval, 'REPLY_NOT_APPROVED');
        latest.revocation ??= decisionRecord;
      } else {
        requireReply(evidenceMatches && !latest.revocation, 'REPLY_APPROVAL_EXPIRED');
        if (command.action === 'approve') latest.approval ??= decisionRecord;
        if (command.action === 'reserve') {
          requireReply(latest.approval, 'REPLY_NOT_APPROVED');
          record.execution = { version: latest.version, reserved: decisionRecord };
        }
      }
    }
    await writeLocalJson(path, recordSchema.parse(record));
    return view(record, evidenceMatches);
  });
}
