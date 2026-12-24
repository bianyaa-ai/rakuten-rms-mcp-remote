// Converts only pre-approved aggregate reports; never fetches RMS orders.
import { isAbsolute, resolve } from 'node:path';
import { publishDashboardSalesAggregate, readAggregateFile, validateAggregate } from './dashboard-sales.js';

const DAY = 86400000;
const DEFINITION = 'rms-daily-totalprice-v1'; // proposed; requires source reconciliation before enabling
const HEADER = '| Date | Orders | Revenue | Tax | Shop Coupon | Delivery |';
const DIVIDER = '|---|---|---|---|---|---|';
const AMOUNT = '(?:0|[1-9][0-9]{0,2}(?:,[0-9]{3})*|[1-9][0-9]*)';
const ROW = new RegExp('^\\| (\\d{4}-\\d{2}-\\d{2}) \\| (0|[1-9]\\d*)件 \\| ¥(' + AMOUNT + ') \\| ¥(' + AMOUNT + ') \\| ¥(' + AMOUNT + ') \\| ¥(' + AMOUNT + ') \\|$');
const TOTAL = new RegExp('^\\*\\*Total\\*\\*: (0|[1-9]\\d*) orders, ¥(' + AMOUNT + '), avg ¥(' + AMOUNT + ')$');
type Env = Record<string, string | undefined>;
function object(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('invalid aggregate input');
  return x as Record<string, unknown>;
}
function integer(x: unknown): number {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0) throw Error('invalid aggregate integer');
  return x;
}
function parsed(x: string): number { return integer(Number(x.replace(/,/g, ''))); }
function add(a: number, b: number): number { return integer(a + b); }
function days(now: number): string[] {
  const end = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const t = Date.parse(end);
  const start = end.endsWith('-01') ? t - DAY : Date.parse(end.slice(0, 7) + '-01');
  return Array.from({ length: (t - start) / DAY + 1 }, (_, i) => new Date(start + i * DAY).toISOString().slice(0, 10));
}
export function convertVerifiedDailySales(input: unknown, now: number) {
  const x = object(input);
  const dates = days(now);
  if (x.source !== 'rms_daily_sales' || x.shop !== 'IWISS TOOLS' || x.timezone !== 'Asia/Tokyo' || x.definitionId !== DEFINITION || x.coverageComplete !== true || x.periodStart !== dates[0] || x.periodEnd !== dates[dates.length - 1]) throw Error('unverified source or period');
  if (!Array.isArray(x.coverage) || x.coverage.length !== dates.length) throw Error('coverage missing');
  const expected = new Map<string, number>();
  for (const item of x.coverage) {
    const row = object(item);
    if (typeof row.date !== 'string' || !dates.includes(row.date) || expected.has(row.date)) throw Error('invalid coverage date');
    expected.set(row.date, integer(row.orders));
  }
  if (typeof x.markdown !== 'string' || x.markdown.length > 32768) throw Error('invalid daily report');
  const lines = x.markdown.replace(/\r\n/g, '\n').trim().split('\n');
  const rows = new Map<string, { date: string; revenue: number; orders: number }>();
  let orders = 0, revenue = 0;
  if (lines.length === 1 && lines[0] === 'No orders found.') {
    if ([...expected.values()].some(n => n !== 0)) throw Error('empty report not reconciled');
  } else {
    if (lines[0] !== '# RMS Daily Sales: ' + dates[0] + ' ~ ' + dates[dates.length - 1] || lines[1] !== HEADER || lines[2] !== DIVIDER) throw Error('report header mismatch');
    const last = lines.pop()?.match(TOTAL);
    if (!last || lines.pop() !== '') throw Error('report total missing');
    for (const line of lines.slice(3)) {
      const m = line.match(ROW);
      if (!m || !expected.has(m[1]) || rows.has(m[1])) throw Error('invalid daily report row');
      const n = parsed(m[2]), amount = parsed(m[3]);
      for (const field of m.slice(4, 7)) parsed(field);
      if (expected.get(m[1]) !== n || (n === 0 && amount !== 0)) throw Error('daily count mismatch');
      rows.set(m[1], { date: m[1], revenue: amount, orders: n });
      orders = add(orders, n); revenue = add(revenue, amount);
    }
    if (parsed(last[1]) !== orders || parsed(last[2]) !== revenue || parsed(last[3]) !== (orders ? Math.trunc(revenue / orders) : 0)) throw Error('report total mismatch');
  }
  for (const date of dates) {
    if (!rows.has(date)) {
      if (expected.get(date) !== 0) throw Error('missing nonzero day');
      // Only independent, explicit confirmed zero counts permit missing-day zero.
      rows.set(date, { date, orders: 0, revenue: 0 });
    }
  }
  return { ...validateAggregate({source:'rakuten-rms', shop:'IWISS TOOLS', timezone:'Asia/Tokyo', definitionId:DEFINITION, fetchedAt:x.fetchedAt, complete:true, rows:[...rows.values()]}, DEFINITION, now), complete:true };
}
export async function runDashboardSalesProducer(env: Env = process.env, clock: () => number = Date.now): Promise<'disabled' | 'published'> {
  if (env.DASHBOARD_SALES_PRODUCER_ENABLED !== 'true') return 'disabled';
  const input = env.DASHBOARD_SALES_PRODUCER_INPUT_PATH ?? '';
  const output = env.DASHBOARD_SALES_SNAPSHOT_PATH ?? '';
  if (env.DASHBOARD_SALES_DEFINITION_ID !== DEFINITION || !isAbsolute(input) || !isAbsolute(output) || resolve(input) === resolve(output)) throw Error('invalid producer configuration');
  const data = await readAggregateFile(input);
  const snapshot = convertVerifiedDailySales(data, clock());
  await publishDashboardSalesAggregate(snapshot, output, DEFINITION, clock());
  return 'published';
}
