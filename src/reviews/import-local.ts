import { importReviewCsv, parseReviewCsv } from './csv.js';
import { reviewLimit, reviewSummary, snapshotRowLimit, type ReviewSnapshot } from './model.js';
import { readBoundedFile, readReviewSnapshot, saveOfficialReplyConfirmation, saveReviewSnapshot } from './snapshot.js';

function lowRatedNewest(snapshot: ReviewSnapshot) {
  return snapshot.rows.filter(row => row.rating <= 3)
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt) || a.reviewId.localeCompare(b.reviewId));
}

async function main() {
  const [source, ...args] = process.argv.slice(2);
  if (source === 'local-unreplied') {
    if (args.length > 1 || (args.length === 1 && args[0] !== '--summary')) throw new Error('Invalid local report arguments');
    const snapshot = await readReviewSnapshot('official_csv');
    const candidates = lowRatedNewest(snapshot);
    const confirmed = candidates.filter(row => row.replyStatus === 'unreplied');
    const cutoff = confirmed.length >= reviewLimit ? candidates.indexOf(confirmed[reviewLimit - 1]) : candidates.length;
    const dates = snapshot.rows.map(row => row.postedAt.slice(0, 10)).sort();
    console.log(JSON.stringify({
      source: snapshot.source,
      importedAt: snapshot.importedAt,
      observedPeriodJst: { fromDate: dates[0] ?? null, throughDate: dates.at(-1) ?? null },
      candidateCount: candidates.length,
      confirmedUnrepliedCount: confirmed.length,
      unknownReplyCount: candidates.filter(row => row.replyStatus === 'unknown').length,
      unknownAffectingResultCount: candidates.slice(0, cutoff).filter(row => row.replyStatus === 'unknown').length,
      ...(args.length === 0 && { reviews: confirmed.slice(0, reviewLimit)
        .map(row => ({ ...reviewSummary(row), replyCheckedAt: row.replyCheckedAt })) }),
    }));
    return;
  }
  if (source === 'local-list' || source === 'local-check-list') {
    const check = source === 'local-check-list';
    const [path, shopNumber, encoding = 'shift_jis', checkOffset = '0'] = args;
    const offset = check ? checkOffset : args[0] ?? '0';
    if (args.length > (check ? 4 : 1) || !/^\d{1,4}$/.test(offset) || Number(offset) > snapshotRowLimit) {
      throw new Error('Invalid local list offset');
    }
    const snapshot = await readReviewSnapshot('official_csv');
    let details: ReturnType<typeof parseReviewCsv> | undefined;
    if (check) {
      if (!path || !shopNumber || (encoding !== 'shift_jis' && encoding !== 'utf-8')) throw new Error('Invalid check list input');
      details = parseReviewCsv(await readBoundedFile(path), shopNumber, 'official_csv', encoding, false);
      const saved = new Map(snapshot.rows.map(row => [row.reviewId, row]));
      if (saved.size !== details.snapshot.rows.length || details.snapshot.rows.some(row => {
        const previous = saved.get(row.reviewId);
        return !previous || row.kind !== previous.kind || row.rating !== previous.rating || row.postedAt !== previous.postedAt;
      })) throw new Error('CSV does not match the imported snapshot');
    }
    const rows = lowRatedNewest(snapshot);
    const end = Number(offset) + reviewLimit;
    console.log(JSON.stringify({ importedAt: snapshot.importedAt, nextOffset: end < rows.length ? end : null,
      reviews: rows.slice(Number(offset), end).map(row => ({
        ...reviewSummary(row),
        replyCheckedAt: row.replyCheckedAt ?? null,
        ...(details && { detailUrl: `${details.origin}${details.pathsByReviewId.get(row.reviewId)}/` }),
      })) }));
    return;
  }
  if (source === 'confirm-reply') {
    if (args.length !== 3) throw new Error('Confirmation needs import time, ID, and status');
    const row = await saveOfficialReplyConfirmation(...args as [string, string, string]);
    console.log(JSON.stringify({ ...reviewSummary(row), replyCheckedAt: row.replyCheckedAt }));
    return;
  }

  const [path, shopNumber, encoding = 'shift_jis', mode, ...extra] = args;
  if (!path || extra.length || (mode !== undefined && (source !== 'official_csv' || mode !== '--metadata-only')) ||
      !['official_csv', 'mock_csv', 'mock_html'].includes(source)) {
    throw new Error('Invalid arguments');
  }
  const bytes = await readBoundedFile(path);
  if (source === 'mock_html') {
    if (shopNumber !== undefined) throw new Error('Mock HTML needs only a path');
    const { readMockReviews } = await import('./windows-worker.js');
    const snapshot = await readMockReviews(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    await saveReviewSnapshot(snapshot);
    console.log(`mock_html: ${snapshot.rows.length} 件の模擬データを取り込みました。`);
    return;
  }
  if ((source !== 'official_csv' && source !== 'mock_csv') || !shopNumber ||
      (encoding !== 'utf-8' && encoding !== 'shift_jis')) throw new Error('Invalid CSV arguments');
  const snapshot = importReviewCsv(bytes, shopNumber, source, encoding, mode !== '--metadata-only');
  await saveReviewSnapshot(snapshot);
  console.log(`${source}: ${snapshot.rows.length} 件の構造化データを取り込みました。公開返信状態は不明です。`);
}

main().catch(() => {
  // Parser and browser errors can include original input. Never log them here.
  console.error('ローカルレビュー処理を停止しました。入力形式・店舗・認証・取り込み日時・他の処理の実行状況を確認してください。');
  process.exitCode = 1;
});
