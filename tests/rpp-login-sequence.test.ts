import { describe, expect, it } from 'vitest';
import { freshPreflight, runFreshExports } from '../local-tools/rpp-browser/fresh.js';
import { inspectPreflight, runFormInspection, type FormInspectAdapter, type RawForm } from '../local-tools/rpp-browser/inspect.js';
import { R_LOGIN_URL, shouldOpenLogin, type LoginGateInput } from '../local-tools/rpp-browser/login.js';
import {
  EXPORT_STEPS, rehearseExportSequence, type FormReadback, type RehearsalUi, type UiControl
} from '../local-tools/rpp-browser/export-sequence.js';
import type { PageName } from '../local-tools/rpp-browser/guards.js';
import {
  HISTORY_TARGETS, type HistoryAdapter, type PageControl, type PageSnapshot, type RowSnapshot
} from '../local-tools/rpp-browser/history.js';
import { KINDS, type Kind } from '../local-tools/rpp-browser/verify.js';
import { PERIOD, zipOf } from './helpers/rpp-fixtures.js';

const SHOP = 'IWISS TOOLs 楽天市場店';

describe('R-Login gate (opened once at launch, never in invalid or dry runs)', () => {
  const ok: LoginGateInput = { mode: 'fresh', navigation: 'manual', inventoryOnly: false, termsConfirmed: true, optOut: false, valid: true };
  it('is the official R-Login URL', () => {
    expect(R_LOGIN_URL).toBe('https://glogin.rms.rakuten.co.jp/');
  });
  it('opens for valid, terms-confirmed fresh / inspect / manual-history runs', () => {
    expect(shouldOpenLogin(ok)).toBe(true);
    expect(shouldOpenLogin({ ...ok, mode: 'inspect' })).toBe(true);
    expect(shouldOpenLogin({ ...ok, mode: 'history' })).toBe(true);
  });
  it('never opens without the terms flag, after a failed validation, after opt-out, or in a dry run', () => {
    expect(shouldOpenLogin({ ...ok, termsConfirmed: false })).toBe(false);
    expect(shouldOpenLogin({ ...ok, valid: false })).toBe(false);
    expect(shouldOpenLogin({ ...ok, optOut: true })).toBe(false);
    expect(shouldOpenLogin({ ...ok, mode: 'history', inventoryOnly: true })).toBe(false);
  });
  it('legacy direct mode is untouched', () => {
    expect(shouldOpenLogin({ ...ok, mode: 'history', navigation: 'direct' })).toBe(false);
  });
  it('pre-launch validation reuses the run validation', () => {
    const f = { expectedShop: SHOP, kinds: ['item_report'] as Kind[], reportPeriod: PERIOD, termsConfirmed: true };
    expect(freshPreflight(f)).toBeNull();
    expect(freshPreflight({ ...f, reportPeriod: undefined })).toMatchObject({ reason: 'expected_period_missing' });
    expect(freshPreflight({ ...f, termsConfirmed: false })).toMatchObject({ reason: 'permission_not_confirmed' });
    expect(freshPreflight({ ...f, maxRunMinutes: 999 })).toMatchObject({ reason: 'bad_run_window' });
    expect(inspectPreflight({ expectedShop: SHOP, pages: ['reports', 'items', 'exclude'], termsConfirmed: true })).toBeNull();
    expect(inspectPreflight({ expectedShop: SHOP, pages: [], termsConfirmed: true })).toMatchObject({ reason: 'bad_pages' });
    expect(inspectPreflight({ expectedShop: '', pages: ['reports'], termsConfirmed: true })).toMatchObject({ reason: 'expected_shop_missing' });
  });
});

describe('inspect prompts for the operator', () => {
  it('walks three screens in order, one prompt each, in plain Japanese with step numbers', async () => {
    const asked: string[] = [];
    const cur: string[] = [];
    const a: FormInspectAdapter = {
      selectPage: async (p) => { cur.push(p); return { ok: true }; },
      inspectForm: async () => ({ url: `https://ad.rms.rakuten.co.jp/rpp/${cur[cur.length - 1]}`, controls: [{ role: 'button', name: `${SHOP}様`, visible: true, enabled: true }], items: [] }) as RawForm,
      askOperator: async (m) => { asked.push(m); return true; }
    };
    const files: string[] = [];
    const r = await runFormInspection(a, { expectedShop: SHOP, pages: ['reports', 'items', 'exclude'], termsConfirmed: true, save: async (p) => { files.push(`form-${p}.json`); return `form-${p}.json`; } });
    expect(r.ok).toBe(true);
    expect(asked).toHaveLength(3);
    expect(asked[0]).toContain('【1/3】');
    expect(asked[0]).toContain('ご自身で楽天RMSにログイン');
    expect(asked[1]).toContain('【2/3】');
    expect(asked[1]).toContain('同じブラウザ');
    expect(asked[2]).toContain('/rpp/exclude');
    expect(files).toEqual(['form-reports.json', 'form-items.json', 'form-exclude.json']);
  });
});

// ---------- mock-only five-export sequence ----------
interface Faults {
  controls?: Record<string, Partial<UiControl>>;
  badReadback?: boolean;
  clicks?: Record<string, 'unclear'>;
  noNavigate?: boolean;
  store?: string | null;
  declineOpen?: boolean;
  startPage?: PageName;
  mockOnly?: boolean;
}
function ui(f: Faults = {}, onSubmit: (label: string) => void = () => undefined) {
  const s = { page: (f.startPage ?? 'reports') as PageName | null, agg: null as string | null, mode: null as string | null, start: null as string | null, end: null as string | null, all: false };
  const log = { clicks: [] as string[], opens: [] as PageName[], goto: 0 };
  const submits = EXPORT_STEPS.map((x) => x.submitLabel);
  const u: RehearsalUi = {
    mockOnly: (f.mockOnly ?? true) as true,
    currentPage: async () => s.page,
    storeName: async () => (f.store === undefined ? `${SHOP}様` : f.store),
    control: async (label) => ({ matches: 1, visible: true, enabled: true, ...(f.controls?.[label] ?? {}) }),
    choose: async (g, l) => { if (g === '集計単位') s.agg = l; else s.mode = l; },
    setDates: async (a, b) => { s.start = a; s.end = b; },
    selectAllColumns: async () => { s.all = true; },
    readback: async (): Promise<FormReadback> => ({ aggregation: s.agg, periodMode: s.mode, start: f.badReadback ? '2026-11-02' : s.start, end: s.end, allColumnsSelected: s.all }),
    click: async (label) => {
      log.clicks.push(label);
      if (f.clicks?.[label]) return f.clicks[label];
      if (submits.includes(label)) { onSubmit(label); if (!f.noNavigate) s.page = 'download'; }
      return 'done';
    },
    requestHumanToOpen: async (p) => { log.opens.push(p); if (f.declineOpen) return false; s.page = p; if (p === 'reports') { s.agg = null; s.mode = null; s.start = null; s.end = null; s.all = false; } return true; }
  };
  return { u, log };
}
const opts = { expectedShop: SHOP, kinds: [...KINDS], reportPeriod: PERIOD, termsConfirmed: true };

describe('mock-only five-export sequence (exact visible labels, verify before every submit)', () => {
  it('uses the exact labels, in the observed order, each submit once', async () => {
    const { u, log } = ui();
    const r = await rehearseExportSequence(u, opts);
    expect(r.ok).toBe(true);
    expect(EXPORT_STEPS.map((s) => s.submitLabel)).toEqual([
      '全商品レポートダウンロード', '全キーワードレポートダウンロード', '登録済み商品全件ダウンロード', '手動登録済みキーワード全件ダウンロード', '全除外商品ダウンロード'
    ]);
    expect(log.clicks).toEqual([
      'この条件で検索', '全商品レポートダウンロード',
      'この条件で検索', '全キーワードレポートダウンロード',
      '登録済み商品全件ダウンロード', '手動登録済みキーワード全件ダウンロード', '全除外商品ダウンロード'
    ]);
    expect(log.opens).toEqual(['reports', 'items', 'items', 'exclude']); // the human opens pages; the helper never navigates
    if (r.ok) expect(r.submitted).toEqual([...KINDS]);
  });

  it('subsets keep the canonical order; settings-only needs no period', async () => {
    const { u, log } = ui({ startPage: 'items' });
    const r = await rehearseExportSequence(u, { ...opts, kinds: ['keyword_settings', 'item_settings'], reportPeriod: undefined });
    expect(r.ok).toBe(true);
    expect(log.clicks).toEqual(['登録済み商品全件ダウンロード', '手動登録済みキーワード全件ダウンロード']);
  });

  it('refuses a non-mock UI, a missing period and a missing terms flag before touching anything', async () => {
    for (const [f, o, reason] of [
      [{ mockOnly: false }, {}, 'not_a_mock'],
      [{}, { reportPeriod: undefined }, 'expected_period_missing'],
      [{}, { termsConfirmed: false }, 'permission_not_confirmed']
    ] as [Faults, object, string][]) {
      const { u, log } = ui(f);
      expect(await rehearseExportSequence(u, { ...opts, ...o })).toMatchObject({ ok: false, stage: 'preflight', reason });
      expect(log.clicks).toEqual([]);
    }
  });

  it('wrong store, wrong page after the human step, or a declined open stop with no click', async () => {
    const a = ui({ store: '別店舗様' });
    expect(await rehearseExportSequence(a.u, opts)).toMatchObject({ ok: false, reason: 'wrong_store' });
    expect(a.log.clicks).toEqual([]);
    const b = ui({ declineOpen: true, startPage: 'download' });
    expect(await rehearseExportSequence(b.u, opts)).toMatchObject({ ok: false, reason: 'operator_declined' });
    expect(b.log.clicks).toEqual([]);
  });

  it('a missing, duplicated or disabled control stops before any click', async () => {
    for (const [label, over, reason] of [
      ['この条件で検索', { matches: 0 }, 'control_missing'],
      ['全商品レポートダウンロード', { matches: 2 }, 'control_ambiguous'],
      ['商品別', { enabled: false }, 'control_not_usable'],
      ['全てを選択', { visible: false }, 'control_not_usable']
    ] as [string, Partial<UiControl>, string][]) {
      const { u, log } = ui({ controls: { [label]: over } });
      const r = await rehearseExportSequence(u, opts);
      expect(r, label).toMatchObject({ ok: false, reason });
      if (label !== '全商品レポートダウンロード') expect(log.clicks).toEqual([]);
      expect(log.clicks).not.toContain('全商品レポートダウンロード');
    }
  });

  it('a readback that differs from the request stops before search and before submit', async () => {
    const { u, log } = ui({ badReadback: true });
    expect(await rehearseExportSequence(u, opts)).toMatchObject({ ok: false, stage: 'item_report', reason: 'readback_mismatch', submitted: [] });
    expect(log.clicks).toEqual([]);
  });

  it('an unclear search outcome stops without submitting or retrying', async () => {
    const { u, log } = ui({ clicks: { 'この条件で検索': 'unclear' } });
    const r = await rehearseExportSequence(u, opts);
    expect(r).toMatchObject({ ok: false, reason: 'unclear_send_outcome', possiblySent: null });
    expect(log.clicks).toEqual(['この条件で検索']);
  });

  it('an unclear submit is reported as possibly sent and is never repeated', async () => {
    const { u, log } = ui({ clicks: { 全キーワードレポートダウンロード: 'unclear' } });
    const r = await rehearseExportSequence(u, opts);
    expect(r).toMatchObject({ ok: false, stage: 'keyword_report', reason: 'unclear_send_outcome', submitted: ['item_report'], possiblySent: 'keyword_report' });
    expect(log.clicks.filter((c) => c === '全キーワードレポートダウンロード')).toHaveLength(1);
    expect(log.clicks).not.toContain('登録済み商品全件ダウンロード');
  });

  it('no move to the history after a submit counts as unclear and stops', async () => {
    const { u, log } = ui({ noNavigate: true });
    const r = await rehearseExportSequence(u, opts);
    expect(r).toMatchObject({ ok: false, stage: 'item_report', reason: 'unclear_send_outcome', possiblySent: 'item_report' });
    expect(log.clicks.filter((c) => c === '全商品レポートダウンロード')).toHaveLength(1);
  });
});

describe('rehearsal feeds the existing fresh selection only through mocks', () => {
  it('requests made in the mock appear as exactly one new row per kind and are downloaded once', async () => {
    const T0 = Date.parse('2026-11-30T14:00:00+09:00');
    const HEADER = [
      ['ダウンロード日時', 'ステータス', 'ダウンロード', 'メニュー', 'ダウンロード名', '検索条件（パフォーマンスレポート）'],
      ['集計期間', '開始', '終了']
    ];
    const DL: PageControl = { role: 'button', name: 'ダウンロード', visible: true, enabled: true };
    const rowFor = (kind: Kind, ts: string): RowSnapshot => ({
      cells: [ts, '完了', 'ダウンロード', HISTORY_TARGETS[kind].menu, HISTORY_TARGETS[kind].name, ...(kind.endsWith('_report') ? ['全期間で表示', '2026年11月01日', '2026年11月28日'] : ['-', '-', '-'])],
      actions: [DL]
    });
    const rows: RowSnapshot[] = KINDS.map((k) => rowFor(k, '2026-11-29 21:00:00'));
    let minute = 10;
    const byLabel = new Map(EXPORT_STEPS.map((x) => [x.submitLabel, x.kind]));
    const m = ui({}, (label) => { rows.unshift(rowFor(byLabel.get(label)!, `2026-11-30 14:${String(minute++).padStart(2, '0')}:00`)); });
    let asks = 0;
    const clicked: Kind[] = [];
    const a: HistoryAdapter = {
      goto: async () => { throw new Error('no navigation'); },
      snapshot: async (): Promise<PageSnapshot> => ({
        url: 'https://ad.rms.rakuten.co.jp/rpp/download',
        controls: [{ role: 'button', name: `${SHOP}様`, visible: true, enabled: true }],
        tables: [{ headerRows: HEADER, rows: rows.map((r) => ({ cells: [...r.cells], actions: r.actions })) }]
      }),
      clickRowAction: async (ref) => {
        const kind = KINDS.find((k) => HISTORY_TARGETS[k].name === ref.expectedCells[4])!;
        clicked.push(kind);
        return { suggestedName: `${kind}.zip`, bytes: zipOf(kind) };
      },
      askOperator: async () => {
        asks++;
        if (asks === 2) expect((await rehearseExportSequence(m.u, opts)).ok).toBe(true); // stands in for the human's requests
        return true;
      },
      selectHistoryPage: async () => ({ ok: true })
    };
    let t = 0;
    const r = await runFreshExports(a, {
      expectedShop: SHOP, kinds: [...KINDS], reportPeriod: PERIOD, termsConfirmed: true, save: async (k) => `mem://${k}`,
      now: () => T0 + (t++ === 0 ? 0 : 15 * 60_000)
    });
    expect(r.ok).toBe(true);
    expect(asks).toBe(2);
    expect(clicked).toEqual([...KINDS]);
    expect(m.log.clicks.filter((c) => byLabel.has(c))).toHaveLength(5);
  });
});
