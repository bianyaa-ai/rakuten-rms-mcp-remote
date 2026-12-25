import { importReviewCsv } from './csv.js';
import { reviewLimit, reviewSummary, snapshotRowLimit } from './model.js';
import { readBoundedFile, readReviewSnapshot, saveOfficialReplyConfirmation, saveReviewSnapshot } from './snapshot.js';

async function main() {
  const [source, ...args] = process.argv.slice(2);
  if (source === 'local-list') {
    const [offset = '0'] = args;
    if (args.length > 1 || !/^\d{1,4}$/.test(offset) || Number(offset) > snapshotRowLimit) {
      throw new Error('Invalid local list offset');
    }
    const snapshot = await readReviewSnapshot('official_csv');
    const rows = snapshot.rows.filter(row => row.rating <= 3)
      .sort((a, b) => b.postedAt.localeCompare(a.postedAt) || a.reviewId.localeCompare(b.reviewId));
    const end = Number(offset) + reviewLimit;
    console.log(JSON.stringify({ importedAt: snapshot.importedAt, nextOffset: end < rows.length ? end : null,
      reviews: rows.slice(Number(offset), end).map(row => ({ ...reviewSummary(row), replyCheckedAt: row.replyCheckedAt ?? null })) }));
    return;
  }
  if (source === 'confirm-reply') {
    if (args.length !== 3) throw new Error('Confirmation needs import time, ID, and status');
    const row = await saveOfficialReplyConfirmation(...args as [string, string, string]);
    console.log(JSON.stringify({ ...reviewSummary(row), replyCheckedAt: row.replyCheckedAt }));
    return;
  }

  const [path, shopNumber, encoding = 'shift_jis', ...extra] = args;
  if (!path || extra.length || !['official_csv', 'mock_csv', 'mock_html'].includes(source)) {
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
  const snapshot = importReviewCsv(bytes, shopNumber, source, encoding);
  await saveReviewSnapshot(snapshot);
  console.log(`${source}: ${snapshot.rows.length} 件の構造化データを取り込みました。公開返信状態は不明です。`);
}

main().catch(() => {
  // Parser and browser errors can include original input. Never log them here.
  console.error('ローカルレビュー処理を停止しました。入力形式・店舗・認証・取り込み日時・他の処理の実行状況を確認してください。');
  process.exitCode = 1;
});
