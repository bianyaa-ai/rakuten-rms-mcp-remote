import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILES, report } from './helpers/rpp-fixtures.js';
import { buildApp } from '../src/app.js';
import { resetOAuthStoreForTests } from '../src/oauth.js';
import { analyzeRppCsv } from '../src/rpp/analyze.js';
import { parseCsv, parseNumber } from '../src/rpp/csv.js';
import { SNAPSHOT_TOOL_NAMES } from '../src/rpp/snapshot-tools.js';
import { RPP_PLANNED_WRITE_TOOLS, RPP_TOOL_NAMES } from '../src/rpp/index.js';

const KEY = 'static-key-rpp';
const realFetch = globalThis.fetch;

type RpcResult = {
  tools?: { name: string; annotations?: Record<string, unknown> }[];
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

const CSV = [
  'campaign,item,keyword,impressions,clicks,cost,orders,sales,itemViews,cpcBid',
  'c1,itemA,shoes,1000,50,5000,5,40000,60,100',
  'c1,itemA,boots,500,30,3000,0,0,30,120',
  'c1,itemB,shoes,200,10,500,0,0,12,50',
  'c2,itemA,shoes,300,20,2000,1,3000,25,90',
].join('\n');

describe('csv helpers', () => {
  it('parses quotes, escaped quotes, CRLF and BOM', () => {
    expect(parseCsv('\ufeffa,b\r\n"x,1","he said ""hi"""\r\n\r\n')).toEqual([
      ['a', 'b'],
      ['x,1', 'he said "hi"'],
    ]);
  });
  it('rejects unterminated quotes', () => {
    expect(() => parseCsv('a,b\n"x,1')).toThrow();
  });
  it('parses yen, commas, full-width digits and percents', () => {
    expect(parseNumber('¥1,234')).toBe(1234);
    expect(parseNumber('１２３')).toBe(123);
    expect(parseNumber('12.5%')).toBe(12.5);
    expect(parseNumber('-')).toBeNull();
    expect(parseNumber('abc')).toBeNull();
  });
});

describe('analyzeRppCsv', () => {
  it('aggregates by item with ROAS, CVR, CPC and flags', () => {
    const r = analyzeRppCsv({ csvText: CSV, groupBy: 'item', targetRoasPercent: 500 });
    expect(r.ok).toBe(true);
    expect(r.rakutenApiCalled).toBe(false);
    expect(r.rowCount).toBe(4);
    expect(r.totals).toMatchObject({ clicks: 110, cost: 10500, orders: 6, sales: 43000 });
    const a = r.groups.find((g) => g.key === 'itemA')!;
    expect(a).toMatchObject({ clicks: 100, cost: 10000, orders: 6, sales: 43000, maxCpcBid: 120 });
    expect(a.roasPercent).toBe(430);
    expect(a.cvr).toBe(0.06);
    expect(a.avgCpc).toBe(100);
    expect(a.itemViewCvr).toBeCloseTo(6 / 115, 4);
    expect(a.flags).toEqual(['LOW_ROAS']);
    expect(r.groups[0].key).toBe('itemA'); // sorted by cost desc
  });

  it('flags zero-order waste per keyword and scale candidates', () => {
    const r = analyzeRppCsv({
      csvText: CSV,
      groupBy: 'keyword',
      targetRoasPercent: 300,
      minClicks: 20,
      wasteCostThreshold: 1000,
    });
    expect(r.groups.find((g) => g.key === 'boots')!.flags).toContain('NO_CONVERSION_WASTE');
    // shoes: cost 7500, sales 43000 => 573% >= 450 and 6 orders
    expect(r.groups.find((g) => g.key === 'shoes')!.flags).toEqual(['SCALE_CANDIDATE']);
  });

  it('maps arbitrary headers via columnMap and skips bad rows', () => {
    const csv = ['キャンペーン,クリック数,実績額,注文,売上', 'A,10,"¥1,000",1,"¥5,000"', 'B,x,100,0,0', ',1,1,0,0'].join(
      '\n',
    );
    const r = analyzeRppCsv({
      csvText: csv,
      groupBy: 'campaign',
      columnMap: { campaign: 'キャンペーン', clicks: 'クリック数', cost: '実績額', orders: '注文', sales: '売上' },
    });
    expect(r.ok).toBe(true);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({ key: 'A', cost: 1000, roasPercent: 500 });
    expect(r.skippedRows.map((s) => s.line)).toEqual([3, 4]);
  });

  it('reports missing required columns instead of guessing', () => {
    const r = analyzeRppCsv({ csvText: '広告費,クリック\n1,2', groupBy: 'item' });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toContain('cost');
    expect(r.errors.join('\n')).toContain('item');
  });

  it('leaves unavailable metrics null rather than zero', () => {
    const r = analyzeRppCsv({ csvText: 'item,clicks,cost\na,10,100', groupBy: 'item' });
    expect(r.groups[0]).toMatchObject({ orders: null, sales: null, cvr: null, roas: null, flags: [] });
  });
});

describe('RPP tools on /mcp', () => {
  beforeEach(() => {
    resetOAuthStoreForTests();
    process.env.RMS_MCP_OAUTH_PASSCODE = 'test-pass-123';
    process.env.RMS_MCP_API_KEY = KEY;
    process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const guardFetch = () => {
    const spy = vi.fn(async () => {
      throw new Error('network must not be used');
    });
    vi.stubGlobal('fetch', spy);
    return spy;
  };

  it('tools/list marks analytics read-only and the capture queue non-destructive', async () => {
    await withServer(async (rpc) => {
      const tools = (await rpc('tools/list')).tools ?? [];
      const names = tools.map((t) => t.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toContain('rms_health');
      expect(names).toContain('contents_health');
      for (const n of [...RPP_TOOL_NAMES, ...SNAPSHOT_TOOL_NAMES]) {
        expect(names).toContain(n);
        expect(tools.find((t) => t.name === n)!.annotations).toMatchObject({
          readOnlyHint: n !== 'rpp_refresh_weekly_data',
          destructiveHint: false,
        });
      }
      for (const n of RPP_PLANNED_WRITE_TOOLS) expect(names).not.toContain(n);
      expect(names.filter((n) => n.startsWith('rpp_')).sort()).toEqual([...RPP_TOOL_NAMES, ...SNAPSHOT_TOOL_NAMES].sort());
    });
  });

  it('snapshot MCP reports disabled without contacting Rakuten', async () => {
    vi.stubEnv('RPP_SNAPSHOT_ENABLED', '0');
    try {
      await withServer(async (rpc) => {
        const spy = guardFetch();
        const res = await rpc('tools/call', { name: 'rpp_data_status', arguments: {} });
        expect(JSON.parse(res.content![0].text)).toEqual({ ok:false, reason:'disabled' });
        expect(spy).not.toHaveBeenCalled();
      });
    } finally { vi.unstubAllEnvs(); }
  });

  it('runs period comparison through authenticated MCP', async () => {
    const currentCsv = report('item');
    const previousCsv = report('item', '2026-10-04 - 2026-10-31')
      .replace('2026年11月01日～2026年11月28日', '2026年10月04日～2026年10月31日');
    await withServer(async (rpc) => {
      const response = await rpc('tools/call', {
        name: 'rpp_report_compare', arguments: { currentCsv, previousCsv, groupBy: 'item' }
      });
      expect(response.isError).toBeUndefined();
      expect(JSON.parse(response.content![0].text)).toMatchObject({
        ok: true, current: { attributionComplete: false }, totalsDelta: { cost: 0 }
      });
    });
  });

  it('combines stock and sales by exact product ID in an authenticated advice call', async () => {
    await withServer(async (rpc) => {
      const argumentsForAdvice = {
        csvText: report('item'), targetRoasPercent: 400,
        inventory: [{ productId: 'a1', availableUnits: 3, unitsSold: 30, salesDays: 30 }]
      };
      const response = await rpc('tools/call', { name: 'rpp_advertising_advice', arguments: argumentsForAdvice });
      expect(response.isError).toBeUndefined();
      expect(JSON.parse(response.content![0].text)).toMatchObject({
        attributionComplete: false,
        items: [{ productId: 'a1', stockDays: 3, recommendation: 'hold_increase_low_stock' }]
      });
      const absent = await rpc('tools/call', {
        name: 'rpp_advertising_advice', arguments: { ...argumentsForAdvice, inventory: [] }
      });
      expect(JSON.parse(absent.content![0].text)).toMatchObject({
        items: [{ availableUnits: null, stockDays: null, recommendation: 'wait_for_attribution' }]
      });
    });
  });

  it('verifies observed CPC and exclusions without assuming missing CPC is blank', async () => {
    await withServer(async (rpc) => {
      const response = await rpc('tools/call', {
        name: 'rpp_verify_readback',
        arguments: {
          itemSettingsCsv: FILES.item_settings, keywordSettingsCsv: FILES.keyword_settings,
          exclusionListCsv: FILES.exclusion_list,
          checks: [
            { type: 'item_cpc', productId: 'a1', expected: 22 },
            { type: 'keyword_cpc', productId: 'a1', keyword: 'シューズ', expected: 45 },
            { type: 'exclusion', productId: 'a1', expected: false },
            { type: 'item_cpc', productId: 'absent', expected: null }
          ]
        }
      });
      expect(response.isError).toBeUndefined();
      expect(JSON.parse(response.content![0].text)).toMatchObject({
        allMatched: false, results: [
          { status: 'matched', observed: 22 }, { status: 'mismatch', observed: 40 },
          { status: 'matched', observed: false }, { status: 'unconfirmed' }
        ]
      });
    });
  });

  it('rpp_capabilities makes no network call and marks APIs unverified', async () => {
    await withServer(async (rpc) => {
      const fetchSpy = guardFetch();
      const res = await rpc('tools/call', { name: 'rpp_capabilities', arguments: {} });
      const j = JSON.parse(res.content?.[0]?.text ?? '{}');
      expect(j.writesEnabled).toBe(false);
      expect(j.rakutenApiCalled).toBe(false);
      expect(j.capabilities.every((c: { officialPublicApi: string }) => c.officialPublicApi === 'unverified')).toBe(true);
      expect(j.plannedWriteToolsPendingApiVerification).toEqual([...RPP_PLANNED_WRITE_TOOLS]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  const call = async (
    rpc: (m: string, p?: unknown) => Promise<RpcResult>,
    args: Record<string, unknown>,
  ) => rpc('tools/call', { name: 'rpp_csv_analyze', arguments: args });
  const body = (r: RpcResult) => r.content?.[0]?.text ?? '';

  it('tools/list publishes columnMap as an optional object with no required keys', async () => {
    await withServer(async (rpc) => {
      const tool = ((await rpc('tools/list')) as unknown as {
        tools: { name: string; inputSchema: Record<string, any> }[];
      }).tools.find((t) => t.name === 'rpp_csv_analyze')!;
      expect(tool.inputSchema.required).toEqual(['csvText', 'groupBy']);
      const cm = tool.inputSchema.properties.columnMap;
      expect(Object.keys(cm.properties).sort()).toEqual(
        ['campaign', 'item', 'keyword', 'impressions', 'clicks', 'cost', 'orders', 'sales', 'itemViews', 'cpcBid'].sort(),
      );
      expect(cm.required ?? []).toEqual([]);
      expect(cm.additionalProperties).toBe(false);
    });
  });

  it('tools/call accepts a partial columnMap (keyword, clicks, cost, orders, sales only)', async () => {
    await withServer(async (rpc) => {
      const fetchSpy = guardFetch();
      const res = await call(rpc, {
        csvText: 'キーワード,クリック数,実績額,注文,売上\nshoes,30,"¥3,000",2,"¥15,000"',
        groupBy: 'keyword',
        targetRoasPercent: 400,
        columnMap: { keyword: 'キーワード', clicks: 'クリック数', cost: '実績額', orders: '注文', sales: '売上' },
      });
      expect(res.isError).toBeUndefined();
      const j = JSON.parse(body(res));
      expect(j.ok).toBe(true);
      expect(j.groups[0]).toMatchObject({ key: 'shoes', cost: 3000, roasPercent: 500, orders: 2 });
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  it('tools/call accepts the minimal 3-key map and an empty map', async () => {
    await withServer(async (rpc) => {
      const csv = 'w,c,y\nshoes,10,100';
      const min = await call(rpc, {
        csvText: csv,
        groupBy: 'keyword',
        columnMap: { keyword: 'w', clicks: 'c', cost: 'y' },
      });
      expect(min.isError).toBeUndefined();
      expect(JSON.parse(body(min)).groups[0]).toMatchObject({ key: 'shoes', clicks: 10, cost: 100 });
      const empty = await call(rpc, { csvText: 'keyword,clicks,cost\nshoes,10,100', groupBy: 'keyword', columnMap: {} });
      expect(empty.isError).toBeUndefined();
    });
  });

  it('tools/call works with columnMap omitted and English standard headers', async () => {
    await withServer(async (rpc) => {
      const fetchSpy = guardFetch();
      const res = await call(rpc, {
        csvText: 'keyword,clicks,cost,orders,sales\nshoes,30,3000,2,15000',
        groupBy: 'keyword',
      });
      expect(res.isError).toBeUndefined();
      expect(JSON.parse(body(res)).columnsUsed).toEqual({
        keyword: 'keyword', clicks: 'clicks', cost: 'cost', orders: 'orders', sales: 'sales',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  it('tools/call rejects unknown columnMap keys, empty/oversized values and non-string values', async () => {
    await withServer(async (rpc) => {
      const csv = 'keyword,clicks,cost\nshoes,10,100';
      for (const columnMap of [
        { bogus: 'x' },
        { __proto__x: 'x' },
        { keyword: '' },
        { keyword: '   ' },
        { keyword: 'x'.repeat(201) },
        { keyword: 5 },
        { keyword: ['a'] },
      ]) {
        const res = await call(rpc, { csvText: csv, groupBy: 'keyword', columnMap });
        expect(res.isError, JSON.stringify(columnMap)).toBe(true);
        expect(body(res)).toContain('columnMap');
      }
      const bad = await call(rpc, { csvText: csv, groupBy: 'bogus' });
      expect(bad.isError).toBe(true);
    });
  });

  it('tools/call names the missing grouping, clicks and cost columns clearly', async () => {
    await withServer(async (rpc) => {
      const noGroup = await call(rpc, { csvText: 'w,clicks,cost\na,1,1', groupBy: 'keyword' });
      expect(noGroup.isError).toBe(true);
      expect(body(noGroup)).toContain('"keyword"');
      expect(body(noGroup)).toContain('columnMap');
      const mapped = await call(rpc, {
        csvText: 'w,x,y\na,1,1',
        groupBy: 'keyword',
        columnMap: { keyword: 'nope', cost: 'cst' },
      });
      expect(mapped.isError).toBe(true);
      const errors = (JSON.parse(body(mapped)) as { errors: string[] }).errors;
      expect(errors).toHaveLength(3);
      expect(errors[0]).toContain('"nope"');
      expect(errors.some((e) => e.includes('"cost"') && e.includes('"cst"'))).toBe(true);
      expect(errors.some((e) => e.includes('"clicks"'))).toBe(true);
    });
  });

  it('rpp_csv_analyze works end to end with no network access', async () => {
    process.env.RMS_SERVICE_SECRET = 'sekret-rpp';
    process.env.RMS_LICENSE_KEY = 'license-rpp';
    await withServer(async (rpc) => {
      const fetchSpy = guardFetch();
      const res = await rpc('tools/call', {
        name: 'rpp_csv_analyze',
        arguments: { csvText: CSV, groupBy: 'campaign', targetRoasPercent: 400 },
      });
      expect(res.isError).toBeUndefined();
      const text = res.content?.[0]?.text ?? '';
      const j = JSON.parse(text);
      expect(j).toMatchObject({ ok: true, readOnly: true, rakutenApiCalled: false, groupCount: 2 });
      expect(text).not.toContain('sekret-rpp');
      expect(fetchSpy).not.toHaveBeenCalled();

      const bad = await rpc('tools/call', {
        name: 'rpp_csv_analyze',
        arguments: { csvText: 'a,b\n1,2', groupBy: 'item' },
      });
      expect(bad.isError).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
    delete process.env.RMS_SERVICE_SECRET;
    delete process.env.RMS_LICENSE_KEY;
  });
});
