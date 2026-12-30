import { describe, expect, it } from 'vitest';
import { buildPlan } from '../local-tools/rpp-browser/batch.js';
import { freshModeError } from '../local-tools/rpp-browser/batch.js';
import { runFreshExports, type FreshOptions } from '../local-tools/rpp-browser/fresh.js';
import {
  HISTORY_TARGETS, type HistoryAdapter, type PageControl, type PageSnapshot, type RowSnapshot
} from '../local-tools/rpp-browser/history.js';
import {
  INSPECT_PAGES, runFormInspection, sanitizeItems, sanitizeLabel, type FormInspectAdapter, type RawForm
} from '../local-tools/rpp-browser/inspect.js';
import { INSPECT_JS } from '../local-tools/rpp-browser/snapshot-script.js';
import { KINDS, type Kind } from '../local-tools/rpp-browser/verify.js';
import { FILES, PERIOD, zipOf } from './helpers/rpp-fixtures.js';

// Offline. No browser, no network. The mock never generates anything: "new rows" simply appear in the
// second snapshot, as they would after the operator requested exports by hand.

const T0 = Date.parse('2026-11-30T13:00:00+09:00');
const SHOP = 'IWISS TOOLs 楽天市場店';
const DL: PageControl = { role: 'button', name: 'ダウンロード', visible: true, enabled: true };
const HEADER_ROWS = [
  ['ダウンロード日時', 'ステータス', 'ダウンロード', 'メニュー', 'ダウンロード名', '検索条件（パフォーマンスレポート）'],
  ['集計期間', '開始', '終了']
];
const REP: [string, string, string] = ['全期間で表示', '2026年11月01日', '2026年11月28日'];
const rowFor = (kind: Kind, ts: string, status = '完了', rep: [string, string, string] = REP): RowSnapshot => ({
  cells: [ts, status, 'ダウンロード', HISTORY_TARGETS[kind].menu, HISTORY_TARGETS[kind].name, ...(kind.endsWith('_report') ? rep : ['-', '-', '-'])],
  actions: status === '完了' ? [DL] : []
});
const kindOf = (cells: string[]): Kind => KINDS.find((k) => HISTORY_TARGETS[k].name === cells[4])!;
const snap = (rows: RowSnapshot[], over: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'https://ad.rms.rakuten.co.jp/rpp/download',
  controls: [{ role: 'button', name: 'IWISS TOOLs 楽天市場店様', visible: true, enabled: true }],
  tables: [{ headerRows: HEADER_ROWS, rows }],
  ...over
});
const OLD: RowSnapshot[] = KINDS.map((k) => rowFor(k, '2026-11-29 21:00:00'));
const NEW_TS: Record<Kind, string> = {
  item_report: '2026-11-30 13:10:01',
  keyword_report: '2026-11-30 13:11:02',
  item_settings: '2026-11-30 13:12:03',
  keyword_settings: '2026-11-30 13:13:04',
  exclusion_list: '2026-11-30 13:14:05'
};
const NEW = (): RowSnapshot[] => KINDS.map((k) => rowFor(k, NEW_TS[k]));

interface Cfg { yes?: boolean; tabs?: number; failKind?: Kind; swapAfterFirstClick?: PageSnapshot; minutesBetween?: number }
function mock(snaps: PageSnapshot[], cfg: Cfg = {}) {
  const calls = { goto: [] as string[], asks: 0, select: 0, snap: 0, click: [] as { kind: Kind; ts: string }[], inFlightMax: 0 };
  let swapped: PageSnapshot | undefined;
  let inFlight = 0;
  const adapter: HistoryAdapter = {
    goto: async (u) => { calls.goto.push(u); },
    // snapshot 0 = baseline; every later snapshot = after-requests state (last one repeats)
    snapshot: async () => swapped ?? snaps[Math.min(calls.snap++, snaps.length - 1)],
    clickRowAction: async (ref) => {
      inFlight++;
      calls.inFlightMax = Math.max(calls.inFlightMax, inFlight);
      const cur = swapped ?? snaps[snaps.length - 1];
      const r = cur.tables[ref.table].rows[ref.row];
      if (JSON.stringify(r.cells) !== JSON.stringify(ref.expectedCells)) throw new Error('row_changed');
      const kind = kindOf(r.cells);
      calls.click.push({ kind, ts: r.cells[0] });
      await Promise.resolve();
      inFlight--;
      if (cfg.swapAfterFirstClick) swapped = cfg.swapAfterFirstClick;
      if (cfg.failKind === kind) throw new Error('timeout');
      return { suggestedName: `${kind}.zip`, bytes: zipOf(kind) };
    },
    askOperator: async () => { calls.asks++; return cfg.yes ?? true; },
    selectHistoryPage: async () => {
      calls.select++;
      const n = cfg.tabs ?? 1;
      return n === 0 ? { ok: false, reason: 'history_tab_not_found', detail: 'none' } : n > 1 ? { ok: false, reason: 'history_tab_ambiguous', detail: `${n}` } : { ok: true };
    }
  };
  return { adapter, calls };
}
function run(snaps: PageSnapshot[], over: Partial<FreshOptions> = {}, cfg: Cfg = {}) {
  const saved: Record<string, string> = {};
  const m = mock(snaps, cfg);
  let t = 0; // 1st call = baseline time, 2nd = confirmation time
  const o: FreshOptions = {
    expectedShop: SHOP, kinds: [...KINDS], reportPeriod: PERIOD, termsConfirmed: true,
    save: async (k, text) => { saved[k] = text; return `mem://${k}`; },
    now: () => T0 + (t++ === 0 ? 0 : (cfg.minutesBetween ?? 20) * 60_000), ...over
  };
  return runFreshExports(m.adapter, o).then((r) => ({ r, saved, ...m }));
}
const BASE = () => snap(OLD);
const AFTER = () => snap([...NEW(), ...OLD]);

describe('--fresh-exports: baseline vs new rows', () => {
  it('automatically requests once and refreshes only the history until all files are ready', async () => {
    let requests = 0;
    let refreshes = 0;
    const pending = snap([rowFor('item_report', NEW_TS.item_report, '待機中'), ...OLD]);
    const { r, calls } = await run([BASE(), pending, AFTER()], {
      autoExport: {
        request: async () => { requests++; },
        refreshHistory: async () => { refreshes++; },
        wait: async () => {}
      }
    });
    expect(r.ok).toBe(true);
    expect(requests).toBe(1);
    expect(refreshes).toBe(1);
    expect(calls.asks).toBe(0);
    expect(calls.click.map(call => call.kind)).toEqual([...KINDS]);
  });

  it('downloads the one new row per kind, serially, with exactly two asks and no navigation', async () => {
    const { r, calls, saved } = await run([BASE(), AFTER()]);
    expect(r.ok).toBe(true);
    expect(calls.asks).toBe(2); // login/baseline + requests-done; never a second login
    expect(calls.select).toBe(2);
    expect(calls.goto).toEqual([]);
    expect(calls.click.map((c) => c.kind)).toEqual([...KINDS]);
    expect(calls.click.map((c) => c.ts)).toEqual(KINDS.map((k) => NEW_TS[k]));
    expect(calls.inFlightMax).toBe(1);
    expect(saved.item_report).toBe(FILES.item_report);
    if (r.ok) {
      expect(r.mode).toBe('fresh_exports');
      expect(r.files.map((f) => f.rowTimestamp)).toEqual(KINDS.map((k) => NEW_TS[k]));
    }
  });

  it('works for a subset of kinds and ignores new rows of other kinds', async () => {
    const { r, calls } = await run([BASE(), AFTER()], { kinds: ['item_report', 'keyword_report'] });
    expect(r.ok).toBe(true);
    expect(calls.click.map((c) => c.kind)).toEqual(['item_report', 'keyword_report']);
  });

  it('old rows (even complete, same period) are never chosen: no new row stops without a click', async () => {
    const { r, calls } = await run([BASE(), BASE()]);
    expect(r).toMatchObject({ ok: false, stage: 'item_report', reason: 'no_new_row' });
    expect(calls.click).toEqual([]);
  });

  it('a pending baseline row that completes later is still an old row, not new', async () => {
    const pendingBase = snap([rowFor('item_report', '2026-11-30 12:59:00', '処理中'), ...OLD.slice(1)]);
    const done = snap([rowFor('item_report', '2026-11-30 12:59:00', '完了'), ...OLD.slice(1)]);
    const { r, calls } = await run([pendingBase, done], { kinds: ['item_report'] });
    expect(r).toMatchObject({ ok: false, reason: 'no_new_row' });
    expect(calls.click).toEqual([]);
    // and with a real new row next to it, only the new one is taken
    const both = snap([rowFor('item_report', NEW_TS.item_report), rowFor('item_report', '2026-11-30 12:59:00'), ...OLD.slice(1)]);
    const ok = await run([pendingBase, both], { kinds: ['item_report'] });
    expect(ok.r.ok).toBe(true);
    expect(ok.calls.click.map((c) => c.ts)).toEqual([NEW_TS.item_report]);
  });

  it('a new row that is still pending stops without any download', async () => {
    const after = snap([...NEW().map((x) => (kindOf(x.cells) === 'keyword_settings' ? rowFor('keyword_settings', NEW_TS.keyword_settings, '処理中') : x)), ...OLD]);
    const { r, calls } = await run([BASE(), after]);
    expect(r).toMatchObject({ ok: false, stage: 'keyword_settings', reason: 'new_row_not_ready' });
    expect(calls.click).toEqual([]);
    if (!r.ok) expect(r.handoff.join(' ')).toContain('--at');
  });

  it('two new rows for one kind are ambiguous', async () => {
    const after = snap([rowFor('item_report', '2026-11-30 13:20:00'), ...NEW(), ...OLD]);
    const { r, calls } = await run([BASE(), after]);
    expect(r).toMatchObject({ ok: false, stage: 'item_report', reason: 'multiple_new_rows' });
    expect(calls.click).toEqual([]);
  });

  it('a new row with a different report period is rejected', async () => {
    const after = snap([rowFor('item_report', NEW_TS.item_report, '完了', ['全期間で表示', '2026年11月01日', '2026年11月27日']), ...NEW().slice(1), ...OLD]);
    const { r, calls } = await run([BASE(), after]);
    expect(r).toMatchObject({ ok: false, stage: 'item_report', reason: 'period_mismatch' });
    expect(calls.click).toEqual([]);
  });

  it('a new row outside the run window is stale', async () => {
    const after = snap([rowFor('item_report', '2026-11-30 10:00:00'), ...NEW().slice(1), ...OLD]);
    const { r } = await run([BASE(), after]);
    expect(r).toMatchObject({ ok: false, stage: 'item_report', reason: 'stale_snapshot' });
  });

  it('an identical duplicate of a baseline row is an identity collision', async () => {
    const after = snap([OLD[0], ...NEW(), ...OLD]);
    const { r, calls } = await run([BASE(), after]);
    expect(r).toMatchObject({ ok: false, reason: 'identity_collision' });
    expect(calls.click).toEqual([]);
  });
});

describe('--fresh-exports: fail-closed guards', () => {
  it('wrong store at baseline or after the requests', async () => {
    const wrong = (s: PageSnapshot) => ({ ...s, controls: [{ role: 'button', name: '別の店舗様', visible: true, enabled: true } as PageControl] });
    const a = await run([wrong(BASE()), AFTER()]);
    expect(a.r).toMatchObject({ ok: false, stage: 'baseline' });
    expect(a.calls.asks).toBe(1);
    const b = await run([BASE(), wrong(AFTER())]);
    expect(b.r).toMatchObject({ ok: false, stage: 'history' });
    expect(b.calls.click).toEqual([]);
  });

  it('missing or several history tabs stop at the first tab selection, before any snapshot', async () => {
    for (const tabs of [0, 2]) {
      const { r, calls } = await run([BASE(), AFTER()], {}, { tabs });
      expect(r).toMatchObject({ ok: false, stage: 'baseline' });
      expect(calls.snap).toBe(0);
    }
  });

  it('the run window expires between the two confirmations', async () => {
    const { r, calls } = await run([BASE(), AFTER()], { maxRunMinutes: 10 }, { minutesBetween: 20 });
    expect(r).toMatchObject({ ok: false, stage: 'requests', reason: 'run_window_exceeded' });
    expect(calls.select).toBe(1);
    expect(calls.click).toEqual([]);
  });

  it('a baseline row dated in the future is a clock ambiguity', async () => {
    const future = snap([rowFor('item_report', '2026-11-30 15:00:00'), ...OLD.slice(1)]);
    const { r } = await run([future, AFTER()], { kinds: ['item_report'] });
    expect(r).toMatchObject({ ok: false, stage: 'baseline', reason: 'clock_ambiguous' });
  });

  it('an enabled next-page control may hide rows: stop', async () => {
    const next: PageControl = { role: 'button', name: '次へ', visible: true, enabled: true };
    const a = await run([snap(OLD, { controls: [...BASE().controls, next] }), AFTER()]);
    expect(a.r).toMatchObject({ ok: false, reason: 'possible_pagination' });
    const b = await run([BASE(), snap([...NEW(), ...OLD], { controls: [...BASE().controls, next] })]);
    expect(b.r).toMatchObject({ ok: false, reason: 'possible_pagination' });
    expect(b.calls.click).toEqual([]);
    const disabled = await run([BASE(), snap([...NEW(), ...OLD], { controls: [...BASE().controls, { ...next, enabled: false }] })]);
    expect(disabled.r.ok).toBe(true);
  });

  it('a partial download failure stops and keeps the earlier files', async () => {
    const { r, calls, saved } = await run([BASE(), AFTER()], {}, { failKind: 'item_settings' });
    expect(r).toMatchObject({ ok: false, stage: 'item_settings', reason: 'download_failed' });
    if (!r.ok) expect(r.completed).toEqual(['item_report', 'keyword_report']);
    expect(Object.keys(saved)).toEqual(['item_report', 'keyword_report']);
    expect(calls.click.map((c) => c.kind)).toEqual(['item_report', 'keyword_report', 'item_settings']);
  });

  it('the pre-click recheck stops if the history changes after the first download', async () => {
    const changed = snap([rowFor('keyword_report', '2026-11-30 13:30:00'), ...AFTER().tables[0].rows]);
    const { r, calls } = await run([BASE(), AFTER()], {}, { swapAfterFirstClick: changed });
    expect(r).toMatchObject({ ok: false, stage: 'keyword_report', reason: 'history_changed' });
    expect(calls.click.map((c) => c.kind)).toEqual(['item_report']);
  });

  it('operator declining either prompt stops cleanly', async () => {
    const { r, calls } = await run([BASE(), AFTER()], {}, { yes: false });
    expect(r).toMatchObject({ ok: false, stage: 'login', reason: 'operator_declined' });
    expect(calls.snap).toBe(0);
  });

  it('preflight: terms flag, period and run window are required before any ask', async () => {
    for (const over of [{ termsConfirmed: false }, { reportPeriod: undefined }, { maxRunMinutes: 0 }, { maxRunMinutes: 181 }, { expectedShop: '' }] as Partial<FreshOptions>[]) {
      const { r, calls } = await run([BASE(), AFTER()], over);
      expect(r, JSON.stringify(over)).toMatchObject({ ok: false, stage: 'preflight' });
      expect(calls.asks).toBe(0);
    }
    const bad = await run([BASE(), AFTER()], { maxRunMinutes: 0 });
    expect(bad.r).toMatchObject({ reason: 'bad_run_window' });
    // settings-only runs need no period
    const s = await run([BASE(), AFTER()], { kinds: ['item_settings'], reportPeriod: undefined });
    expect(s.r.ok).toBe(true);
  });
});

describe('freshModeError (CLI flag combinations)', () => {
  const plan = (f: Record<string, unknown> = {}, cfg: Record<string, unknown> | null = null) =>
    buildPlan(cfg as never, { shop: SHOP, period: '2026-11-01:2026-11-28', at: [], ...f } as never, false) as Exclude<ReturnType<typeof buildPlan>, { error: string }>;
  it('accepts the plain command', () => {
    expect(freshModeError(plan(), { inventoryOnly: false, navigationFlag: undefined })).toBeNull();
    expect(freshModeError(plan(), { inventoryOnly: false, navigationFlag: 'manual' })).toBeNull();
  });
  it('rejects timestamps, window flags, direct navigation and inventory-only', () => {
    expect(freshModeError(plan({ at: ['item_report=2026-11-29 20:48:36'] }), { inventoryOnly: false, navigationFlag: undefined })).toContain('--at');
    expect(freshModeError(plan({ maxAgeMinutes: '120' }), { inventoryOnly: false, navigationFlag: undefined })).toContain('--max-age-minutes');
    expect(freshModeError(plan(), { inventoryOnly: false, navigationFlag: 'direct' })).toContain('manual');
    expect(freshModeError(plan(), { inventoryOnly: true, navigationFlag: undefined })).toContain('--inventory-only');
  });
});

describe('--inspect-report-form (sanitized, static, read-only)', () => {
  const RAW: RawForm = {
    url: 'https://ad.rms.rakuten.co.jp/rpp/reports',
    controls: [{ role: 'button', name: 'IWISS TOOLs 楽天市場店様', visible: true, enabled: true }],
    items: [
      { tag: 'select', type: '', role: '', label: '期間', visible: true, enabled: true, options: ['昨日', '過去7日間', 'a@b.example.com'] },
      { tag: 'input', type: 'text', role: '', label: '連絡先 foo@bar.jp 0123456789', visible: true, enabled: true },
      { tag: 'input', type: 'password', role: '', label: 'パスワード', visible: true, enabled: true },
      { tag: 'input', type: 'hidden', role: '', label: 'csrf_token', visible: false, enabled: true },
      { tag: 'input', type: 'file', role: '', label: '', visible: true, enabled: true },
      { tag: 'button', type: '', role: '', label: '作成'.repeat(100), visible: true, enabled: true, value: 'SECRET' } as never
    ]
  };
  function insp(raw: RawForm | Record<string, RawForm>, cfg: { yes?: boolean; sel?: { ok: false; reason: string; detail: string } } = {}) {
    const saved: Record<string, string> = {};
    const calls = { asks: 0, sel: [] as string[] };
    const a: FormInspectAdapter = {
      selectPage: async (p) => { calls.sel.push(p); return cfg.sel ?? { ok: true }; },
      inspectForm: async () => ('url' in raw ? raw : raw[calls.sel[calls.sel.length - 1]]),
      askOperator: async () => { calls.asks++; return cfg.yes ?? true; }
    };
    return { a, saved, calls, save: async (p: string, j: string) => { saved[p] = j; return `mem://${p}`; } };
  }

  it('records labels, types, roles and option labels only; drops password/hidden/file; redacts', async () => {
    const t = insp(RAW);
    const r = await runFormInspection(t.a, { expectedShop: SHOP, pages: ['reports'], termsConfirmed: true, save: t.save });
    expect(r.ok).toBe(true);
    const out = JSON.parse(t.saved.reports);
    expect(out.store).toBe('verified');
    expect(out.items).toHaveLength(3);
    expect(out.items[0]).toMatchObject({ tag: 'select', label: '期間', options: ['昨日', '過去7日間', '[redacted]'] });
    expect(out.items[1].label).toBe('連絡先 [redacted] [redacted]');
    expect(out.items[2].label.length).toBeLessThanOrEqual(81);
    const text = t.saved.reports;
    expect(text).not.toMatch(/SECRET|csrf|パスワード|foo@bar|0123456789/);
    expect(Object.keys(out.items[2]).sort()).toEqual(['enabled', 'label', 'role', 'tag', 'type', 'visible']);
  });

  it('asks once per page and saves one result per page', async () => {
    const t = insp({ reports: RAW, items: { ...RAW, url: 'https://ad.rms.rakuten.co.jp/rpp/items' }, exclude: { ...RAW, url: 'https://ad.rms.rakuten.co.jp/rpp/exclude' } });
    const r = await runFormInspection(t.a, { expectedShop: SHOP, pages: [...INSPECT_PAGES], termsConfirmed: true, save: t.save });
    expect(r.ok).toBe(true);
    expect(t.calls.asks).toBe(3);
    expect(Object.keys(t.saved)).toEqual(['reports', 'items', 'exclude']);
  });

  it('fails closed: wrong store, wrong page, wrong origin, declined, tab problems, terms, bad pages', async () => {
    const run = (t: ReturnType<typeof insp>, over = {}) => runFormInspection(t.a, { expectedShop: SHOP, pages: ['reports'], termsConfirmed: true, save: t.save, ...over });
    expect(await run(insp({ ...RAW, controls: [{ role: 'button', name: '別の店舗様', visible: true, enabled: true }] }))).toMatchObject({ ok: false });
    expect(await run(insp({ ...RAW, url: 'https://ad.rms.rakuten.co.jp/rpp/items' }))).toMatchObject({ ok: false, reason: 'wrong_page' });
    expect(await run(insp({ ...RAW, url: 'https://evil.example.com/rpp/reports' }))).toMatchObject({ ok: false, reason: 'wrong_origin' });
    expect(await run(insp(RAW, { yes: false }))).toMatchObject({ ok: false, reason: 'operator_declined' });
    expect(await run(insp(RAW, { sel: { ok: false, reason: 'history_tab_ambiguous', detail: '2' } }))).toMatchObject({ ok: false, reason: 'history_tab_ambiguous' });
    const noTerms = insp(RAW);
    expect(await run(noTerms, { termsConfirmed: false })).toMatchObject({ ok: false, reason: 'permission_not_confirmed' });
    expect(noTerms.calls.asks).toBe(0);
    expect(await run(insp(RAW), { pages: ['campaigns'] })).toMatchObject({ ok: false, reason: 'bad_pages' });
    expect(await run(insp(RAW), { pages: ['reports', 'reports'] })).toMatchObject({ ok: false, reason: 'bad_pages' });
  });

  it('sanitizers handle junk input', () => {
    expect(sanitizeLabel(undefined)).toBe('');
    expect(sanitizeItems('x')).toEqual([]);
    expect(sanitizeItems([null, 5, { tag: 'a' }])).toHaveLength(1);
    expect(sanitizeLabel('my token=abcdef here')).toBe('my [redacted] here');
  });

  it('the in-page script is read-only: no values, html, href, cookies, storage, clicks, network', () => {
    for (const bad of [/\.value\b/, /innerHTML/, /outerHTML/, /\.href\b/, /cookie/i, /localStorage/, /sessionStorage/, /\.click\(/, /fetch\(/, /XMLHttpRequest/, /dispatchEvent/, /\.focus\(/, /\.submit\(/, /\.search\b/]) expect(INSPECT_JS, String(bad)).not.toMatch(bad);
  });
});
