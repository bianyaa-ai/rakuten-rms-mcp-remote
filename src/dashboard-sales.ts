// Original, aggregate-only route proposal. No RMS calls or shared MCP credentials.
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { CLOSED_DEFINITION, RKARTE_DEFINITION, validateClosedSnapshot, readClosedAnalyticsSnapshot } from './dashboard-sales-analytics.js';

type Env = Record<string, string | undefined>;
type Row = { date: string; revenue: number; orders: number; sourceAt?: string };
type Snapshot = { source: 'rakuten-rms'; shop: 'IWISS TOOLS'; timezone: 'Asia/Tokyo'; definitionId: string; fetchedAt: string; rows: Row[] };
type RequestLike = { method: string; originalUrl: string; headers: { authorization?: string | string[] } };
type ResponseLike = { setHeader(name: string, value: string): unknown; status(code: number): ResponseLike; json(value: unknown): unknown };
const MAX_BYTES = 65536;
const DAY = 86400000;
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid object');
  return value as Record<string, unknown>;
}
function dateRange(now: number): string[] {
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const end = Date.parse(today);
  const start = today.endsWith('-01') ? end - DAY : Date.parse(today.slice(0, 7) + '-01');
  return Array.from({ length: (end - start) / DAY + 1 }, (_, i) => new Date(start + i * DAY).toISOString().slice(0, 10));
}
export function validateAggregate(value: unknown, definition: string, now: number): Snapshot {
  if (definition === CLOSED_DEFINITION || definition === RKARTE_DEFINITION) return validateClosedSnapshot(value, now, definition);
  const x = record(value);
  if (x.source !== 'rakuten-rms' || x.shop !== 'IWISS TOOLS' || x.timezone !== 'Asia/Tokyo' || x.definitionId !== definition || x.complete !== true) throw Error('unverified source or coverage');
  if (typeof x.fetchedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/.test(x.fetchedAt)) throw Error('invalid timestamp');
  const stamp = Date.parse(x.fetchedAt);
  if (!Number.isFinite(stamp) || stamp > now + 60000 || stamp < now - 60 * 60000) throw Error('stale or future');
  const dates = dateRange(now);
  if (!Array.isArray(x.rows) || x.rows.length !== dates.length) throw Error('incomplete range');
  const seen = new Map<string, Row>();
  for (const item of x.rows) {
    const r = record(item);
    if (typeof r.date !== 'string' || !dates.includes(r.date) || seen.has(r.date) || typeof r.revenue !== 'number' || !Number.isSafeInteger(r.revenue) || r.revenue < 0 || typeof r.orders !== 'number' || !Number.isSafeInteger(r.orders) || r.orders < 0) throw Error('invalid row');
    seen.set(r.date, { date: r.date, revenue: r.revenue, orders: r.orders });
  }
  return { source: 'rakuten-rms', shop: 'IWISS TOOLS', timezone: 'Asia/Tokyo', definitionId: definition, fetchedAt: new Date(stamp).toISOString(), rows: dates.map(d => seen.get(d)!) };
}
export async function readAggregateFile(path: string): Promise<unknown> {
  const f = await open(path, 'r');
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) throw Error('invalid file');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await f.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > MAX_BYTES) throw Error('oversize');
    return JSON.parse(buffer.subarray(0, offset).toString('utf8'));
  } finally { await f.close(); }
}
export function createDashboardSalesHandler(env: Env = process.env, load: (path: string) => Promise<unknown> = readAggregateFile, clock: () => number = Date.now) {
  let cache: { key: string; at: number; value: unknown } | undefined;
  let pending: { key: string; task: Promise<unknown> } | undefined;
  return async (req: RequestLike, res: ResponseLike): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reply = (code: number, value: unknown) => { res.status(code).json(value); };
    if (req.originalUrl !== '/dashboard/sales') { reply(404, { error: 'not_found' }); return; }
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); reply(405, { error: 'method_not_allowed' }); return; }
    const hash = env.DASHBOARD_SALES_TOKEN_SHA256 ?? '';
    const definition = env.DASHBOARD_SALES_DEFINITION_ID ?? '';
    const closed = definition === CLOSED_DEFINITION;
    const path = (closed ? env.DASHBOARD_SALES_ANALYTICS_DB_PATH : env.DASHBOARD_SALES_SNAPSHOT_PATH) ?? '';
    if (closed && env.DASHBOARD_SALES_ANALYTICS_SHOP !== 'IWISS TOOLS') { reply(503, { error: 'not_configured' }); return; }
    if (env.DASHBOARD_SALES_ENABLED !== 'true' || !/^[a-f0-9]{64}$/.test(hash) || !/^[A-Za-z0-9._-]{1,64}$/.test(definition) || !isAbsolute(path) || ['RMS_MCP_API_KEY', 'RMS_SERVICE_SECRET', 'RMS_LICENSE_KEY', 'RMS_MCP_OAUTH_PASSCODE', 'POINT_BRIDGE_TOKEN', 'RPP_BUDGET_BRIDGE_TOKEN', 'RPP_SNAPSHOT_INGEST_TOKEN'].some(name => { const token = env[name]; return Boolean(token && [token, token.trim()].some(v => digest(v).toString('hex') === hash)); })) { reply(503, { error: 'not_configured' }); return; }
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !/^Bearer nds1_[A-Za-z0-9_-]{43}$/.test(auth) || !timingSafeEqual(digest(auth.slice(7)), Buffer.from(hash, 'hex'))) { reply(401, { error: 'unauthorized' }); return; }
    const key = JSON.stringify([path, definition, hash]);
    try {
      let raw: unknown;
      if (cache?.key === key && clock() - cache.at >= 0 && clock() - cache.at < 15000) raw = cache.value;
      else {
        if (pending && pending.key !== key) { reply(503, { error: 'snapshot_unavailable' }); return; }
        if (!pending) {
          const task = Promise.resolve().then(() => closed ? readClosedAnalyticsSnapshot(path, clock()) : load(path));
          pending = { key, task };
        }
        const task = pending.task;
        try {
          raw = await task;
          // Keep only validated, projected aggregate fields in memory.
          const projected = validateAggregate(raw, definition, clock());
          cache = { key, at: clock(), value: { ...projected, complete: true } };
          raw = cache.value;
        } finally { if (pending?.task === task) pending = undefined; }
      }
      reply(200, validateAggregate(raw, definition, clock()));
    } catch { cache = undefined; reply(503, { error: 'snapshot_unavailable' }); }
  };
}

/** Publish only an approved complete daily aggregate. No RMS requests here. */
export async function publishDashboardSalesAggregate(input: unknown, path: string, definition: string, now = Date.now()): Promise<void> {
  if (definition === CLOSED_DEFINITION || !isAbsolute(path) || !/^[A-Za-z0-9._-]{1,64}$/.test(definition)) throw Error('invalid publication configuration');
  const clean = definition === RKARTE_DEFINITION
    ? validateClosedSnapshot(input, now, definition, true)
    : validateAggregate(input, definition, now);
  const lockPath = path + '.lock';
  const lock = await open(lockPath, 'wx', 0o600);
  const next = path + '.' + randomUUID() + '.next';
  try {
    let old: unknown;
    try { old = await readAggregateFile(path); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('existing snapshot unreadable');
    }
    if (old !== undefined) {
      const previous = record(old);
      if (typeof previous.fetchedAt !== 'string' || !Number.isFinite(Date.parse(previous.fetchedAt))) throw Error('existing timestamp invalid');
      if (Date.parse(previous.fetchedAt) >= Date.parse(clean.fetchedAt)) throw Error('snapshot not newer');
    }
    const file = await open(next, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify({ ...clean, complete: true }), 'utf8'); await file.sync(); }
    finally { await file.close(); }
    await rename(next, path);
  } finally {
    try { await unlink(next); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') { /* leave for operator inspection */ } }
    try { await lock.close(); } finally { await unlink(lockPath); }
  }
}
