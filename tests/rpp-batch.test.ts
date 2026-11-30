import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildPlan, type FlagValues } from '../local-tools/rpp-browser/batch.js';
import {
  HISTORY_TARGETS, runHistoryDownload,
  type HistoryAdapter, type HistoryOptions, type PageControl, type PageSnapshot, type RowSnapshot
} from '../local-tools/rpp-browser/history.js';
import { KINDS, type Kind } from '../local-tools/rpp-browser/verify.js';
import { FILES, PERIOD, zipOf } from './helpers/rpp-fixtures.js';

// Offline. Rows use the exact JST timestamps the operator observed; no browser, no network.

const NOW = Date.parse('2026-11-29T22:00:00+09:00');
const SHOP = 'IWISS TOOLs 楽天市場店';
const DL: PageControl = { role: 'button', name: 'ダウンロード', visible: true, enabled: true };
const HEADER_ROWS = [
  ['ダウンロード日時', 'ステータス', 'ダウンロード', 'メニュー', 'ダウンロード名', '検索条件（パフォーマンスレポート）'],
  ['集計期間', '開始', '終了']
];
const REP: [string, string, string] = ['全期間で表示', '2026年11月01日', '2026年11月28日'];
const rowFor = (kind: Kind, ts: string): RowSnapshot => ({
  cells: [ts, '完了', 'ダウンロード', HISTORY_TARGETS[kind].menu, HISTORY_TARGETS[kind].name, ...(kind.endsWith('_report') ? REP : ['-', '-', '-'])],
  actions: [DL]
});
const EXACT: Record<Kind, string> = {
  item_report: '2026-11-29 20:48:36',
  keyword_report: '2026-11-29 21:37:48',
  item_settings: '2026-11-29 21:46:45',
  keyword_settings: '2026-11-29 09:30:31',
  exclusion_list: '2026-11-29 21:41:05'
};
// the observed rows, plus older/newer duplicates of the same files (mixed timestamps)
const history = (): RowSnapshot[] => [
  rowFor('item_settings', EXACT.item_settings),
  rowFor('exclusion_list', EXACT.exclusion_list),
  rowFor('keyword_report', EXACT.keyword_report),
  rowFor('item_report', EXACT.item_report),
  rowFor('item_report', '2026-11-29 09:01:10'),
  rowFor('keyword_report', '2026-11-29 09:01:22'),
  rowFor('exclusion_list', '2026-11-29 09:30:46'),
  rowFor('keyword_settings', EXACT.keyword_settings),
  rowFor('item_settings', '2026-11-29 09:30:30')
];
const snap = (rows = history(), over: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'https://ad.rms.rakuten.co.jp/rpp/download',
  controls: [{ role: 'button', name: 'IWISS TOOLs 楽天市場店様', visible: true, enabled: true }],
  tables: [{ headerRows: HEADER_ROWS, rows }],
  ...over
});
const kindOf = (cells: string[]): Kind => KINDS.find((k) => HISTORY_TARGETS[k].name === cells[4])!;

interface Cfg { tabs?: number; noSelect?: boolean; failKind?: Kind; swapAfterFirstClick?: PageSnapshot; yes?: boolean }
function mock(initial: PageSnapshot, cfg: Cfg = {}) {
  const calls = { goto: [] as string[], asks: 0, select: 0, click: [] as { kind: Kind; ts: string }[], inFlightMax: 0 };
  let current = initial;
  let inFlight = 0;
  const adapter: HistoryAdapter = {
    goto: async (u) => { calls.goto.push(u); },
    snapshot: async () => current,
    clickRowAction: async (ref) => {
      inFlight++;
      calls.inFlightMax = Math.max(calls.inFlightMax, inFlight);
      const r = current.tables[ref.table].rows[ref.row];
      if (JSON.stringify(r.cells) !== JSON.stringify(ref.expectedCells)) throw new Error('row_changed');
      const kind = kindOf(r.cells);
      calls.click.push({ kind, ts: r.cells[0] });
      await Promise.resolve(); // download in flight; the next click must wait for it
      inFlight--;
      if (cfg.swapAfterFirstClick) current = cfg.swapAfterFirstClick;
      if (cfg.failKind === kind) throw new Error('timeout');
      return { suggestedName: `${kind}.zip`, bytes: zipOf(kind) };
    },
    askOperator: async () => { calls.asks++; return cfg.yes ?? true; }
  };
  if (!cfg.noSelect)
    adapter.selectHistoryPage = async () => {
      calls.select++;
      const n = cfg.tabs ?? 1;
      return n === 0
        ? { ok: false, reason: 'history_tab_not_found', detail: 'none' }
        : n > 1 ? { ok: false, reason: 'history_tab_ambiguous', detail: `${n}` } : { ok: true };
    };
  return { adapter, calls };
}
function run(s: PageSnapshot, over: Partial<HistoryOptions> = {}, cfg: Cfg = {}) {
  const saved: Record<string, string> = {};
  const m = mock(s, cfg);
  const o: HistoryOptions = {
    expectedShop: SHOP, kinds: [...KINDS], reportPeriod: PERIOD, window: {}, exactTimestamps: { ...EXACT }, navigation: 'manual',
    termsConfirmed: true, save: async (k, t) => { saved[k] = t; return `mem://${k}`; }, now: () => NOW, ...over
  };
  return runHistoryDownload(m.adapter, o).then((r) => ({ r, saved, ...m }));
}

describe('exact per-kind history timestamps (mixed timestamps + duplicates)', () => {
  it('downloads the five exact rows serially in one session with a single operator ask', async () => {
    const { r, calls, saved } = await run(snap());
    expect(r.ok).toBe(true);
    expect(calls.asks).toBe(1);
    expect(calls.select).toBe(1);
    expect(calls.goto).toEqual([]); // manual mode: no navigation at all
    expect(calls.click.map((c) => c.kind)).toEqual([...KINDS]);
    expect(calls.click.map((c) => c.ts)).toEqual(KINDS.map((k) => EXACT[k]));
    expect(calls.inFlightMax).toBe(1);
    expect(Object.keys(saved)).toEqual([...KINDS]);
    expect(saved.item_report).toBe(FILES.item_report);
    if (r.ok) expect(r.files.map((f) => f.rowTimestamp)).toEqual(KINDS.map((k) => EXACT[k]));
  });

  it('the same history is ambiguous with one shared window (legacy flags still work but fail closed)', async () => {
    const { r, calls } = await run(snap(), { exactTimestamps: undefined, window: { maxAgeMinutes: 1000 } });
    expect(r).toMatchObject({ ok: false, reason: 'multiple_matches' });
    expect(calls.click).toEqual([]);
    const ok = await run(snap([rowFor('item_report', EXACT.item_report)]), { exactTimestamps: undefined, window: { maxAgeMinutes: 120 }, kinds: ['item_report'] });
    expect(ok.r.ok).toBe(true);
  });

  it('a kind without an exact timestamp still needs the legacy window (preflight, before any ask)', async () => {
    const { r, calls } = await run(snap(), { exactTimestamps: { item_report: EXACT.item_report } });
    expect(r).toMatchObject({ ok: false, stage: 'preflight', reason: 'window_missing' });
    expect(calls.asks).toBe(0);
    // mixed: exact for one kind, window for the rest, is accepted
    const mixed = await run(snap([rowFor('item_report', EXACT.item_report), rowFor('exclusion_list', EXACT.exclusion_list)]), {
      kinds: ['item_report', 'exclusion_list'], exactTimestamps: { item_report: EXACT.item_report }, window: { maxAgeMinutes: 120 }
    });
    expect(mixed.r.ok).toBe(true);
  });

  it('rejects malformed or stray exact timestamps before asking', async () => {
    for (const ex of [{ item_report: '2026-11-29 20:48' }, { item_report: '2026-11-29T20:48:36+09:00' }, { item_report: '2026-02-30 20:48:36' }]) {
      const { r, calls } = await run(snap(), { kinds: ['item_report'], exactTimestamps: ex });
      expect(r, JSON.stringify(ex)).toMatchObject({ ok: false, reason: 'bad_exact_timestamps' });
      expect(calls.asks).toBe(0);
    }
    const stray = await run(snap(), { kinds: ['item_report'], exactTimestamps: { item_report: EXACT.item_report, exclusion_list: EXACT.exclusion_list } });
    expect(stray.r).toMatchObject({ ok: false, reason: 'bad_exact_timestamps' });
  });

  it('a missing target row stops the whole batch with no click', async () => {
    const rows = history().filter((x) => !(x.cells[4] === HISTORY_TARGETS.keyword_settings.name));
    const { r, calls } = await run(snap(rows));
    expect(r).toMatchObject({ ok: false, stage: 'keyword_settings', reason: 'no_matching_row' });
    expect(calls.click).toEqual([]);
    // only a different timestamp for that kind exists
    const wrong = await run(snap(), { exactTimestamps: { ...EXACT, keyword_settings: '2026-11-29 09:30:32' } });
    expect(wrong.r).toMatchObject({ ok: false, stage: 'keyword_settings', reason: 'timestamp_mismatch' });
    expect(wrong.calls.click).toEqual([]);
  });

  it('duplicate rows with the same exact timestamp are ambiguous', async () => {
    const { r, calls } = await run(snap([...history(), rowFor('keyword_report', EXACT.keyword_report)]));
    expect(r).toMatchObject({ ok: false, stage: 'keyword_report', reason: 'multiple_matches' });
    expect(calls.click).toEqual([]);
  });

  it('wrong period, wrong store and stale (over 72h) rows stop without clicks', async () => {
    const period = await run(snap(), { reportPeriod: { start: '2026-10-01', end: '2026-10-31' } });
    expect(period.r).toMatchObject({ ok: false, reason: 'period_mismatch' });
    const store = await run(snap(history(), { controls: [{ role: 'button', name: '別の店舗様', visible: true, enabled: true }] }));
    expect(store.r).toMatchObject({ ok: false, reason: 'wrong_shop' });
    const stale = await run(snap(), { now: () => NOW + 80 * 3_600_000 });
    expect(stale.r).toMatchObject({ ok: false, reason: 'stale_snapshot' });
    for (const x of [period, store, stale]) expect(x.calls.click).toEqual([]);
  });

  it('stops serially on a partial failure and keeps only verified files', async () => {
    const { r, calls, saved } = await run(snap(), {}, { failKind: 'item_settings' });
    expect(r).toMatchObject({ ok: false, stage: 'item_settings', reason: 'download_failed' });
    expect(calls.click.map((c) => c.kind)).toEqual(['item_report', 'keyword_report', 'item_settings']);
    expect(Object.keys(saved)).toEqual(['item_report', 'keyword_report']);
  });

  it('the pre-click recheck still stops if the history changed after the first download', async () => {
    const changed = snap(history().filter((x) => x.cells[0] !== EXACT.keyword_report));
    const { r, calls, saved } = await run(snap(), {}, { swapAfterFirstClick: changed });
    expect(r).toMatchObject({ ok: false, stage: 'keyword_report', reason: 'history_changed' });
    expect(calls.click.map((c) => c.kind)).toEqual(['item_report']);
    expect(Object.keys(saved)).toEqual(['item_report']);
  });
});

describe('single session / manual navigation', () => {
  it('asks once and never navigates after the confirmation (direct mode: one goto before the ask)', async () => {
    const d = await run(snap(), { navigation: 'direct' });
    expect(d.r.ok).toBe(true);
    expect(d.calls.asks).toBe(1);
    expect(d.calls.goto).toEqual(['https://ad.rms.rakuten.co.jp/rpp/download']);
    expect(d.calls.select).toBe(0);
  });
  it('manual mode fails closed on zero or several matching tabs', async () => {
    for (const [tabs, reason] of [[0, 'history_tab_not_found'], [2, 'history_tab_ambiguous']] as const) {
      const { r, calls } = await run(snap(), {}, { tabs });
      expect(r).toMatchObject({ ok: false, reason });
      expect(calls.click).toEqual([]);
      expect(calls.asks).toBe(1);
    }
    const none = await run(snap(), {}, { noSelect: true });
    expect(none.r).toMatchObject({ ok: false, reason: 'manual_mode_unsupported' });
    expect(none.calls.asks).toBe(0);
  });
  it('operator decline and missing terms confirmation stop before reading anything', async () => {
    const no = await run(snap(), {}, { yes: false });
    expect(no.r).toMatchObject({ ok: false, reason: 'operator_declined' });
    expect(no.calls.select).toBe(0);
    const terms = await run(snap(), { termsConfirmed: false });
    expect(terms.r).toMatchObject({ ok: false, reason: 'permission_not_confirmed' });
    expect(terms.calls.asks).toBe(0);
  });
  it('inventory-only with exact timestamps clicks nothing', async () => {
    const { r, calls } = await run(snap(), { inventoryOnly: true });
    expect(r).toMatchObject({ ok: true, mode: 'inventory' });
    expect(calls.click).toEqual([]);
    expect(calls.asks).toBe(1);
  });
});

describe('batch config and flags (buildPlan)', () => {
  const flags = (over: Partial<FlagValues> = {}): FlagValues => ({ at: [], ...over });
  const example = JSON.parse(readFileSync('local-tools/rpp-browser/batch.example.json', 'utf8'));

  it('the shipped example holds the five observed rows and a manual-navigation five-file run', () => {
    const p = buildPlan(example, flags(), false);
    expect(p).toMatchObject({ shop: SHOP, navigation: 'manual', analyze: true, reportPeriod: PERIOD, out: 'rpp-2026-11-29' });
    if ('error' in p) return;
    expect(p.kinds).toEqual([...KINDS]);
    expect(p.exactTimestamps).toEqual(EXACT);
    expect(JSON.stringify(example)).not.toMatch(/terms|confirm/i); // the permission flag is never taken from a file
  });
  it('a config with only the remaining four runs only those four', () => {
    const { item_report, ...rest } = EXACT;
    const p = buildPlan({ ...example, timestamps: rest }, flags(), false);
    expect(item_report).toBeTruthy();
    if ('error' in p) throw new Error(p.error);
    expect(p.kinds).toEqual(['keyword_report', 'item_settings', 'keyword_settings', 'exclusion_list'].sort((a, b) => Object.keys(rest).indexOf(a) - Object.keys(rest).indexOf(b)));
  });
  it('flags override the config; --at works without a config; legacy flags still map', () => {
    const p = buildPlan(example, flags({ shop: 'X', out: 'new', navigation: 'direct', at: ['item_report=2026-11-29 20:00:00'], kinds: 'item_report', maxAgeMinutes: '90' }), true);
    expect(p).toMatchObject({ shop: 'X', out: 'new', navigation: 'direct', kinds: ['item_report'], window: { maxAgeMinutes: 90 }, analyze: true });
    if (!('error' in p)) expect(p.exactTimestamps.item_report).toBe('2026-11-29 20:00:00');
    const q = buildPlan(null, flags({ at: ['exclusion_list=2026-11-29 21:41:05'], period: '2026-11-01:2026-11-28' }), false);
    expect(q).toMatchObject({ kinds: ['exclusion_list'], navigation: 'direct', reportPeriod: PERIOD });
    const legacy = buildPlan(null, flags({ shop: 'S', period: '2026-11-01:2026-11-28', maxAgeMinutes: '120' }), false);
    expect(legacy).toMatchObject({ kinds: [...KINDS], exactTimestamps: {}, window: { maxAgeMinutes: 120 } });
  });
  it('rejects malformed input instead of guessing', () => {
    const bad: [unknown, Partial<FlagValues>][] = [
      [null, { at: ['item_report'] }],
      [null, { at: ['nope=2026-11-29 20:00:00'] }],
      [null, { at: ['item_report=a', 'item_report=b'] }],
      [null, { kinds: 'item_report,zzz' }],
      [null, { navigation: 'auto' }],
      [null, { period: '2026-11-01' }],
      [null, { maxAgeMinutes: 'abc' }],
      [[], {}],
      [{ timestamps: [] }, {}]
    ];
    for (const [cfg, f] of bad) expect(buildPlan(cfg as never, flags(f), false), JSON.stringify([cfg, f])).toHaveProperty('error');
  });
});
