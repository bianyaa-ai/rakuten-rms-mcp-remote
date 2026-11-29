import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { resetOAuthStoreForTests } from '../src/oauth.js';
import { analyzeRppCsv } from '../src/rpp/analyze.js';
import { parseCsvWithLines } from '../src/rpp/csv.js';

// All fixtures are synthetic. No real store data, no network.
const COMMON_HEAD = ['コントロールカラム', '日付', '商品ページURL', '商品管理番号', '商品名'];
const METRIC_HEAD = [
  'CTR(%)',
  'クリック数(合計)',
  '実績額(合計)',
  'CPC実績(合計)',
  'クリック数(新規)',
  '実績額(新規)',
  'CPC実績(新規)',
  'クリック数(既存)',
  '実績額(既存)',
  'CPC実績(既存)',
  '売上金額(合計12時間)',
  '売上件数(合計12時間)',
  'CVR(合計12時間)(%)',
  'ROAS(合計12時間)(%)',
  '注文獲得単価(合計12時間)',
  '売上金額(合計720時間)',
  '売上件数(合計720時間)',
  'CVR(合計720時間)(%)',
  'ROAS(合計720時間)(%)',
  '注文獲得単価(合計720時間)',
];
const ITEM_HEAD = [...COMMON_HEAD, '入札単価', '商品CPC', ...METRIC_HEAD];
const KEYWORD_HEAD = [
  ...COMMON_HEAD,
  'キーワード',
  '一括キーワード運用機能',
  '目安CPC',
  'キーワードCPC',
  ...METRIC_HEAD,
];
const PERIOD = '2026年11月01日～2026年11月28日';

const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
const line = (cells: string[]) => cells.map(q).join(',');

function preamble(unit: string, period = '全期間で集計 2026-11-01 - 2026-11-28') {
  return [
    q('実行日時: 2026-11-29 09:01:14'),
    '',
    q('検索条件'),
    q(`集計単位: ${unit}`),
    q(`集計期間: ${period}`),
    q('■■■■■商品・キーワードCPCを設定される際にはここから上は行ごと削除してください■■■■■'),
  ];
}

type Row = Record<string, string>;
const mkRow = (head: string[], r: Row, date = PERIOD) =>
  line(head.map((h) => (h === '日付' ? date : (r[h] ?? ''))));

/** Metrics given as clicks/cost plus sales/orders per window. Blank string = blank cell. */
function metrics(m: {
  clicks: string;
  cost: string;
  s720?: string;
  o720?: string;
  s12?: string;
  o12?: string;
  ctr?: string;
  newClicks?: string;
  newCost?: string;
  exClicks?: string;
  exCost?: string;
}): Row {
  return {
    'CTR(%)': m.ctr ?? '',
    'クリック数(合計)': m.clicks,
    '実績額(合計)': m.cost,
    'クリック数(新規)': m.newClicks ?? m.clicks,
    '実績額(新規)': m.newCost ?? m.cost,
    'クリック数(既存)': m.exClicks ?? '0',
    '実績額(既存)': m.exCost ?? '0',
    '売上金額(合計720時間)': m.s720 ?? '',
    '売上件数(合計720時間)': m.o720 ?? '',
    '売上金額(合計12時間)': m.s12 ?? '',
    '売上件数(合計12時間)': m.o12 ?? '',
  };
}

const itemRow = (id: string, name: string, m: Row, extra: Row = {}, date?: string) =>
  mkRow(ITEM_HEAD, { 商品ページURL: `https://item.example/${id}`, 商品管理番号: id, 商品名: name, ...m, ...extra }, date);
const kwRow = (id: string, kw: string, m: Row, extra: Row = {}, date?: string) =>
  mkRow(KEYWORD_HEAD, { 商品ページURL: `https://item.example/${id}`, 商品管理番号: id, 商品名: `name-${id}`, キーワード: kw, ...m, ...extra }, date);

const ITEM_ROWS = [
  itemRow(
    'item-a',
    '商品A',
    metrics({ clicks: '100', cost: '10000', s720: '60000', o720: '5', s12: '30000', o12: '3', ctr: '1.23', newClicks: '60', newCost: '6000', exClicks: '40', exCost: '4000' }),
    { 入札単価: '80' },
  ),
  itemRow('item-b', '商品B', metrics({ clicks: '50', cost: '5000', s720: '0', o720: '0', s12: '0', o12: '0' })),
];
const itemCsv = (rows = ITEM_ROWS, unit = '商品別', eol = '\n') =>
  [...preamble(unit), line(ITEM_HEAD), ...rows].join(eol) + eol;

const KW_ROWS = [
  kwRow('item-a', 'shoes', metrics({ clicks: '40', cost: '4000', s720: '24000', o720: '2', s12: '12000', o12: '1' }), {
    目安CPC: '120',
    一括キーワード運用機能: 'ON',
  }),
  kwRow('item-b', 'shoes', metrics({ clicks: '30', cost: '3000', s720: '0', o720: '0', s12: '0', o12: '0' }), {
    目安CPC: '90',
    一括キーワード運用機能: 'OFF',
  }),
  kwRow('item-a', 'boots', metrics({ clicks: '20', cost: '2000', s720: '10000', o720: '1', s12: '0', o12: '0' }), { 目安CPC: '70' }),
];
const kwCsv = (rows = KW_ROWS, eol = '\n') =>
  [...preamble('キーワード'), line(KEYWORD_HEAD), ...rows].join(eol) + eol;

describe('native RPP report CSV (synthetic)', () => {
  it('auto-detects an item report behind the 6-line preamble, with period provenance', () => {
    const r = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item' });
    expect(r.ok).toBe(true);
    expect(r.rakutenApiCalled).toBe(false);
    expect(r.report).toMatchObject({
      format: 'rpp_native',
      reportType: 'item',
      executedAt: '2026-11-29 09:01:14',
      aggregationUnitLabel: '商品別',
      periodLabel: '全期間で集計 2026-11-01 - 2026-11-28',
      preamblePeriod: { start: '2026-11-01', end: '2026-11-28' },
      headerLine: 7, // physical line: the blank preamble line is counted
      periodGranularity: 'period',
    });
    expect(r.report?.dataPeriods).toEqual([{ label: PERIOD, start: '2026-11-01', end: '2026-11-28' }]);
    expect(r.warnings).toEqual([]);
    expect(r.rowCount).toBe(2);
  });

  it('defaults to the 720h window and labels it', () => {
    const r = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item' });
    expect(r.attribution).toMatchObject({
      requested: '720',
      defaultWindowHours: 720,
      primaryWindowHours: 720,
      secondaryWindowHours: null,
    });
    const a = r.groups.find((g) => g.key === 'item-a')!;
    expect(a).toMatchObject({
      windowHours: 720,
      orders: 5,
      sales: 60000,
      roasPercent: 600,
      cvr: 0.05,
      avgCpc: 100,
      itemName: '商品A',
      reportedCtrPercent: 1.23,
      maxCpcBid: null,
    });
    expect(a.secondaryWindow).toBeUndefined();
    // Totals are recomputed from counts, never summed from percent columns.
    expect(r.totals).toMatchObject({ clicks: 150, cost: 15000, orders: 5, sales: 60000, roasPercent: 400, windowHours: 720 });
    expect(r.totals?.scope).toContain('never add to another report');
  });

  it('12h window selects the 12h columns only', () => {
    const r = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item', attributionWindow: '12' });
    expect(r.attribution).toMatchObject({ requested: '12', primaryWindowHours: 12, secondaryWindowHours: null });
    expect(r.groups.find((g) => g.key === 'item-a')).toMatchObject({ windowHours: 12, orders: 3, sales: 30000, roasPercent: 300 });
  });

  it('both windows are reported side by side and never added together', () => {
    const r = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item', attributionWindow: 'both', targetRoasPercent: 500 });
    const a = r.groups.find((g) => g.key === 'item-a')!;
    expect(a).toMatchObject({ windowHours: 720, orders: 5, sales: 60000 });
    expect(a.secondaryWindow).toMatchObject({ windowHours: 12, orders: 3, sales: 30000, roasPercent: 300 });
    expect(r.totals).toMatchObject({ orders: 5, sales: 60000 });
    expect(r.totals?.secondaryWindow).toMatchObject({ orders: 3, sales: 30000 });
    expect(r.attribution).toMatchObject({ primaryWindowHours: 720, secondaryWindowHours: 12 });
    // flags are judged on the primary (720h) window only: 600% >= 500%
    expect(a.flags).toEqual([]);
  });

  it('keeps configured, suggested and unit bids distinct; blank is not zero', () => {
    const item = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item' });
    const a = item.groups.find((g) => g.key === 'item-a')!;
    expect(a.bids?.configuredCpc).toEqual({ columnName: '商品CPC', rowsWithValue: 0, rowsBlank: 1, min: null, max: null });
    expect(a.bids?.bidUnitPrice).toMatchObject({ columnName: '入札単価', rowsWithValue: 1, min: 80, max: 80 });
    expect(a.bids?.suggestedCpc).toBeNull(); // no 目安CPC column in an item report
    expect(a.avgCpc).toBe(100); // observed, unrelated to 入札単価
    expect(item.bidSemantics?.configuredCpc).toContain('空欄');

    const kw = analyzeRppCsv({ csvText: kwCsv(), groupBy: 'item_keyword' });
    const s = kw.groups.find((g) => g.itemKey === 'item-a' && g.keyword === 'shoes')!;
    expect(s.bids?.configuredCpc).toMatchObject({ columnName: 'キーワードCPC', rowsWithValue: 0, rowsBlank: 1, min: null });
    expect(s.bids?.suggestedCpc).toMatchObject({ columnName: '目安CPC', min: 120, max: 120 });
    expect(s.avgCpc).toBe(100); // 4000 / 40, observed; suggested 120 is not used
    expect(s.bids?.bidUnitPrice).toBeNull();
  });

  it('keyword aggregate and per-item keyword grouping both work on a keyword report', () => {
    const agg = analyzeRppCsv({ csvText: kwCsv(), groupBy: 'keyword' });
    expect(agg.report?.reportType).toBe('keyword');
    const shoes = agg.groups.find((g) => g.keyword === 'shoes')!;
    expect(shoes).toMatchObject({ rows: 2, clicks: 70, cost: 7000, orders: 2, sales: 24000, distinctItems: 2 });
    expect(shoes.bids?.suggestedCpc).toMatchObject({ rowsWithValue: 2, min: 90, max: 120 });
    expect(shoes.bulkKeywordFeatureValues).toEqual(['OFF', 'ON']);
    expect(agg.groupCount).toBe(2);

    const pairs = analyzeRppCsv({ csvText: kwCsv(), groupBy: 'item_keyword' });
    expect(pairs.groupCount).toBe(3);
    expect(pairs.groups.map((g) => [g.itemKey, g.keyword, g.cost])).toEqual([
      ['item-a', 'shoes', 4000],
      ['item-b', 'shoes', 3000],
      ['item-a', 'boots', 2000],
    ]);
    // the same keyword on two items stays two decisions
    expect(pairs.groups.filter((g) => g.keyword === 'shoes')).toHaveLength(2);
    expect(pairs.totals).toMatchObject({ clicks: 90, cost: 9000 });
  });

  it('rolls a keyword report up to items with a scope warning', () => {
    const r = analyzeRppCsv({ csvText: kwCsv(), groupBy: 'item' });
    expect(r.ok).toBe(true);
    expect(r.groups.find((g) => g.key === 'item-a')).toMatchObject({ cost: 6000, distinctKeywords: 2 });
    expect(r.warnings.map((w) => w.code)).toContain('KEYWORD_REPORT_ITEM_ROLLUP');
  });

  it('rejects keyword grouping on an item report and campaign grouping on native', () => {
    for (const groupBy of ['keyword', 'item_keyword', 'campaign'] as const) {
      const r = analyzeRppCsv({ csvText: itemCsv(), groupBy });
      expect(r.ok, groupBy).toBe(false);
      expect(r.errors.join('\n')).toContain(groupBy);
    }
  });

  it('impressions are absent: aggregate CTR is null, row CTR only echoed for single-row groups', () => {
    const r = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item' });
    expect(r.totals).toMatchObject({ impressions: null, ctr: null });
    expect(r.groups.every((g) => g.impressions === null && g.ctr === null)).toBe(true);
    expect(r.notes.join('\n')).toContain('集計CTRは算出できません');
    // two rows in one group: no reported CTR
    const two = analyzeRppCsv({
      csvText: itemCsv([
        itemRow('item-a', '商品A', metrics({ clicks: '10', cost: '100', ctr: '1.0' }), {}, '2026年11月01日'),
        itemRow('item-a', '商品A', metrics({ clicks: '10', cost: '100', ctr: '2.0' }), {}, '2026年11月02日'),
      ]),
      groupBy: 'item',
    });
    expect(two.groups[0]).toMatchObject({ rows: 2, ctr: null, reportedCtrPercent: null });
    expect(two.report?.periodGranularity).toBe('daily');
  });

  it('blank sales/orders are null (not zero) and never trigger waste flags; explicit 0 does', () => {
    const csv = itemCsv([
      itemRow('blank', 'B', metrics({ clicks: '50', cost: '5000' })),
      itemRow('zero', 'Z', metrics({ clicks: '50', cost: '5000', s720: '0', o720: '0' })),
    ]);
    const r = analyzeRppCsv({ csvText: csv, groupBy: 'item', targetRoasPercent: 300 });
    const blank = r.groups.find((g) => g.key === 'blank')!;
    const zero = r.groups.find((g) => g.key === 'zero')!;
    expect(blank).toMatchObject({ orders: null, sales: null, cvr: null, roas: null, roasPercent: null });
    expect(blank.flags).toEqual([]);
    expect(zero).toMatchObject({ orders: 0, sales: 0, cvr: 0, roasPercent: 0 });
    expect(zero.flags).toEqual(['NO_CONVERSION_WASTE', 'LOW_ROAS']);
    // Totals mix blank and zero rows: the sum is flagged incomplete, ratios withheld.
    expect(r.totals).toMatchObject({ orders: 0, roas: null, cvr: null });
    expect(r.totals?.partialMetrics).toEqual(['orders', 'sales']);
    expect(r.warnings.map((w) => w.code)).toContain('PARTIAL_METRICS');
  });

  it('refuses duplicate rows instead of double counting', () => {
    const dupe = itemRow('item-a', '商品A', metrics({ clicks: '10', cost: '100' }));
    const r = analyzeRppCsv({ csvText: itemCsv([dupe, dupe]), groupBy: 'item' });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toContain('重複');
    expect(r.groups).toEqual([]);
    const kw = analyzeRppCsv({
      csvText: kwCsv([kwRow('i', 'k', metrics({ clicks: '1', cost: '1' })), kwRow('i', 'k', metrics({ clicks: '1', cost: '1' }))]),
      groupBy: 'item_keyword',
    });
    expect(kw.ok).toBe(false);
  });

  it('refuses concatenated reports (second preamble or header in the body)', () => {
    const second = [...preamble('商品別'), line(ITEM_HEAD), ITEM_ROWS[0]].join('\n');
    const r = analyzeRppCsv({ csvText: `${itemCsv()}${second}\n`, groupBy: 'item' });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toContain('再出現');
    // physical line numbers are reported (preamble 6 + header 1 + 2 rows => next block starts at line 10)
    expect(r.errors.join('\n')).toContain('10');
    const headerOnly = analyzeRppCsv({ csvText: `${itemCsv()}${line(ITEM_HEAD)}\n${ITEM_ROWS[0]}\n`, groupBy: 'item' });
    expect(headerOnly.ok).toBe(false);
  });

  it('refuses a preamble that disagrees with the column layout', () => {
    const r = analyzeRppCsv({ csvText: itemCsv(ITEM_ROWS, 'キーワード'), groupBy: 'item' });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toContain('一致しません');
  });

  it('refuses overlapping date ranges and warns on period/preamble mismatch', () => {
    const rows = [
      itemRow('item-a', 'A', metrics({ clicks: '10', cost: '100' }), {}, '2026年11月01日～2026年11月15日'),
      itemRow('item-b', 'B', metrics({ clicks: '10', cost: '100' }), {}, '2026年11月10日～2026年11月28日'),
    ];
    const overlap = analyzeRppCsv({ csvText: itemCsv(rows), groupBy: 'item' });
    expect(overlap.ok).toBe(false);
    expect(overlap.errors.join('\n')).toContain('重なる');

    const shifted = analyzeRppCsv({
      csvText: itemCsv([itemRow('item-a', 'A', metrics({ clicks: '10', cost: '100' }), {}, '2026年10月01日～2026年10月31日')]),
      groupBy: 'item',
    });
    expect(shifted.ok).toBe(true);
    expect(shifted.warnings.map((w) => w.code)).toContain('PERIOD_MISMATCH');
  });

  it('warns when 合計 differs from 新規+既存', () => {
    const r = analyzeRppCsv({
      csvText: itemCsv([itemRow('x', 'X', metrics({ clicks: '10', cost: '100', newClicks: '3', newCost: '30', exClicks: '3', exCost: '30' }))]),
      groupBy: 'item',
    });
    expect(r.ok).toBe(true);
    expect(r.warnings.map((w) => w.code)).toContain('TOTAL_SPLIT_MISMATCH');
  });

  it('works with CRLF, a BOM, and records control-column values without interpreting them', () => {
    const csv = '\ufeff' + itemCsv([itemRow('item-a', 'A', metrics({ clicks: '10', cost: '100' }), { コントロールカラム: 'u' })], '商品別', '\r\n');
    const r = analyzeRppCsv({ csvText: csv, groupBy: 'item' });
    expect(r.ok).toBe(true);
    expect(r.report?.headerLine).toBe(7);
    expect(r.report?.controlColumnValues).toEqual(['u']);
  });

  it('skips rows without an item id or that look like a summary row, and says so', () => {
    const r = analyzeRppCsv({
      csvText: itemCsv([
        itemRow('item-a', 'A', metrics({ clicks: '10', cost: '100' })),
        mkRow(ITEM_HEAD, { 商品管理番号: '合計', ...metrics({ clicks: '10', cost: '100' }) }),
        mkRow(ITEM_HEAD, { 商品名: 'no id', ...metrics({ clicks: '1', cost: '1' }) }),
      ]),
      groupBy: 'item',
    });
    expect(r.rowCount).toBe(1);
    expect(r.skippedRows.map((s) => s.line)).toEqual([9, 10]);
    expect(r.totals).toMatchObject({ clicks: 10 });
  });

  it('flags undecodable text and missing window columns instead of guessing', () => {
    const garbled = analyzeRppCsv({ csvText: itemCsv().replace('商品A', '\uFFFD\uFFFD'), groupBy: 'item' });
    expect(garbled.warnings.map((w) => w.code)).toContain('ENCODING_SUSPECT');
    const noWindow = itemCsv().replace(/売上金額\(合計720時間\)/, 'x1').replace(/売上件数\(合計720時間\)/, 'x2');
    const r = analyzeRppCsv({ csvText: noWindow, groupBy: 'item' });
    expect(r.ok).toBe(true);
    expect(r.warnings.filter((w) => w.code === 'WINDOW_COLUMN_MISSING')).toHaveLength(2);
    expect(r.totals).toMatchObject({ orders: null, sales: null, roas: null });
  });

  it('keeps generic CSV support, ignores columnMap for native, and format=generic forces generic', () => {
    const generic = analyzeRppCsv({
      csvText: 'item,keyword,clicks,cost,orders,sales\na,k1,10,100,1,500\na,k2,10,100,0,0\nb,k1,10,100,0,0',
      groupBy: 'item_keyword',
    });
    expect(generic.ok).toBe(true);
    expect(generic.report?.format).toBe('generic');
    expect(generic.attribution).toBeNull();
    expect(generic.groupCount).toBe(3);
    const missing = analyzeRppCsv({ csvText: 'item,clicks,cost\na,1,1', groupBy: 'item_keyword' });
    expect(missing.ok).toBe(false);
    expect(missing.errors.join('\n')).toContain('"keyword"');

    const native = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item', columnMap: { item: 'x' } });
    expect(native.warnings.map((w) => w.code)).toContain('COLUMNMAP_IGNORED');
    const forced = analyzeRppCsv({ csvText: itemCsv(), groupBy: 'item', format: 'generic' });
    expect(forced.ok).toBe(false);
    const need = analyzeRppCsv({ csvText: 'a,b\n1,2', groupBy: 'item', format: 'rpp_native' });
    expect(need.ok).toBe(false);
    expect(need.errors.join('\n')).toContain('rpp_native');
  });

  it('parseCsvWithLines reports physical lines across blank lines and multi-line fields', () => {
    const { rows, lines } = parseCsvWithLines('a\n\n"b\nc",d\r\ne,f\n');
    expect(rows).toEqual([['a'], ['b\nc', 'd'], ['e', 'f']]);
    expect(lines).toEqual([1, 3, 5]);
  });
});

// ---------------- protocol level ----------------
const KEY = 'static-key-rpp-native';
const realFetch = globalThis.fetch;
type RpcResult = {
  tools?: { name: string; inputSchema?: Record<string, any> }[];
  isError?: boolean;
  content?: { type: string; text: string }[];
};

async function withServer<T>(fn: (rpc: (method: string, params?: unknown) => Promise<RpcResult>) => Promise<T>) {
  const server = buildApp().listen(0);
  const { port } = server.address() as { port: number };
  let id = 0;
  const rpc = async (method: string, params?: unknown): Promise<RpcResult> => {
    const r = await realFetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${KEY}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    expect(r.status).toBe(200);
    const text = await r.text();
    const json = text.trimStart().startsWith('{')
      ? text
      : (text.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
    const msg = JSON.parse(json) as { result?: RpcResult; error?: unknown };
    expect(msg.error).toBeUndefined();
    return msg.result as RpcResult;
  };
  try {
    return await fn(rpc);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('native RPP CSV over MCP', () => {
  beforeEach(() => {
    resetOAuthStoreForTests();
    process.env.RMS_MCP_OAUTH_PASSCODE = 'test-pass-123';
    process.env.RMS_MCP_API_KEY = KEY;
    process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tools/list publishes item_keyword, format and attributionWindow (default 720)', async () => {
    await withServer(async (rpc) => {
      const tool = (await rpc('tools/list')).tools!.find((t) => t.name === 'rpp_csv_analyze')!;
      const p = tool.inputSchema!.properties;
      expect([...p.groupBy.enum].sort()).toEqual(['campaign', 'item', 'item_keyword', 'keyword']);
      expect([...p.attributionWindow.enum].sort()).toEqual(['12', '720', 'both']);
      expect(p.attributionWindow.default).toBe('720');
      expect([...p.format.enum].sort()).toEqual(['auto', 'generic', 'rpp_native']);
      expect(p.format.default).toBe('auto');
      expect(tool.inputSchema!.required).toEqual(['csvText', 'groupBy']);
      expect(p.columnMap.required ?? []).toEqual([]);
    });
  });

  it('tools/call analyzes a native keyword report per item+keyword with no network call', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('network must not be used');
    });
    await withServer(async (rpc) => {
      vi.stubGlobal('fetch', fetchSpy);
      const res = await rpc('tools/call', {
        name: 'rpp_csv_analyze',
        arguments: { csvText: kwCsv(KW_ROWS, '\r\n'), groupBy: 'item_keyword', attributionWindow: 'both', targetRoasPercent: 400 },
      });
      expect(res.isError).toBeUndefined();
      const j = JSON.parse(res.content?.[0]?.text ?? '{}');
      expect(j).toMatchObject({
        ok: true,
        rakutenApiCalled: false,
        groupCount: 3,
        report: { format: 'rpp_native', reportType: 'keyword', aggregationUnitLabel: 'キーワード' },
        attribution: { primaryWindowHours: 720, secondaryWindowHours: 12 },
      });
      expect(j.groups[0]).toMatchObject({ itemKey: 'item-a', keyword: 'shoes', windowHours: 720 });
      expect(j.groups[0].secondaryWindow.windowHours).toBe(12);
      expect(j.groups[0].bids.configuredCpc.rowsBlank).toBe(1);

      const bad = await rpc('tools/call', {
        name: 'rpp_csv_analyze',
        arguments: { csvText: itemCsv(), groupBy: 'item', attributionWindow: '24' },
      });
      expect(bad.isError).toBe(true);
      const dup = await rpc('tools/call', {
        name: 'rpp_csv_analyze',
        arguments: { csvText: itemCsv([ITEM_ROWS[0], ITEM_ROWS[0]]), groupBy: 'item' },
      });
      expect(dup.isError).toBe(true);
      expect(dup.content?.[0]?.text).toContain('重複');
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
