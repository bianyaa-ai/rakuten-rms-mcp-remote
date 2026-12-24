import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const shop = 'IWISS TOOLS';
const timezone = 'Asia/Tokyo';
const dayMs = 86400000;
const jstOffsetMs = 9 * 60 * 60 * 1000;
const maximumBytes = 128 * 1024;

function isoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('invalid_date');
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new Error('invalid_date');
  }
  return time;
}

function mapRows(data, source, start, end) {
  if (!data || data.source !== source || data.shop !== shop || data.timezone !== timezone
      || !Array.isArray(data.rows) || data.rows.length > 31) {
    throw new Error('invalid_aggregate');
  }
  const rows = new Map();
  for (const row of data.rows) {
    const date = isoDay(row?.date);
    if (date < start || date > end || rows.has(date)
        || !Number.isSafeInteger(row.revenue) || row.revenue < 0
        || Object.keys(row).some(key => key !== 'date' && key !== 'revenue')) {
      throw new Error('invalid_aggregate');
    }
    rows.set(date, row.revenue);
  }
  return rows;
}

export function compareSales(rms, analytics, through) {
  const end = isoDay(through);
  const today = new Date(Date.now() + jstOffsetMs).toISOString().slice(0, 10);
  if (through >= today) throw new Error('day_not_closed');
  const start = isoDay(through.slice(0, 7) + '-01');
  const reference = mapRows(rms, 'rms-final', start, end);
  const calculated = mapRows(analytics, 'rms-analytics-closed-v1', start, end);
  const rows = [];
  const totals = { rms: 0, analytics: 0 };
  const available = { rms: true, analytics: true };
  for (let time = start; time <= end; time += dayMs) {
    const rms = reference.get(time) ?? null;
    const analytics = calculated.get(time) ?? null;
    for (const [name, value] of Object.entries({ rms, analytics })) {
      if (value === null) available[name] = false;
      else totals[name] += value;
      if (!Number.isSafeInteger(totals[name])) throw new Error('aggregate_total_out_of_range');
    }
    rows.push({ date: new Date(time).toISOString().slice(0, 10), rms, analytics,
      difference: rms === null || analytics === null ? null : analytics - rms });
  }
  for (const name of Object.keys(totals)) {
    if (!available[name]) totals[name] = null;
  }
  return { comparisonDay: rows.at(-1), monthThrough: { ...totals,
    difference: totals.rms === null || totals.analytics === null ? null : totals.analytics - totals.rms }, rows };
}

async function readAggregate(path) {
  const handle = await open(path, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > maximumBytes) throw new Error('invalid_input_file');
    const buffer = Buffer.alloc(maximumBytes + 1);
    const { bytesRead } = await handle.read(buffer);
    if (bytesRead !== stats.size) throw new Error('input_changed');
    return JSON.parse(buffer.toString('utf8', 0, bytesRead));
  } finally {
    await handle.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [rmsPath, analyticsPath, through] = process.argv.slice(2);
  try {
    if (process.argv.length !== 5) throw new Error('invalid_arguments');
    const report = compareSales(await readAggregate(rmsPath), await readAggregate(analyticsPath), through);
    console.log(JSON.stringify(report, null, 2));
  } catch {
    console.error('comparison_failed: expected two aggregate files and a JST closed date (YYYY-MM-DD)');
    process.exitCode = 1;
  }
}
