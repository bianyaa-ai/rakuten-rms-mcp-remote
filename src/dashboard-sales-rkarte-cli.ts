import { open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { closedDates, RKARTE_DEFINITION } from './dashboard-sales-analytics.js';
import { publishDashboardSalesAggregate } from './dashboard-sales.js';

const maxBytes = 512 * 1024;
const dayMs = 86400000;

function parseCsv(text: string): string[][] {
  const table: string[][] = [];
  let row: string[] = [];
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n|$)/y;
  let offset = 0;
  while (offset < text.length) {
    field.lastIndex = offset;
    const match = field.exec(text);
    if (!match || field.lastIndex === offset) throw Error('invalid_csv');
    row.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
    if (match[3] === ',' && field.lastIndex === text.length) row.push('');
    if (match[3] !== ',' || field.lastIndex === text.length) {
      table.push(row);
      row = [];
    }
    offset = field.lastIndex;
  }
  return table;
}

function decode(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('shift_jis', { fatal: true }).decode(bytes); }
}

export function rkarteSnapshot(bytes: Uint8Array, sourceAt: string, now = Date.now()) {
  if (!bytes.length || bytes.length > maxBytes) throw Error('invalid_size');
  const [header, ...body] = parseCsv(decode(bytes));
  if (!header || new Set(header).size !== header.length || header.some(column =>
    /注文番号|氏名|住所|電話番号|メールアドレス|購入者名|顧客ID/.test(column))) {
    throw Error('invalid_shop_header');
  }
  const dates = ['日付', '年月日', '日'].filter(name => header.includes(name));
  const [dateCol, revenueCol, orderCol] = [dates[0], '売上金額', '売上件数'].map(name => header.indexOf(name));
  if (dates.length !== 1 || [dateCol, revenueCol, orderCol].includes(-1)) throw Error('missing_columns');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/.test(sourceAt)
      || !Number.isFinite(Date.parse(sourceAt))) throw Error('invalid_source_timestamp');

  function integer(value: string): number {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) throw Error('missing_or_invalid_amount');
    const number = Number(value.replaceAll(',', ''));
    if (!Number.isSafeInteger(number)) throw Error('invalid_amount');
    return number;
  }
  const seen = new Set<string>();
  const rows = body.map(fields => {
    if (fields.length !== header.length) throw Error('invalid_csv_row');
    const date = fields[dateCol].replaceAll('/', '-');
    if (seen.has(date)) throw Error('duplicate_date');
    seen.add(date);
    return { date, revenue: integer(fields[revenueCol]), orders: integer(fields[orderCol]), sourceAt };
  });
  // Take a complete 60-day export on every import, so past corrections are
  // applied atomically without losing earlier rows or inventing zero days.
  const last = Date.parse(closedDates(now).at(-1)!);
  if (rows.length !== 60 || Array.from({ length: 60 }, (_, i) =>
    new Date(last - i * dayMs).toISOString().slice(0, 10)).some(date => !seen.has(date))) {
    throw Error('incomplete_60_day_export');
  }
  return { source:'rakuten-rms', shop:'IWISS TOOLS', timezone:'Asia/Tokyo',
    definitionId:RKARTE_DEFINITION, fetchedAt:sourceAt, complete:true, rows };
}

async function main() {
  const [csvPath, sourceAt] = process.argv.slice(2);
  const destination = process.env.DASHBOARD_SALES_SNAPSHOT_PATH;
  if (process.argv.length !== 4 || process.env.DASHBOARD_SALES_DEFINITION_ID !== RKARTE_DEFINITION
      || !destination || !isAbsolute(destination) || await realpath(dirname(destination)) !== dirname(destination)) {
    throw Error('invalid_import_configuration');
  }
  const input = await open(csvPath, 'r');
  try {
    const stats = await input.stat();
    if (!stats.isFile() || stats.size > maxBytes) throw Error('invalid_csv_file');
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await input.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== stats.size) throw Error('unstable_csv_file');
    await publishDashboardSalesAggregate(rkarteSnapshot(buffer.subarray(0, length), sourceAt), destination, RKARTE_DEFINITION);
  } finally { await input.close(); }
  console.log('rkarte_snapshot_published');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => { console.error('rkarte_import_failed'); process.exitCode = 1; });
}
