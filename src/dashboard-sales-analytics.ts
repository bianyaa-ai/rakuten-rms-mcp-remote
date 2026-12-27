// Read only the existing analytics shop_day aggregate. Never read order details or call RMS.
import { lstat, realpath } from 'node:fs/promises';
import { basename, isAbsolute, resolve } from 'node:path';
export const CLOSED_DEFINITION = 'rms-analytics-closed-v1';
export const RKARTE_DEFINITION = 'rms-rkarte-closed-v1';
const DAY = 86400000;
const JST = 9 * 3600000;
function object(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('invalid aggregate');
  return x as Record<string, unknown>;
}
function integer(x: unknown): number {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0) throw Error('invalid aggregate integer');
  return x;
}
function timestamp(x: unknown): number {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/.test(x)) throw Error('invalid timestamp');
  const ms = Date.parse(x);
  if (!Number.isFinite(ms) || new Date(x.slice(0, 10)).toISOString().slice(0, 10) !== x.slice(0, 10)) throw Error('invalid timestamp');
  return ms;
}
export function closedDates(now: number): string[] {
  const today = new Date(now + JST).toISOString().slice(0, 10);
  const end = Date.parse(today) - DAY;
  const start = today.endsWith('-01') ? end : Date.parse(today.slice(0, 7) + '-01');
  return Array.from({ length: (end - start) / DAY + 1 }, (_, i) => new Date(start + i * DAY).toISOString().slice(0, 10));
}
export function validateClosedSnapshot(value: unknown, now: number, definition = CLOSED_DEFINITION, keepHistory = false) {
  const x = object(value), dates = closedDates(now);
  if (x.source !== 'rakuten-rms' || x.shop !== 'IWISS TOOLS' || x.timezone !== 'Asia/Tokyo' || x.definitionId !== definition || x.complete !== true || !Array.isArray(x.rows) || (definition === RKARTE_DEFINITION ? x.rows.length < dates.length || x.rows.length > 60 : x.rows.length !== dates.length)) throw Error('incomplete closed period');
  const seen = new Map<string, { date: string; revenue: number; orders: number; sourceAt: string }>();
  const earliest = new Date(Date.parse(dates.at(-1)!) - 59 * DAY).toISOString().slice(0, 10);
  const last = dates.at(-1)!;
  for (const raw of x.rows) {
    const r = object(raw);
    if (typeof r.date !== 'string' || !(definition === RKARTE_DEFINITION
      ? /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Number.isFinite(Date.parse(r.date))
        && new Date(Date.parse(r.date)).toISOString().slice(0, 10) === r.date && r.date >= earliest && r.date <= last
      : dates.includes(r.date)) || seen.has(r.date)) throw Error('invalid date coverage');
    const revenue = integer(r.revenue), orders = integer(r.orders), stamp = timestamp(r.sourceAt);
    if ((!orders && revenue !== 0) || stamp < Date.parse(r.date) + DAY - JST || stamp > now + 60000) throw Error('invalid closed day');
    seen.set(r.date, { date: r.date, revenue, orders, sourceAt: new Date(stamp).toISOString() });
  }
  if (dates.some(d => !seen.has(d))) throw Error('incomplete closed period');
  const rows = keepHistory ? [...seen.values()].sort((a,b) => a.date.localeCompare(b.date)) : dates.map(d => seen.get(d)!);
  const newest = Math.max(...[...seen.values()].map(r => Date.parse(r.sourceAt)));
  if (timestamp(x.fetchedAt) !== newest) throw Error('aggregate timestamp mismatch');
  return { source: 'rakuten-rms' as const, shop: 'IWISS TOOLS' as const, timezone: 'Asia/Tokyo' as const, definitionId: definition, fetchedAt: new Date(Math.max(...rows.map(r => Date.parse(r.sourceAt)))).toISOString(), rows };
}
export async function readClosedAnalyticsSnapshot(path: string, now: number) {
  if (!isAbsolute(path) || basename(path) !== 'rakuten.sqlite' || await realpath(path) !== resolve(path)) throw Error('unsafe analytics path');
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 350_000_000) throw Error('invalid analytics file');
  // Dynamic import: older Node runtimes keep existing routes usable when feature is disabled.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000;');
    if (db.prepare('PRAGMA user_version').get()?.user_version !== 1) throw Error('unsupported analytics schema');
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('shop_day','sync_log')").all();
    if (tables.length !== 2) throw Error('analytics tables missing');
    const dates = closedDates(now);
    // Check the latest sales attempt, including failed corrections.
    const result = db.prepare(`
      SELECT s.day, s.orders, s.total, s.searched, s.excluded, s.source_at,
             l.status, l.at, j.status AS job_status
      FROM shop_day s
      LEFT JOIN sync_log l ON l.rowid = (
        SELECT max(rowid) FROM sync_log WHERE day=s.day AND kind='sales'
      )
      LEFT JOIN sync_log j ON j.rowid = (
        SELECT max(rowid) FROM sync_log WHERE day=s.day AND kind='dashboard_sales_job'
      )
      WHERE s.day BETWEEN ? AND ? ORDER BY s.day
    `).all(dates[0], dates[dates.length - 1]);
    const rows = result.map(r => {
      const orders = integer(r.orders), excluded = integer(r.excluded), searched = integer(r.searched);
      if (integer(orders + excluded) !== searched || r.status !== 'complete' || (r.job_status !== null && r.job_status !== 'complete')) throw Error('incomplete collection');
      const confirmedAt = timestamp(r.at);
      if (confirmedAt < timestamp(r.source_at) || confirmedAt > now + 60000) throw Error('invalid sync time');
      return { date: r.day, revenue: r.total, orders, sourceAt: r.source_at };
    });
    const newest = Math.max(...rows.map(r => timestamp(r.sourceAt)));
    const snapshot = validateClosedSnapshot({ source:'rakuten-rms', shop:'IWISS TOOLS', timezone:'Asia/Tokyo', definitionId:CLOSED_DEFINITION, fetchedAt:new Date(newest).toISOString(), complete:true, rows }, now);
    return { ...snapshot, complete: true };
  } finally { db.close(); }
}
