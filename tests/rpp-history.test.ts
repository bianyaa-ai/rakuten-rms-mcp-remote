import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HISTORY_TARGETS, parseHistoryTimestamp, parseJpDate, planHistory, resolveColumns, runHistoryDownload,
  type HistoryAdapter, type HistoryOptions, type PageControl, type PageSnapshot, type RowSnapshot, type TableSnapshot
} from '../local-tools/rpp-browser/history.js';
import { ingestManifest } from '../local-tools/rpp-browser/manifest.js';
import { KINDS, type Kind } from '../local-tools/rpp-browser/verify.js';
import { FILES, PERIOD, cp932, makeZip, report, zipOf } from './helpers/rpp-fixtures.js';

// Offline tests. The fixtures use the RENDERED TEXT the operator observed on
// /rpp/download. They do not claim anything about the real DOM or about which
// element type the download control is. No browser, no network.

const NOW = Date.parse('2026-11-29T09:45:00+09:00');
const btn = (name: string, over: Partial<PageControl> = {}): PageControl => ({ role: 'button', name, visible: true, enabled: true, ...over });
const DL = btn('ダウンロード');
const HEADER_ROWS = [
  ['ダウンロード日時', 'ステータス', 'ダウンロード', 'メニュー', 'ダウンロード名', '検索条件（パフォーマンスレポート）'],
  ['集計期間', '開始', '終了']
];
const row = (ts: string, menu: string, name: string, p: [string, string, string] = ['-', '-', '-'], status = '完了', actions: PageControl[] = [DL]): RowSnapshot => ({
  cells: [ts, status, 'ダウンロード', menu, name, ...p],
  actions
});
const REP: [string, string, string] = ['全期間で表示', '2026年11月01日', '2026年11月28日'];
// the five rows exactly as observed (newest first)
const observedRows = (): RowSnapshot[] => [
  row('2026-11-29 09:30:46', '除外商品', '全除外商品ダウンロード'),
  row('2026-11-29 09:30:31', '商品・キーワード設定', '手動登録済みキーワード全件ダウンロード'),
  row('2026-11-29 09:30:30', '商品・キーワード設定', '登録済み商品全件ダウンロード'),
  row('2026-11-29 09:01:22', 'パフォーマンスレポート', '全キーワードレポートダウンロード', REP),
  row('2026-11-29 09:01:10', 'パフォーマンスレポート', '全商品レポートダウンロード', REP)
];
const SHOP = 'IWISS TOOLs 楽天市場店';
const snap = (over: Partial<PageSnapshot> = {}, rows = observedRows()): PageSnapshot => ({
  url: 'https://ad.rms.rakuten.co.jp/rpp/download',
  controls: [btn('IWISS TOOLs 楽天市場店様'), btn('メニュー')],
  tables: [{ headerRows: HEADER_ROWS, rows }],
  ...over
});

const kindOf = (cells: string[]): Kind => KINDS.find((k) => HISTORY_TARGETS[k].name === cells[4])!;
function mock(s: PageSnapshot = snap(), cfg: { bytes?: Partial<Record<Kind, Buffer>>; operatorYes?: boolean; failKind?: Kind; mutateBeforeClick?: boolean } = {}) {
  const calls = { goto: [] as string[], snapshot: 0, click: [] as Kind[] };
  const adapter: HistoryAdapter = {
    goto: async (u) => { calls.goto.push(u); },
    snapshot: async () => { calls.snapshot++; return s; },
    clickRowAction: async (ref) => {
      const r = s.tables[ref.table]?.rows[ref.row];
      if (cfg.mutateBeforeClick || !r || JSON.stringify(r.cells) !== JSON.stringify(ref.expectedCells)) throw new Error('row_changed');
      const kind = kindOf(r.cells);
      calls.click.push(kind);
      if (cfg.failKind === kind) throw new Error('timeout');
      return { suggestedName: `${kind}.zip`, bytes: cfg.bytes?.[kind] ?? zipOf(kind) };
    },
    askOperator: async () => cfg.operatorYes ?? true
  };
  return { adapter, calls };
}
function opts(over: Partial<HistoryOptions> = {}) {
  const saved: Record<string, string> = {};
  const o: HistoryOptions = {
    expectedShop: SHOP,
    kinds: [...KINDS],
    reportPeriod: PERIOD,
    window: { maxAgeMinutes: 120 },
    termsConfirmed: true,
    save: async (k, t) => { saved[k] = t; return `mem://${k}.csv`; },
    now: () => NOW,
    ...over
  };
  return { o, saved };
}
const run = (s: PageSnapshot, over: Partial<HistoryOptions> = {}, cfg = {}) => {
  const m = mock(s, cfg);
  const { o, saved } = opts(over);
  return runHistoryDownload(m.adapter, o).then((r) => ({ r, ...m, saved }));
};

describe('parsing helpers', () => {
  it('parses observed timestamps as JST and observed Japanese dates', () => {
    expect(parseHistoryTimestamp('2026-11-29 09:01:10')).toBe(Date.parse('2026-11-29T09:01:10+09:00'));
    expect(parseHistoryTimestamp('2026-11-29 09:01:10', 0)).toBe(Date.parse('2026-11-29T09:01:10Z'));
    for (const bad of ['2026/11/29 09:01:10', '2026-13-29 09:01:10', '2026-02-30 09:01:10', '2026-11-29 25:00:00', '', '2026-11-29']) expect(parseHistoryTimestamp(bad), bad).toBeNull();
    expect(parseJpDate('2026年11月01日')).toBe('2026-11-01');
    expect(parseJpDate('2026年2月30日')).toBeNull();
    expect(parseJpDate('-')).toBeNull();
  });
  it('resolves exactly the observed two-row header into 8 columns', () => {
    expect(resolveColumns(HEADER_ROWS)).toHaveLength(8);
    expect(resolveColumns([HEADER_ROWS[0]])).toBeNull();
    expect(resolveColumns([HEADER_ROWS[0], ['集計期間', '開始']])).toBeNull();
    expect(resolveColumns([[...HEADER_ROWS[0].slice(0, 5), 'その他'], HEADER_ROWS[1]])).toBeNull();
    expect(resolveColumns([['ダウンロード日時', 'ステータス', 'ダウンロード', 'メニュー', 'ダウンロード名', '集計期間', '開始', '終了']])).toHaveLength(8);
  });
});

describe('planHistory (pure, no clicks)', () => {
  it('finds one eligible row per kind from the observed rows', () => {
    const p = planHistory(snap(), opts().o);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.plans.map((x) => x.kind)).toEqual([...KINDS]);
    expect(p.plans.every((x) => x.outcome.ok)).toBe(true);
    const ex = p.plans.find((x) => x.kind === 'exclusion_list')!;
    expect(ex.outcome).toMatchObject({ ok: true, timestamp: '2026-11-29 09:30:46' });
    expect(p.plans.find((x) => x.kind === 'item_report')!.candidates[0]).toMatchObject({ rejected: [], downloadAction: 'unique_enabled', period: { label: '全期間で表示' } });
  });
  it('NFKC-normalises text (full-width spaces, half-width kana in names)', () => {
    const rows = observedRows();
    rows[0].cells[4] = '全除外商品ダウンロード　';
    expect(planHistory(snap({}, rows), opts().o)).toMatchObject({ ok: true });
  });
});

describe('browser history workflow (mock adapter)', () => {
  it('downloads the five matched rows once each and verifies/saves them', async () => {
    const { r, calls, saved } = await run(snap());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mode).toBe('download');
    expect(calls.click).toHaveLength(5);
    expect(new Set(calls.click).size).toBe(5);
    expect(calls.goto.every((u) => u === 'https://ad.rms.rakuten.co.jp/rpp/download')).toBe(true);
    expect(saved.exclusion_list).toBe(FILES.exclusion_list);
    expect(r.files.find((f) => f.kind === 'item_report')).toMatchObject({ rowTimestamp: '2026-11-29 09:01:10', rows: 1, period: PERIOD });
  });

  it('inventory-only lists candidates and never clicks', async () => {
    const { r, calls } = await run(snap(), { inventoryOnly: true });
    expect(r).toMatchObject({ ok: true, mode: 'inventory', files: [] });
    if (r.ok) expect(r.inventory.map((i) => i.candidates.length)).toEqual([1, 1, 1, 1, 1]);
    expect(calls.click).toEqual([]);
  });

  it('subset of kinds only touches those rows', async () => {
    const { r, calls } = await run(snap(), { kinds: ['exclusion_list'] });
    expect(r.ok).toBe(true);
    expect(calls.click).toEqual(['exclusion_list']);
  });

  it('preflight failures stop before any browser use', async () => {
    const cases: [Partial<HistoryOptions>, string][] = [
      [{ termsConfirmed: false }, 'permission_not_confirmed'],
      [{ expectedShop: ' ' }, 'expected_shop_missing'],
      [{ window: {} }, 'window_missing'],
      [{ window: { notAfter: '2026-11-29T10:00:00+09:00' } }, 'window_missing'],
      [{ window: { maxAgeMinutes: 5000 } }, 'bad_window'],
      [{ window: { maxAgeMinutes: 0 } }, 'bad_window'],
      [{ window: { notBefore: '2026-11-29 09:00' } }, 'bad_window'],
      [{ reportPeriod: undefined }, 'expected_period_missing'],
      [{ reportPeriod: { start: '2026-11-28', end: '2026-11-01' } }, 'expected_period_missing'],
      [{ kinds: [] }, 'bad_kinds'],
      [{ kinds: ['item_report', 'item_report'] }, 'bad_kinds'],
      [{ kinds: ['x' as Kind] }, 'bad_kinds']
    ];
    for (const [over, reason] of cases) {
      const { r, calls } = await run(snap(), over);
      expect(r, reason).toMatchObject({ ok: false, reason });
      expect(calls.goto, reason).toEqual([]);
    }
  });

  it('operator decline stops before reading the page', async () => {
    const { r, calls } = await run(snap(), {}, { operatorYes: false });
    expect(r).toMatchObject({ ok: false, reason: 'operator_declined' });
    expect(calls.snapshot).toBe(0);
  });

  it('stale snapshots stop without clicking (max age and notBefore)', async () => {
    for (const window of [{ maxAgeMinutes: 20 }, { notBefore: '2026-11-29T09:40:00+09:00' }]) {
      const { r, calls } = await run(snap(), { window });
      expect(r).toMatchObject({ ok: false, reason: 'stale_snapshot' });
      expect(calls.click).toEqual([]);
    }
    // rows from the future (clock skew beyond grace) are also outside the window
    const { r } = await run(snap(), { now: () => Date.parse('2026-11-29T08:00:00+09:00'), window: { maxAgeMinutes: 60 } });
    expect(r).toMatchObject({ ok: false, reason: 'stale_snapshot' });
  });

  it('a per-kind problem stops the whole run before the first click', async () => {
    const rows = observedRows().filter((x) => x.cells[4] !== '全除外商品ダウンロード');
    const { r, calls } = await run(snap({}, rows));
    expect(r).toMatchObject({ ok: false, stage: 'exclusion_list', reason: 'no_matching_row' });
    expect(calls.click).toEqual([]);
    if (!r.ok) expect(r.inventory).toHaveLength(5);
  });

  it('rejects a different report period or period label', async () => {
    const { r, calls } = await run(snap(), { reportPeriod: { start: '2026-10-01', end: '2026-10-31' } });
    expect(r).toMatchObject({ ok: false, reason: 'period_mismatch' });
    expect(calls.click).toEqual([]);
    const rows = observedRows();
    rows[4].cells[5] = '日別';
    expect(await run(snap({}, rows))).toMatchObject({ r: { ok: false, reason: 'period_mismatch' } });
    const s = observedRows();
    s[0].cells[6] = '2026年11月01日'; // settings rows must show "-" for the period columns
    expect(await run(snap({}, s))).toMatchObject({ r: { ok: false, reason: 'period_mismatch' } });
  });

  it('rows that are not 完了 are not downloaded', async () => {
    const rows = observedRows();
    rows[3].cells[1] = '処理中';
    const { r, calls } = await run(snap({}, rows));
    expect(r).toMatchObject({ ok: false, stage: 'keyword_report', reason: 'not_complete' });
    expect(calls.click).toEqual([]);
  });

  it('ambiguous duplicates stop; a tighter window resolves them', async () => {
    const dup = [row('2026-11-29 09:20:00', 'パフォーマンスレポート', '全商品レポートダウンロード', REP), ...observedRows()];
    const a = await run(snap({}, dup));
    expect(a.r).toMatchObject({ ok: false, stage: 'item_report', reason: 'multiple_matches' });
    expect(a.calls.click).toEqual([]);
    const b = await run(snap({}, dup), { kinds: ['item_report'], window: { notBefore: '2026-11-29T09:15:00+09:00' } });
    expect(b.r.ok).toBe(true);
  });

  it('requires one visible, enabled button/link named ダウンロード inside the matched row', async () => {
    const mk = (actions: PageControl[]) => {
      const rows = observedRows();
      rows[0].actions = actions;
      return snap({}, rows);
    };
    const cases: [PageControl[], string][] = [
      [[], 'download_action_none'],
      [[btn('削除')], 'download_action_none'],
      [[DL, btn('ダウンロード')], 'download_action_multiple'],
      [[btn('ダウンロード', { visible: false })], 'download_action_not_visible'],
      [[btn('ダウンロード', { enabled: false })], 'download_action_disabled'],
      [[btn('ダウンロード', { role: 'other' })], 'download_action_not_clickable_role']
    ];
    for (const [actions, reason] of cases) {
      const { r, calls } = await run(mk(actions), { kinds: ['exclusion_list'] });
      expect(r, reason).toMatchObject({ ok: false, reason });
      expect(calls.click, reason).toEqual([]);
    }
    expect((await run(mk([btn('ダウンロード', { role: 'link' })]), { kinds: ['exclusion_list'] })).r.ok).toBe(true);
  });

  it('fails closed on table problems', async () => {
    expect((await run(snap({ tables: [] }))).r).toMatchObject({ ok: false, reason: 'history_table_not_found' });
    const t: TableSnapshot = { headerRows: HEADER_ROWS, rows: observedRows() };
    expect((await run(snap({ tables: [t, t] }))).r).toMatchObject({ ok: false, reason: 'history_table_ambiguous' });
    const odd: TableSnapshot = { headerRows: [['ダウンロード日時', 'ステータス']], rows: observedRows() };
    expect((await run(snap({ tables: [odd] }))).r).toMatchObject({ ok: false, reason: 'history_table_not_found' });
    // an unrelated table next to the right one is ignored
    expect((await run(snap({ tables: [odd, t] }), { kinds: ['exclusion_list'] })).r.ok).toBe(true);
  });

  it('fails closed on unrecognised target rows', async () => {
    const short = observedRows();
    short[0].cells = short[0].cells.slice(0, 7);
    expect((await run(snap({}, short))).r).toMatchObject({ ok: false, reason: 'row_layout_unrecognized' });
    const ts = observedRows();
    ts[0].cells[0] = '本日 09:30';
    expect((await run(snap({}, ts))).r).toMatchObject({ ok: false, reason: 'row_timestamp_unrecognized' });
    // unrelated odd rows do not matter
    const other = [{ cells: ['x'], actions: [] }, ...observedRows()];
    expect((await run(snap({}, other))).r.ok).toBe(true);
  });

  it('checks the store marker and the page', async () => {
    expect((await run(snap({ controls: [btn('別の店舗様')] }))).r).toMatchObject({ ok: false, reason: 'wrong_shop' });
    expect((await run(snap({ controls: [btn('メニュー')] }))).r).toMatchObject({ ok: false, reason: 'shop_not_visible' });
    expect((await run(snap({ controls: [btn('IWISS TOOLs 楽天市場店様', { visible: false })] }))).r).toMatchObject({ ok: false, reason: 'shop_not_visible' });
    expect((await run(snap({ controls: [btn('IWISS TOOLs 楽天市場店様'), btn('別の店舗様')] }))).r).toMatchObject({ ok: false, reason: 'store_ambiguous' });
    expect((await run(snap({ controls: [btn('IWISS TOOLs 楽天市場店様'), btn('IWISS TOOLs 楽天市場店様')] }))).r).toMatchObject({ ok: false, reason: 'store_ambiguous' });
    const bad = await run(snap({ url: 'https://grp01.id.rakuten.co.jp/rms/nid/login?token=SECRET9' }));
    expect(bad.r).toMatchObject({ ok: false, reason: 'auth_challenge' });
    expect(JSON.stringify(bad.r)).not.toContain('SECRET9');
    expect((await run(snap({ url: 'https://ad.rms.rakuten.co.jp/rpp/captcha' }))).r).toMatchObject({ ok: false, reason: 'auth_challenge' });
    expect((await run(snap({ url: 'https://ad.rms.rakuten.co.jp/rpp/items' }))).r).toMatchObject({ ok: false, reason: 'wrong_page' });
    expect((await run(snap({ url: 'https://evil.example/rpp/download' }))).r).toMatchObject({ ok: false, reason: 'wrong_origin' });
  });

  it('stops before clicking when the store changes after planning', async () => {
    const { adapter, calls } = mock();
    let count = 0;
    adapter.snapshot = async () => count++ === 0 ? snap() : snap({ controls: [btn('別の店舗様')] });
    const { o, saved } = opts();
    expect(await runHistoryDownload(adapter, o)).toMatchObject({ ok: false, reason: 'history_changed' });
    expect(calls.click).toEqual([]);
    expect(saved).toEqual({});
  });

  it('does not retry: a changed row or a failed download stops, keeping earlier verified files', async () => {
    const changed = await run(snap(), {}, { mutateBeforeClick: true });
    expect(changed.r).toMatchObject({ ok: false, stage: 'item_report', reason: 'download_failed' });
    expect(changed.saved).toEqual({});
    const failed = await run(snap(), {}, { failKind: 'keyword_report' });
    expect(failed.r).toMatchObject({ ok: false, stage: 'keyword_report', reason: 'download_failed' });
    expect(failed.calls.click).toEqual(['item_report', 'keyword_report']);
    expect(Object.keys(failed.saved)).toEqual(['item_report']);
  });

  it('does not save a downloaded file that fails verification', async () => {
    const { r, saved } = await run(snap(), {}, { bytes: { item_report: zipOf('item_report', report('item', '2026-10-01 - 2026-10-31')) } });
    expect(r).toMatchObject({ ok: false, stage: 'item_report', reason: 'verification_failed' });
    expect(saved).toEqual({});
    const swapped = await run(snap(), { kinds: ['item_settings'] }, { bytes: { item_settings: zipOf('keyword_settings') } });
    expect(swapped.r).toMatchObject({ ok: false, reason: 'verification_failed' });
    expect((await run(snap(), { kinds: ['exclusion_list'] }, { bytes: { exclusion_list: Buffer.from([0x81]) } })).r).toMatchObject({ reason: 'undecodable' });
  });

  it('the in-page script and adapter contract are read-only (no cookies, storage, network, input)', () => {
    const src = readFileSync('local-tools/rpp-browser/snapshot-script.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''); // code only, not the header comment
    expect(src).not.toMatch(/cookie|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|\.click\(|\.submit\(|dispatchEvent|\.value\s*=|setAttribute/i);
    const cli = readFileSync('local-tools/rpp-browser/cli.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(cli).not.toMatch(/cookies\(|storageState|remote-debugging|connectOverCDP/);
  });
});

describe('offline manifest', () => {
  const store = (files: Record<string, Buffer | string>) => async (p: string) => {
    const v = files[p];
    if (v === undefined) throw new Error('nope');
    return typeof v === 'string' ? Buffer.from(v) : v;
  };
  const five = () => ({
    'item_report.zip': zipOf('item_report'),
    'keyword_report.zip': zipOf('keyword_report'),
    'item_settings.csv': cp932(FILES.item_settings),
    'keyword_settings.zip': zipOf('keyword_settings'),
    'exclusion_list.zip': zipOf('exclusion_list')
  });
  const manifest = {
    reportPeriod: PERIOD,
    files: { item_report: 'item_report.zip', keyword_report: 'keyword_report.zip', item_settings: 'item_settings.csv', keyword_settings: 'keyword_settings.zip', exclusion_list: 'exclusion_list.zip' }
  };
  const saver = () => {
    const saved: Record<string, string> = {};
    return { saved, save: async (k: Kind, t: string) => { saved[k] = t; return `mem://${k}`; } };
  };

  it('verifies and converts the five downloaded files (zip or bare CP932 csv)', async () => {
    const s = saver();
    const r = await ingestManifest(manifest, store(five()), s.save);
    expect(r).toMatchObject({ ok: true, missing: [] });
    expect(Object.keys(s.saved)).toEqual([...KINDS]);
    expect(s.saved.keyword_settings).toContain('シューズ');
  });
  it('a subset is allowed and the missing kinds are listed', async () => {
    const s = saver();
    const r = await ingestManifest({ files: { exclusion_list: 'exclusion_list.zip' } }, store(five()), s.save);
    expect(r).toMatchObject({ ok: true, missing: ['item_report', 'keyword_report', 'item_settings', 'keyword_settings'] });
  });
  it('is all-or-nothing and reports the failing kind', async () => {
    const s = saver();
    const f = five();
    f['exclusion_list.zip'] = zipOf('item_settings');
    expect(await ingestManifest(manifest, store(f), s.save)).toMatchObject({ ok: false, kind: 'exclusion_list', reason: 'verification_failed' });
    expect(s.saved).toEqual({});
    const g = five();
    g['item_report.zip'] = zipOf('item_report', report('item', '2026-10-01 - 2026-10-31'));
    expect(await ingestManifest(manifest, store(g), s.save)).toMatchObject({ ok: false, kind: 'item_report', reason: 'verification_failed' });
    expect(s.saved).toEqual({});
  });
  it('rejects bad manifests, unsafe paths, missing period, unreadable and broken files', async () => {
    const s = saver();
    const go = (m: unknown, files: Record<string, Buffer | string> = five()) => ingestManifest(m, store(files), s.save);
    expect(await go(null)).toMatchObject({ reason: 'bad_manifest' });
    expect(await go({ files: {} })).toMatchObject({ reason: 'bad_manifest' });
    expect(await go({ files: { nope: 'x' } })).toMatchObject({ reason: 'bad_manifest' });
    expect(await go({ files: { exclusion_list: 5 } })).toMatchObject({ reason: 'bad_manifest' });
    expect(await go({ files: { exclusion_list: '../x.zip' } })).toMatchObject({ reason: 'unsafe_path' });
    expect(await go({ files: { exclusion_list: '/etc/passwd' } })).toMatchObject({ reason: 'unsafe_path' });
    expect(await go({ files: { exclusion_list: 'a/../../x.zip' } })).toMatchObject({ reason: 'unsafe_path' });
    expect(await go({ files: { item_report: 'item_report.zip' } })).toMatchObject({ reason: 'expected_period_missing' });
    expect(await go({ files: { exclusion_list: 'missing.zip' } })).toMatchObject({ reason: 'read_failed' });
    expect(await go({ files: { exclusion_list: 'e.zip' } }, { 'e.zip': Buffer.from('PK not really') })).toMatchObject({ reason: 'bad_zip' });
    expect(await go({ files: { exclusion_list: 'e.zip' } }, { 'e.zip': makeZip([{ name: 'a.csv', data: cp932(FILES.exclusion_list) }, { name: 'b.csv', data: cp932(FILES.exclusion_list) }]) })).toMatchObject({ reason: 'unexpected_zip_contents' });
    expect(await go({ files: { exclusion_list: 'e.csv' } }, { 'e.csv': Buffer.from([0x81]) })).toMatchObject({ reason: 'undecodable' });
    expect(s.saved).toEqual({});
  });
});
