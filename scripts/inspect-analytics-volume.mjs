// Run inside the authorized company service using Node 22+.
import { lstat, open, realpath } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const path = '/data/analytics/rakuten.sqlite';

async function inspect() {
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return { present: false };
    throw error;
  }
  if (!metadata.isFile() || metadata.size > 350_000_000 || await realpath(path) !== path) {
    throw Error('unexpected database path');
  }
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(100);
    const { bytesRead } = await file.read(header);
    // Require rollback journal mode to avoid creating WAL sidecar files.
    if (bytesRead !== 100 || header[18] !== 1 || header[19] !== 1) {
      return { present: true, status: 'unsupported_header_or_wal' };
    }
  } finally {
    await file.close();
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000');
    const schema = db.prepare('PRAGMA user_version').get().user_version;
    if (schema !== 1) return { present: true, schema, status: 'unsupported_schema' };
    const coverage = db.prepare('SELECT min(day) AS firstDay, max(day) AS lastDay, count(*) AS days FROM shop_day').get();
    const sync = db.prepare("SELECT max(at) AS lastSuccessAt FROM sync_log WHERE kind='sales' AND status='complete'").get();
    const state = db.prepare("SELECT status FROM sync_log WHERE kind='sales' ORDER BY id DESC LIMIT 1").get()?.status;
    const safeDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
    const safeTimestamp = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(v)
      && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null;
    return { present: true, schema, firstDay: safeDate(coverage.firstDay),
      lastDay: safeDate(coverage.lastDay), days: coverage.days, lastSuccessAt: safeTimestamp(sync.lastSuccessAt),
      lastAttempt: state === 'complete' ? 'complete' : state ? 'other' : 'unrecorded' };
  } finally {
    db.close();
  }
}

try {
  console.log(JSON.stringify(await inspect()));
} catch {
  console.error('analytics_metadata_unavailable');
  process.exitCode = 1;
}
