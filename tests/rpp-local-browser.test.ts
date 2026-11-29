import { readdirSync, readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { encodeCp932 } from '../src/rpp/cp932.js';
import { classifyUrl } from '../local-tools/rpp-browser/guards.js';
import { verifyFile, KINDS, type Kind } from '../local-tools/rpp-browser/verify.js';
import { crc32, readZip } from '../local-tools/rpp-browser/zip.js';
import { runDownloadWorkflow, type BrowserAdapter, type Selectors, type WorkflowOptions } from '../local-tools/rpp-browser/workflow.js';

// Mock-only tests: no browser, no network, no live Rakuten interaction.

// ---------- synthetic files ----------
const PERIOD = { start: '2026-11-01', end: '2026-11-28' };
const METRICS = ['CTR(%)', 'クリック数(合計)', '実績額(合計)', 'CPC実績(合計)', '売上金額(合計720時間)', '売上件数(合計720時間)', '売上金額(合計12時間)', '売上件数(合計12時間)'];
const COMMON = ['コントロールカラム', '日付', '商品ページURL', '商品管理番号', '商品名'];
const q = (v: string) => `"${v}"`;
function report(kind: 'item' | 'keyword', period = '2026-11-01 - 2026-11-28') {
  const head = kind === 'item' ? [...COMMON, '入札単価', '商品CPC', ...METRICS] : [...COMMON, 'キーワード', '一括キーワード運用機能', '目安CPC', 'キーワードCPC', ...METRICS];
  const row = head.map((h) => q(h === '日付' ? '2026年11月01日～2026年11月28日' : h === '商品管理番号' ? 'a1' : h === 'キーワード' ? 'ｼｭｰｽﾞ' : h === 'クリック数(合計)' ? '10' : h === '実績額(合計)' ? '1000' : '')).join(',');
  return [q('実行日時: 2026-11-29 09:01:14'), '', q('検索条件'), q(`集計単位: ${kind === 'item' ? '商品別' : 'キーワード'}`), q(`集計期間: 全期間で集計 ${period}`), q('■■■■■ここから上は行ごと削除してください■■■■■'), head.map(q).join(','), row].join('\r\n') + '\r\n';
}
const FILES: Record<Kind, string> = {
  item_report: report('item'),
  keyword_report: report('keyword'),
  item_settings: 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,除外登録済み商品\r\n,a1,商品A,1000,https://i.example/a1,22,No\r\n',
  keyword_settings: 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,キーワード,キーワードCPC,目安CPC\r\n,a1,商品A,1000,https://i.example/a1,22,シューズ,40,55\r\n',
  exclusion_list: 'コントロールカラム,商品管理番号\r\n'
};
const cp932 = (s: string) => {
  const e = encodeCp932(s);
  if (!e.ok) throw new Error('fixture not encodable');
  return Buffer.from(e.bytes);
};

function makeZip(entries: { name: string; data: Buffer; method?: 0 | 8; flags?: number; badCrc?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const comp = method === 8 ? deflateRawSync(e.data) : e.data;
    const name = Buffer.from(e.name, 'utf8');
    const flags = 0x800 | (e.flags ?? 0);
    const crc = (crc32(e.data) ^ (e.badCrc ? 1 : 0)) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(e.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, comp);
    centrals.push(ch, name);
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const zipOf = (kind: Kind, text = FILES[kind]) => makeZip([{ name: `${kind}.csv`, data: cp932(text) }]);

// ---------- mock adapter ----------
const SELECTORS: Selectors = {
  shopName: '#shop',
  downloadHistoryRows: '.history tr',
  download: { item_report: '#d1', keyword_report: '#d2', item_settings: '#d3', keyword_settings: '#d4', exclusion_list: '#d5' }
};
interface MockCfg {
  shop?: string | null;
  history?: string[];
  bytes?: Partial<Record<Kind, Buffer>>;
  redirect?: Record<string, string>; // goto target -> actual url
  failDownload?: Kind;
  operatorYes?: boolean;
}
function mock(cfg: MockCfg = {}) {
  const sel = Object.fromEntries(Object.entries(SELECTORS.download).map(([k, v]) => [v, k])) as Record<string, Kind>;
  const calls = { goto: [] as string[], download: [] as string[], textOf: 0 };
  let url = 'about:blank';
  const adapter: BrowserAdapter = {
    currentUrl: async () => url,
    goto: async (u) => { calls.goto.push(u); url = cfg.redirect?.[u] ?? u; },
    textOf: async () => { calls.textOf++; return cfg.shop === undefined ? 'テスト店' : cfg.shop; },
    textsOf: async () => cfg.history ?? ['2026-11-29 09:00 商品別レポート', '2026-11-29 09:01 キーワード別レポート'],
    download: async (s) => {
      calls.download.push(s);
      const kind = sel[s];
      if (cfg.failDownload === kind) throw new Error('timeout');
      return { suggestedName: `${kind}.zip`, bytes: cfg.bytes?.[kind] ?? zipOf(kind) };
    },
    askOperator: async () => cfg.operatorYes ?? true
  };
  return { adapter, calls };
}
function opts(over: Partial<WorkflowOptions> = {}) {
  const saved: Record<string, string> = {};
  const o: WorkflowOptions = {
    expectedShop: 'テスト店',
    kinds: [...KINDS],
    expectations: { item_report: { period: PERIOD }, keyword_report: { period: PERIOD } },
    selectors: SELECTORS,
    termsConfirmed: true,
    save: async (kind, text) => { saved[kind] = text; return `mem://${kind}.csv`; },
    ...over
  };
  return { o, saved };
}

describe('URL guards', () => {
  it('accepts only https://ad.rms.rakuten.co.jp/rpp/...', () => {
    for (const p of ['reports', 'items', 'exclude', 'download', 'campaigns'])
      expect(classifyUrl(`https://ad.rms.rakuten.co.jp/rpp/${p}`)).toEqual({ ok: true, page: p });
    expect(classifyUrl('https://ad.rms.rakuten.co.jp/rpp/reports/?x=1')).toMatchObject({ ok: true });
    const bad: [string, string][] = [
      ['http://ad.rms.rakuten.co.jp/rpp/reports', 'wrong_origin'],
      ['https://ad.rms.rakuten.co.jp.evil.example/rpp/reports', 'wrong_origin'],
      ['https://evil.example/rpp/reports', 'wrong_origin'],
      ['https://user:pw@ad.rms.rakuten.co.jp/rpp/reports', 'wrong_origin'],
      ['https://ad.rms.rakuten.co.jp/other', 'unexpected_path'],
      ['https://grp01.id.rakuten.co.jp/rms/nid/login?token=SECRET', 'auth_challenge'],
      ['https://ad.rms.rakuten.co.jp/rpp/login', 'auth_challenge'],
      ['https://example.com/captcha', 'auth_challenge'],
      ['not a url', 'invalid_url']
    ];
    for (const [u, reason] of bad) expect(classifyUrl(u), u).toMatchObject({ ok: false, reason });
    expect(JSON.stringify(classifyUrl('https://grp01.id.rakuten.co.jp/rms/nid/login?token=SECRET'))).not.toContain('SECRET');
  });
});

describe('zip reader', () => {
  it('reads deflated and stored entries and verifies crc', () => {
    const z = makeZip([{ name: 'a.csv', data: Buffer.from('abc,def\n') }, { name: 'b.csv', data: Buffer.from('x'), method: 0 }]);
    expect(readZip(z).map((e) => [e.name, e.data.toString()])).toEqual([['a.csv', 'abc,def\n'], ['b.csv', 'x']]);
  });
  it('rejects traversal names, bad crc, encryption, too many entries and non-zips', () => {
    expect(() => readZip(makeZip([{ name: '../evil.csv', data: Buffer.from('x') }]))).toThrow(/危険/);
    expect(() => readZip(makeZip([{ name: '/abs.csv', data: Buffer.from('x') }]))).toThrow(/危険/);
    expect(() => readZip(makeZip([{ name: 'a.csv', data: Buffer.from('x'), badCrc: true }]))).toThrow(/整合性/);
    expect(() => readZip(makeZip([{ name: 'a.csv', data: Buffer.from('x'), flags: 1 }]))).toThrow(/暗号化/);
    expect(() => readZip(makeZip([{ name: 'a.csv', data: Buffer.from('x') }]), { maxEntries: 0, maxEntryBytes: 10 })).toThrow(/多すぎ/);
    expect(() => readZip(makeZip([{ name: 'a.csv', data: Buffer.from('x'.repeat(100)) }]), { maxEntries: 5, maxEntryBytes: 10 })).toThrow(/大きすぎ/);
    expect(() => readZip(Buffer.from('not a zip at all, definitely'))).toThrow();
  });
});

describe('verifyFile', () => {
  it('accepts each of the five kinds', () => {
    for (const k of KINDS) expect(verifyFile(k, FILES[k], { period: PERIOD }), k).toMatchObject({ ok: true });
    expect(verifyFile('item_report', FILES.item_report, { period: PERIOD })).toMatchObject({ ok: true, rows: 1, periodChecked: true, period: PERIOD });
    expect(verifyFile('exclusion_list', FILES.exclusion_list)).toMatchObject({ ok: true, rows: 0 });
  });
  it('rejects wrong kind, wrong period, missing period expectation and row mismatches', () => {
    expect(verifyFile('keyword_report', FILES.item_report, { period: PERIOD })).toMatchObject({ ok: false });
    expect(verifyFile('item_settings', FILES.keyword_settings)).toMatchObject({ ok: false });
    expect(verifyFile('exclusion_list', FILES.item_settings)).toMatchObject({ ok: false });
    const r = verifyFile('item_report', report('item', '2026-10-01 - 2026-10-31'), { period: PERIOD }) as { errors: string[] };
    expect(r.errors.join()).toContain('集計期間が違います');
    expect(verifyFile('item_report', FILES.item_report, {})).toMatchObject({ ok: false });
    expect(verifyFile('item_settings', FILES.item_settings, { exactRows: 2 })).toMatchObject({ ok: false });
    expect(verifyFile('item_settings', FILES.item_settings, { minRows: 1, exactRows: 1 })).toMatchObject({ ok: true });
  });
});

describe('local download workflow (mock adapter)', () => {
  it('downloads and verifies all five files once each, saving only verified text', async () => {
    const { adapter, calls } = mock();
    const { o, saved } = opts();
    const r = await runDownloadWorkflow(adapter, o);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.files.map((f) => f.kind)).toEqual([...KINDS]);
    expect(calls.download).toHaveLength(5); // exactly one attempt per file
    expect(saved.exclusion_list).toBe(FILES.exclusion_list);
    expect(saved.keyword_settings).toContain('シューズ'); // CP932 decoded to Unicode
    expect(calls.goto.every((u) => u.startsWith('https://ad.rms.rakuten.co.jp/rpp/'))).toBe(true);
    expect(r.historyRows).toHaveLength(2);
    expect(r.files[0]).toMatchObject({ rows: 1, period: PERIOD });
  });

  it('accepts a bare (non-zip) CP932 csv download', async () => {
    const { adapter } = mock({ bytes: { exclusion_list: cp932(FILES.exclusion_list) } });
    const { o } = opts({ kinds: ['exclusion_list'] });
    expect((await runDownloadWorkflow(adapter, o)).ok).toBe(true);
  });

  it('stops without touching the browser when terms/permission is not confirmed', async () => {
    const { adapter, calls } = mock();
    const r = await runDownloadWorkflow(adapter, opts({ termsConfirmed: false }).o);
    expect(r).toMatchObject({ ok: false, reason: 'permission_not_confirmed' });
    expect(calls.goto).toEqual([]);
  });

  it('stops with handoff instructions when selectors are unconfirmed (the shipped template is all null)', async () => {
    const tpl = JSON.parse(readFileSync('local-tools/rpp-browser/selectors.template.json', 'utf8'));
    expect(tpl.shopName).toBeNull();
    expect(Object.values(tpl.download).every((v) => v === null)).toBe(true);
    const { adapter, calls } = mock();
    const r = await runDownloadWorkflow(adapter, opts({ selectors: { shopName: null, downloadHistoryRows: null, download: tpl.download } }).o);
    expect(r).toMatchObject({ ok: false, reason: 'selectors_unconfirmed' });
    if (!r.ok) expect(r.handoff.join('\n')).toContain('手動');
    expect(calls.goto).toEqual([]);
    expect(calls.download).toEqual([]);
    const partial = await runDownloadWorkflow(adapter, opts({ selectors: { ...SELECTORS, download: { ...SELECTORS.download, exclusion_list: null } } }).o);
    expect(partial).toMatchObject({ ok: false, reason: 'selectors_unconfirmed' });
  });

  it('fails closed on an auth challenge / wrong origin and never leaks URL query values', async () => {
    const login = 'https://grp01.id.rakuten.co.jp/rms/nid/login?token=SECRET123';
    const { adapter, calls } = mock({ redirect: { 'https://ad.rms.rakuten.co.jp/rpp/campaigns': login } });
    const r = await runDownloadWorkflow(adapter, opts().o);
    expect(r).toMatchObject({ ok: false, reason: 'auth_challenge', stage: 'login' });
    expect(JSON.stringify(r)).not.toContain('SECRET123');
    expect(calls.download).toEqual([]);
    const off = mock({ redirect: { 'https://ad.rms.rakuten.co.jp/rpp/campaigns': 'https://evil.example/rpp/campaigns' } });
    expect(await runDownloadWorkflow(off.adapter, opts().o)).toMatchObject({ ok: false, reason: 'wrong_origin' });
  });

  it('fails closed mid-run when a page redirects away', async () => {
    const { adapter, calls } = mock({ redirect: { 'https://ad.rms.rakuten.co.jp/rpp/items': 'https://ad.rms.rakuten.co.jp/rpp/captcha' } });
    const { o, saved } = opts();
    const r = await runDownloadWorkflow(adapter, o);
    expect(r).toMatchObject({ ok: false, reason: 'auth_challenge', stage: 'item_settings' });
    if (!r.ok) expect(r.completed).toEqual(['item_report', 'keyword_report']);
    expect(Object.keys(saved)).toEqual(['item_report', 'keyword_report']);
    expect(calls.download).toHaveLength(2);
  });

  it('stops on the wrong store, hidden store name, operator decline and empty history', async () => {
    expect(await runDownloadWorkflow(mock({ shop: '別の店' }).adapter, opts().o)).toMatchObject({ ok: false, reason: 'wrong_shop' });
    expect(await runDownloadWorkflow(mock({ shop: null }).adapter, opts().o)).toMatchObject({ ok: false, reason: 'shop_not_visible' });
    expect(await runDownloadWorkflow(mock({ operatorYes: false }).adapter, opts().o)).toMatchObject({ ok: false, reason: 'operator_declined' });
    expect(await runDownloadWorkflow(mock({ history: [] }).adapter, opts().o)).toMatchObject({ ok: false, reason: 'no_download_history' });
    expect(await runDownloadWorkflow(mock().adapter, opts({ expectedShop: ' ' }).o)).toMatchObject({ ok: false, reason: 'expected_shop_missing' });
  });

  it('does not retry a failed download and keeps earlier verified files', async () => {
    const { adapter, calls } = mock({ failDownload: 'keyword_report' });
    const { o, saved } = opts();
    const r = await runDownloadWorkflow(adapter, o);
    expect(r).toMatchObject({ ok: false, reason: 'download_failed', stage: 'keyword_report' });
    expect(calls.download).toHaveLength(2); // item_report once, keyword_report once (failed) - no retry
    expect(Object.keys(saved)).toEqual(['item_report']);
  });

  it('rejects and does not save a file whose period, kind or encoding does not match', async () => {
    const wrongPeriod = mock({ bytes: { item_report: zipOf('item_report', report('item', '2026-10-01 - 2026-10-31')) } });
    const a = opts();
    expect(await runDownloadWorkflow(wrongPeriod.adapter, a.o)).toMatchObject({ ok: false, reason: 'verification_failed', stage: 'item_report' });
    expect(a.saved).toEqual({});

    const swapped = mock({ bytes: { item_settings: zipOf('keyword_settings') } });
    const b = opts({ kinds: ['item_settings'] });
    expect(await runDownloadWorkflow(swapped.adapter, b.o)).toMatchObject({ ok: false, reason: 'verification_failed' });
    expect(b.saved).toEqual({});

    const bad = mock({ bytes: { exclusion_list: Buffer.from([0x81]) } });
    expect(await runDownloadWorkflow(bad.adapter, opts({ kinds: ['exclusion_list'] }).o)).toMatchObject({ ok: false, reason: 'undecodable' });

    const two = mock({ bytes: { exclusion_list: makeZip([{ name: 'a.csv', data: cp932(FILES.exclusion_list) }, { name: 'b.csv', data: cp932(FILES.exclusion_list) }]) } });
    expect(await runDownloadWorkflow(two.adapter, opts({ kinds: ['exclusion_list'] }).o)).toMatchObject({ ok: false, reason: 'unexpected_zip_contents' });

    const evil = mock({ bytes: { exclusion_list: makeZip([{ name: '../x.csv', data: cp932(FILES.exclusion_list) }]) } });
    expect(await runDownloadWorkflow(evil.adapter, opts({ kinds: ['exclusion_list'] }).o)).toMatchObject({ ok: false, reason: 'bad_zip' });
  });

  it('requires an expected period for report downloads', async () => {
    const { adapter, calls } = mock();
    const r = await runDownloadWorkflow(adapter, opts({ expectations: {} }).o);
    expect(r).toMatchObject({ ok: false, reason: 'expected_period_missing' });
    expect(calls.goto).toEqual([]);
  });

  it('logs contain no secrets and the adapter has no cookie/storage/write surface', async () => {
    const { adapter } = mock();
    expect(Object.keys(adapter).sort()).toEqual(['askOperator', 'currentUrl', 'download', 'goto', 'textOf', 'textsOf']);
    const r = await runDownloadWorkflow(adapter, opts().o);
    expect(JSON.stringify(r.log)).not.toMatch(/cookie|token|password|session/i);
    // static guard: the local tool sources never touch cookies/storage or open a debugging port
    const dir = 'local-tools/rpp-browser';
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const src = readFileSync(`${dir}/${f}`, 'utf8');
      expect(src, f).not.toMatch(/cookies\(|storageState|document\.cookie|--remote-debugging-port|remoteDebuggingPort|connectOverCDP|localStorage/);
    }
  });
});
