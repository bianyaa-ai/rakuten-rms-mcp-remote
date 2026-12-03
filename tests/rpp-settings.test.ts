import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { resetOAuthStoreForTests } from '../src/oauth.js';
import { reconcileSettings } from '../src/rpp/settings.js';
import { previewChanges, type Operation } from '../src/rpp/preview.js';

// All fixtures are synthetic. No real store data, no network.
const ITEM_HEAD = 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,除外登録済み商品';
const KW_HEAD = 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,キーワード,キーワードCPC,目安CPC';
const EX_HEAD = 'コントロールカラム,商品管理番号';

const itemLine = (id: string, cpc: string, flag: string, price = '1000') =>
  `,${id},name-${id},${price},https://item.example/${id},${cpc},${flag}`;
const kwLine = (id: string, itemCpc: string, kw: string, kwCpc: string, sug = '') =>
  `,${id},name-${id},1000,https://item.example/${id},${itemCpc},${kw},${kwCpc},${sug}`;

const ITEM_CSV = [
  ITEM_HEAD,
  itemLine('a1', '22', 'No'), // registered, not excluded
  itemLine('a2', '', 'Yes'), // blank CPC, excluded + listed
  itemLine('a3', '20', 'Yes'), // flag Yes but NOT in list -> conflict, has CPC
  itemLine('a4', '24', 'No'), // flag No but listed -> conflict
  itemLine('a5', '', ''), // flag blank -> unknown
  itemLine('a6', '21', 'No'), // duplicate id, conflicting content
  itemLine('a6', '23', 'No'),
  itemLine('a7', '22', 'No') // keyword file says 24
].join('\n') + '\n';

const KW_CSV = [
  KW_HEAD,
  kwLine('a1', '22', 'shoes', '40', '55'),
  kwLine('a1', '22', 'boots', '', '60'), // blank keyword CPC (not 0)
  kwLine('a1', '22', 'dup', '45'), // duplicate key, conflicting
  kwLine('a1', '22', 'dup', '46'),
  kwLine('a2', '', 'sock', '71', '80'), // excluded item carrying keyword CPC
  kwLine('a7', '24', 'hat', '50'),
  kwLine('zz', '', 'ghost', '41') // item not in item settings
].join('\n') + '\n';

const EX_CSV = [EX_HEAD, ',a2', ',a4', ',missing-id'].join('\n') + '\n';

const texts = { itemSettingsCsv: ITEM_CSV, keywordSettingsCsv: KW_CSV, exclusionListCsv: EX_CSV };

// ---- minimal native reports (real header names, synthetic rows)
const METRICS = [
  'CTR(%)', 'クリック数(合計)', '実績額(合計)', 'CPC実績(合計)', 'クリック数(新規)', '実績額(新規)', 'CPC実績(新規)',
  'クリック数(既存)', '実績額(既存)', 'CPC実績(既存)', '売上金額(合計12時間)', '売上件数(合計12時間)',
  'CVR(合計12時間)(%)', 'ROAS(合計12時間)(%)', '注文獲得単価(合計12時間)', '売上金額(合計720時間)',
  '売上件数(合計720時間)', 'CVR(合計720時間)(%)', 'ROAS(合計720時間)(%)', '注文獲得単価(合計720時間)'
];
const COMMON = ['コントロールカラム', '日付', '商品ページURL', '商品管理番号', '商品名'];
const ITEM_REP_HEAD = [...COMMON, '入札単価', '商品CPC', ...METRICS];
const KW_REP_HEAD = [...COMMON, 'キーワード', '一括キーワード運用機能', '目安CPC', 'キーワードCPC', ...METRICS];
const q = (v: string) => `"${v}"`;
const PERIOD = '2026年11月01日～2026年11月28日';
const pre = (unit: string) =>
  [q('実行日時: 2026-11-29 09:01:14'), '', q('検索条件'), q(`集計単位: ${unit}`), q('集計期間: 全期間で集計 2026-11-01 - 2026-11-28'),
    q('■■■■■商品・キーワードCPCを設定される際にはここから上は行ごと削除してください■■■■■')];
const repRow = (head: string[], r: Record<string, string>) =>
  head.map((h) => q(h === '日付' ? PERIOD : (r[h] ?? ''))).join(',');
const m = (clicks: string, cost: string, s720: string, o720: string) => ({
  'クリック数(合計)': clicks, '実績額(合計)': cost, '売上金額(合計720時間)': s720, '売上件数(合計720時間)': o720
});
const ITEM_REPORT =
  [...pre('商品別'), ITEM_REP_HEAD.map(q).join(','),
    repRow(ITEM_REP_HEAD, { 商品管理番号: 'a1', ...m('100', '10000', '60000', '5') }),
    repRow(ITEM_REP_HEAD, { 商品管理番号: 'hist-item', ...m('10', '900', '0', '0') })].join('\n') + '\n';
const KW_REPORT =
  [...pre('キーワード'), KW_REP_HEAD.map(q).join(','),
    repRow(KW_REP_HEAD, { 商品管理番号: 'a1', キーワード: 'shoes', ...m('40', '4000', '24000', '2') }),
    repRow(KW_REP_HEAD, { 商品管理番号: 'a1', キーワード: 'hist-kw', ...m('5', '500', '0', '0') }),
    repRow(KW_REP_HEAD, { 商品管理番号: 'A1', キーワード: 'shoes', ...m('7', '700', '0', '0') })].join('\n') + '\n';

type Rec = Record<string, any>;
const rec = (arr: Rec[], id: string, kw?: string) =>
  arr.find((x) => x.productId === id && (kw === undefined || x.keyword === kw))!;

describe('rpp_settings_reconcile (synthetic, exact headers)', () => {
  const r = reconcileSettings(texts) as Rec;

  it('is read-only and reads the current CSVs as the source of truth', () => {
    expect(r).toMatchObject({ ok: true, readOnly: true, rakutenApiCalled: false, mutation: false });
    expect(r.sourceOfTruth).toContain('現在設定CSV');
    expect(r.summary.items).toBe(7);
    expect(r.summary.manualKeywordRows).toBe(6);
    expect(r.summary.exclusionListIds).toBe(3);
  });

  it('distinguishes registered CPC from blank (never 0)', () => {
    expect(rec(r.items, 'a1').itemCpc).toEqual({ status: 'registered', value: 22 });
    expect(rec(r.items, 'a2').itemCpc).toEqual({ status: 'not_registered_or_default', value: null });
    expect(rec(r.keywords, 'a1', 'boots').keywordCpc).toEqual({ status: 'not_registered_or_default', value: null });
    expect(rec(r.keywords, 'a1', 'shoes')).toMatchObject({ keywordCpc: { status: 'registered', value: 40 }, suggestedCpc: 55, keywordCpcVsItemCpc: 'keyword_above_item' });
  });

  it('reports mixed exclusion states from the Yes/No flag and the list', () => {
    const st = (id: string) => rec(r.items, id).exclusion;
    expect(st('a1')).toMatchObject({ flag: 'No', listedInExclusionList: false, status: 'not_excluded' });
    expect(st('a2')).toMatchObject({ flag: 'Yes', listedInExclusionList: true, status: 'excluded' });
    expect(st('a3')).toMatchObject({ flag: 'Yes', listedInExclusionList: false, status: 'conflict' });
    expect(st('a4')).toMatchObject({ flag: 'No', listedInExclusionList: true, status: 'conflict' });
    expect(st('a5')).toMatchObject({ flag: 'blank', status: 'unknown' });
    expect(r.summary.issueCounts.EXCLUSION_LIST_VS_FLAG_MISMATCH).toBe(2);
    expect(r.summary.issueCounts.EXCLUSION_FLAG_BLANK_OR_INVALID).toBe(1);
    expect(r.summary.issueCounts.EXCLUSION_ID_NOT_IN_ITEM_SETTINGS).toBe(1);
  });

  it('flags excluded items that carry CPC, duplicate/conflicting IDs and keyword rows without an item', () => {
    expect(rec(r.items, 'a2').issueCodes).toContain('EXCLUDED_ITEM_HAS_CPC'); // keyword CPC 71
    expect(rec(r.items, 'a3').issueCodes).toContain('EXCLUDED_ITEM_HAS_CPC'); // item CPC 20
    expect(rec(r.items, 'a6')).toMatchObject({ ambiguous: true, issueCodes: ['CONFLICTING_DUPLICATE_ID'] });
    expect(rec(r.keywords, 'a1', 'dup')).toMatchObject({ ambiguous: true, issueCodes: ['CONFLICTING_DUPLICATE_ID'] });
    expect(rec(r.keywords, 'zz', 'ghost').issueCodes).toContain('KEYWORD_ITEM_NOT_IN_ITEM_SETTINGS');
  });

  it('flags item CPC disagreement between the item and keyword files', () => {
    expect(rec(r.items, 'a7')).toMatchObject({ cpcSourcesDisagree: true });
    expect(rec(r.items, 'a7').issueCodes).toContain('ITEM_CPC_MISMATCH_BETWEEN_FILES');
    expect(rec(r.items, 'a1').cpcSourcesDisagree).toBe(false);
  });

  it('without reports, historical is no_report_provided and no totals are produced', () => {
    expect(rec(r.items, 'a1').historical).toEqual({ status: 'no_report_provided' });
    expect(r.summary.combinedTotals).toBeNull();
  });

  it('exact IDs only: A1 does not match a1; partial historical match keeps missing rows null (not zero)', () => {
    const j = reconcileSettings({ ...texts, itemReportCsv: ITEM_REPORT, keywordReportCsv: KW_REPORT }) as Rec;
    expect(j.ok).toBe(true);
    expect(rec(j.items, 'a1').historical).toMatchObject({ status: 'matched', clicks: 100, cost: 10000, observedAvgCpc: 100, orders: 5, sales: 60000 });
    expect(rec(j.items, 'a2').historical.status).toBe('no_report_row');
    expect(rec(j.items, 'a2').historical.clicks).toBeUndefined();
    expect(rec(j.keywords, 'a1', 'shoes').historical).toMatchObject({ status: 'matched', clicks: 40, cost: 4000 }); // NOT 47
    expect(rec(j.keywords, 'a1', 'boots').historical.status).toBe('no_report_row');
    expect(j.summary.itemHistorical).toMatchObject({ matched: 1, no_report_row: 5 });
    expect(j.summary.historicalOnlyItems).toBe(1);
    expect(j.historicalOnly.items[0]).toMatchObject({ productId: 'hist-item' });
    expect(j.historicalOnly.keywords.map((k: Rec) => `${k.productId}/${k.keyword}`).sort()).toEqual(['A1/shoes', 'a1/hist-kw']);
    expect(j.summary.issueCounts.HISTORICAL_ONLY_KEYWORD).toBe(2);
    expect(j.summary.issueCounts.CURRENT_ONLY_KEYWORD).toBeGreaterThan(0);
    // reports are joined separately, never summed
    expect(j.summary.combinedTotals).toBeNull();
    expect(JSON.stringify(j)).not.toContain('"totals"');
  });

  it('a report-bid / observed CPC never becomes a current setting', () => {
    const j = reconcileSettings({ ...texts, itemReportCsv: ITEM_REPORT }) as Rec;
    expect(rec(j.items, 'a2').itemCpc.value).toBeNull();
  });

  it('onlyWithIssues and limit bound the output', () => {
    const j = reconcileSettings({ ...texts, onlyWithIssues: true, limit: 2 }) as Rec;
    expect(j.items).toHaveLength(2);
    expect(j.itemsTruncated).toBe(true);
    expect(j.items.every((i: Rec) => i.issueCodes.length > 0)).toBe(true);
  });

  it('header-only files are valid', () => {
    const j = reconcileSettings({ itemSettingsCsv: ITEM_HEAD, keywordSettingsCsv: KW_HEAD, exclusionListCsv: EX_HEAD }) as Rec;
    expect(j).toMatchObject({ ok: true });
    expect(j.summary.items).toBe(0);
  });

  it('rejects files placed in the wrong slot', () => {
    for (const bad of [
      { ...texts, itemSettingsCsv: KW_CSV },
      { ...texts, keywordSettingsCsv: ITEM_CSV },
      { ...texts, exclusionListCsv: ITEM_CSV },
      { ...texts, itemSettingsCsv: 'a,b\n1,2\n' }
    ]) {
      const j = reconcileSettings(bad) as Rec;
      expect(j.ok).toBe(false);
      expect(j.errors.length).toBeGreaterThan(0);
    }
  });

  it('rejects a report of the wrong type, and a non-report', () => {
    expect((reconcileSettings({ ...texts, itemReportCsv: KW_REPORT }) as Rec).ok).toBe(false);
    expect((reconcileSettings({ ...texts, keywordReportCsv: ITEM_REPORT }) as Rec).ok).toBe(false);
    expect((reconcileSettings({ ...texts, itemReportCsv: 'x,y\n1,2\n' }) as Rec).ok).toBe(false);
  });

  it('warns on non-blank control cells and whitespace in IDs without interpreting them', () => {
    const j = reconcileSettings({
      ...texts,
      itemSettingsCsv: [ITEM_HEAD, `u,a1,n,1,u,22,No`, itemLine(' a1x', '22', 'No')].join('\n')
    }) as Rec;
    expect(j.summary.issueCounts.CONTROL_COLUMN_NOT_BLANK).toBe(1);
    expect(j.summary.issueCounts.ID_HAS_SURROUNDING_WHITESPACE).toBe(1);
    expect(rec(j.items, ' a1x')).toBeTruthy();
  });
});

describe('rpp_change_preview (synthetic)', () => {
  const run = (ops: Operation[], bounds?: { min?: number; max?: number }) =>
    previewChanges({ ...texts, proposedOperations: ops, cpcBounds: bounds }) as Rec;
  const codes = (op: Rec) => op.issues.map((i: Rec) => i.code);

  it('ready operation shows current vs proposed and a structured draft row without control values', () => {
    const j = run([{ op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 25 }], { min: 10, max: 100 });
    expect(j).toMatchObject({ ok: true, allValid: true, uploadFile: null, mutation: false, summary: { ready: 1, noop: 0, blocked: 0 } });
    expect(j.operations[0]).toMatchObject({ status: 'ready', current: { itemCpc: { value: 22 } }, proposed: { itemCpc: { value: 25 } } });
    expect(j.draftRows).toEqual([expect.objectContaining({ rowType: 'item_settings', productId: 'a1', change: 'set_item_cpc', controlColumn: null })]);
    expect(j.uploadTemplate.status).toBe('unconfirmed');
    expect(j.uploadTemplate.missingTemplateConfirmation.length).toBeGreaterThanOrEqual(5);
    expect(j.warnings.map((w: Rec) => w.code)).not.toContain('NO_CPC_BOUNDS_SUPPLIED');
  });

  it('never emits n/u/d control values or an upload file', () => {
    const j = run([
      { op: 'set_keyword_cpc', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40, proposedCpc: 45 },
      { op: 'register_exclusion', productId: 'a1', expectedCurrentlyExcluded: false }
    ]);
    const s = JSON.stringify(j.draftRows);
    expect(j.draftRows).toHaveLength(2);
    expect(j.draftRows.every((d: Rec) => d.controlColumn === null)).toBe(true);
    expect(s).not.toMatch(/"(n|u|d)"/);
    expect(JSON.stringify(j.uploadFile)).toBe('null');
  });

  it('filters no-ops and warns when bounds are not supplied', () => {
    const j = run([{ op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 22 }]);
    expect(j.operations[0].status).toBe('noop');
    expect(j.draftRows).toEqual([]);
    expect(j.warnings.map((w: Rec) => w.code)).toContain('NO_CPC_BOUNDS_SUPPLIED');
  });

  it('blocks stale expectations, unknown IDs and missing keyword rows; creates/deletes nothing silently', () => {
    const j = run([
      { op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 99, proposedCpc: 25 },
      { op: 'set_item_cpc', productId: 'nope', expectedCurrentCpc: null, proposedCpc: 25 },
      { op: 'set_keyword_cpc', productId: 'a1', keyword: 'absent', expectedCurrentCpc: null, proposedCpc: 50 },
      { op: 'remove_manual_keyword', productId: 'a1', keyword: 'absent', expectedCurrentCpc: null },
      { op: 'set_item_cpc', productId: 'a2', expectedCurrentCpc: 0, proposedCpc: 25 } // blank is not 0
    ]);
    expect(j.allValid).toBe(false);
    expect(j.draftRows).toEqual([]);
    expect(codes(j.operations[0])).toContain('STALE_EXPECTED_VALUE');
    expect(codes(j.operations[1])).toContain('UNKNOWN_PRODUCT_ID');
    expect(codes(j.operations[2])).toContain('KEYWORD_ROW_NOT_FOUND');
    expect(codes(j.operations[3])).toContain('KEYWORD_ROW_NOT_FOUND');
    expect(codes(j.operations[4])).toContain('STALE_EXPECTED_VALUE');
    expect(j.summary.blocked).toBe(5);
  });

  it('expects null for a blank CPC and allows setting it', () => {
    const j = run([{ op: 'set_item_cpc', productId: 'a2', expectedCurrentCpc: null, proposedCpc: 21 }]);
    expect(j.operations[0].status).toBe('ready');
    expect(codes(j.operations[0])).toContain('TARGET_ITEM_EXCLUDED');
  });

  it('enforces explicit bounds only; non-integer is a warning', () => {
    const j = run(
      [
        { op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 5 },
        { op: 'set_keyword_cpc', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40, proposedCpc: 500 },
        { op: 'set_keyword_cpc', productId: 'a7', keyword: 'hat', expectedCurrentCpc: 50, proposedCpc: 52.5 }
      ],
      { min: 10, max: 100 }
    );
    expect(codes(j.operations[0])).toContain('CPC_OUT_OF_BOUNDS');
    expect(codes(j.operations[1])).toContain('CPC_OUT_OF_BOUNDS');
    // a7: item CPC sources disagree only affects item ops; keyword op passes with a warning
    expect(j.operations[2].status).toBe('ready');
    expect(codes(j.operations[2])).toContain('NON_INTEGER_CPC');
    // observed 20-24 / 40-71 are not applied as limits
    const free = run([{ op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 500 }]);
    expect(free.operations[0].status).toBe('ready');
  });

  it('blocks item-CPC ops where the two current files disagree, and ambiguous IDs', () => {
    const j = run([
      { op: 'set_item_cpc', productId: 'a7', expectedCurrentCpc: 22, proposedCpc: 23 },
      { op: 'set_item_cpc', productId: 'a6', expectedCurrentCpc: 21, proposedCpc: 23 },
      { op: 'set_keyword_cpc', productId: 'a1', keyword: 'dup', expectedCurrentCpc: 45, proposedCpc: 47 }
    ]);
    expect(codes(j.operations[0])).toContain('CURRENT_SOURCES_DISAGREE');
    expect(codes(j.operations[1])).toContain('AMBIGUOUS_CURRENT_ID');
    expect(codes(j.operations[2])).toContain('AMBIGUOUS_CURRENT_ID');
  });

  it('detects duplicate and conflicting operations on one target and blocks all involved', () => {
    const a: Operation = { op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 25 };
    const b: Operation = { op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 26 };
    const dup = run([a, a]);
    expect(dup.operations.map((o: Rec) => codes(o))).toEqual([['DUPLICATE_OPERATION'], ['DUPLICATE_OPERATION']]);
    const conflict = run([a, b, { op: 'register_exclusion', productId: 'a1', expectedCurrentlyExcluded: false }]);
    expect(codes(conflict.operations[0])).toContain('CONFLICTING_OPERATIONS');
    expect(codes(conflict.operations[1])).toContain('CONFLICTING_OPERATIONS');
    expect(conflict.operations[2].status).toBe('ready'); // exclusion is a different target
    expect(conflict.allValid).toBe(false);
    const kwConflict = run([
      { op: 'set_keyword_cpc', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40, proposedCpc: 45 },
      { op: 'remove_manual_keyword', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40 }
    ]);
    expect(kwConflict.operations.every((o: Rec) => o.status === 'blocked')).toBe(true);
  });

  it('exclusion register/remove is separate from clearing CPC and from keyword rows', () => {
    const j = run([
      { op: 'register_exclusion', productId: 'a1', expectedCurrentlyExcluded: false },
      { op: 'remove_exclusion', productId: 'a2', expectedCurrentlyExcluded: true },
      { op: 'clear_item_cpc', productId: 'a1', expectedCurrentCpc: 22 },
      { op: 'remove_manual_keyword', productId: 'a1', keyword: 'boots', expectedCurrentCpc: null }
    ]);
    expect(j.operations.map((o: Rec) => o.status)).toEqual(['ready', 'ready', 'ready', 'ready']);
    expect(j.operations[0].proposed).toEqual({ excluded: true });
    expect(codes(j.operations[0])).toContain('EXCLUSION_DOES_NOT_REMOVE_CPC');
    expect(j.operations[0].target).toBeUndefined();
    expect(j.operations[2].proposed).toEqual({ itemCpc: { status: 'not_registered_or_default', value: null } });
    expect(codes(j.operations[2])).toContain('CLEAR_SEMANTICS_UNVERIFIED');
    expect(j.operations[3].proposed).toEqual({ keywordRow: { exists: false } });
    expect(j.draftRows.map((d: Rec) => d.rowType)).toEqual(['exclusion_list', 'exclusion_list', 'item_settings', 'manual_keyword']);
  });

  it('exclusion ops: stale expected state, conflict/unknown states and noop', () => {
    const j = run([
      { op: 'register_exclusion', productId: 'a2', expectedCurrentlyExcluded: false }, // actually excluded
      { op: 'register_exclusion', productId: 'a3', expectedCurrentlyExcluded: true }, // conflict
      { op: 'remove_exclusion', productId: 'a5', expectedCurrentlyExcluded: false } // unknown
    ]);
    expect(codes(j.operations[0])).toContain('STALE_EXPECTED_VALUE');
    expect(codes(j.operations[1])).toContain('EXCLUSION_STATE_NOT_CONFIRMED');
    expect(codes(j.operations[2])).toContain('EXCLUSION_STATE_NOT_CONFIRMED');
    const noop = run([{ op: 'register_exclusion', productId: 'a2', expectedCurrentlyExcluded: true }]);
    expect(noop.operations[0].status).toBe('noop');
  });

  it('add_manual_keyword is explicit: new row ready, same row noop, different CPC blocked', () => {
    const j = run([
      { op: 'add_manual_keyword', productId: 'a1', keyword: 'new-kw', proposedCpc: 45 },
      { op: 'add_manual_keyword', productId: 'a1', keyword: 'shoes', proposedCpc: 40 },
      { op: 'add_manual_keyword', productId: 'a1', keyword: 'boots', proposedCpc: 45 },
      { op: 'add_manual_keyword', productId: 'nope', keyword: 'x', proposedCpc: 45 }
    ]);
    expect(j.operations.map((o: Rec) => o.status)).toEqual(['ready', 'noop', 'blocked', 'blocked']);
    expect(codes(j.operations[2])).toContain('KEYWORD_ROW_ALREADY_EXISTS');
    expect(codes(j.operations[3])).toContain('UNKNOWN_PRODUCT_ID');
  });

  it('requires exact IDs: whitespace and case variants do not match', () => {
    const j = run([
      { op: 'set_item_cpc', productId: 'a1 ', expectedCurrentCpc: 22, proposedCpc: 25 },
      { op: 'set_item_cpc', productId: 'A1', expectedCurrentCpc: 22, proposedCpc: 25 }
    ]);
    expect(codes(j.operations[0])).toContain('INPUT_HAS_SURROUNDING_WHITESPACE');
    expect(codes(j.operations[1])).toContain('UNKNOWN_PRODUCT_ID');
  });

  it('invalid current CSVs yield ok:false with no draft rows', () => {
    const j = previewChanges({ ...texts, itemSettingsCsv: KW_CSV, proposedOperations: [{ op: 'register_exclusion', productId: 'a1', expectedCurrentlyExcluded: false }] }) as Rec;
    expect(j).toMatchObject({ ok: false, uploadFile: null });
    expect(j.draftRows).toBeUndefined();
  });
});

// ---------------- protocol level ----------------
const KEY = 'static-key-rpp-settings';
const realFetch = globalThis.fetch;
type RpcResult = { tools?: { name: string; annotations?: Rec; inputSchema?: Rec }[]; isError?: boolean; content?: { type: string; text: string }[] };

async function withServer<T>(fn: (rpc: (method: string, params?: unknown) => Promise<RpcResult>) => Promise<T>) {
  const server = buildApp().listen(0);
  const { port } = server.address() as { port: number };
  let id = 0;
  const rpc = async (method: string, params?: unknown): Promise<RpcResult> => {
    const res = await realFetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const json = text.trimStart().startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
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

describe('RPP settings tools over MCP', () => {
  beforeEach(() => {
    resetOAuthStoreForTests();
    process.env.RMS_MCP_OAUTH_PASSCODE = 'test-pass-123';
    process.env.RMS_MCP_API_KEY = KEY;
    process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tools/list publishes both tools read-only, with required CSV inputs and no write tools', async () => {
    await withServer(async (rpc) => {
      const tools = (await rpc('tools/list')).tools!;
      const names = tools.map((t) => t.name);
      expect(names).toContain('rpp_settings_reconcile');
      expect(names).toContain('rpp_change_preview');
      expect(names.filter((n) => /rpp_.*(set|write|upload|apply)/.test(n) && !['rpp_settings_reconcile', 'rpp_change_preview', 'rpp_get_item_settings', 'rpp_get_keyword_settings'].includes(n))).toEqual([]);
      for (const n of ['rpp_settings_reconcile', 'rpp_change_preview']) {
        const t = tools.find((x) => x.name === n)!;
        expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
        expect(t.inputSchema!.required).toEqual(expect.arrayContaining(['itemSettingsCsv', 'keywordSettingsCsv', 'exclusionListCsv']));
      }
      const prev = tools.find((x) => x.name === 'rpp_change_preview')!;
      expect(prev.inputSchema!.required).toContain('proposedOperations');
      expect(prev.inputSchema!.required ?? []).not.toContain('cpcBounds');
      const rec = tools.find((x) => x.name === 'rpp_settings_reconcile')!;
      expect(rec.inputSchema!.required).not.toContain('itemReportCsv');
      expect(rec.inputSchema!.properties.attributionWindow.default).toBe('720');
    });
  });

  it('tools/call reconcile with reports: no network, structured result', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('network must not be used');
    });
    await withServer(async (rpc) => {
      vi.stubGlobal('fetch', fetchSpy);
      const res = await rpc('tools/call', {
        name: 'rpp_settings_reconcile',
        arguments: { ...texts, itemReportCsv: ITEM_REPORT, keywordReportCsv: KW_REPORT }
      });
      expect(res.isError).toBeUndefined();
      const j = JSON.parse(res.content![0].text);
      expect(j).toMatchObject({ ok: true, readOnly: true, rakutenApiCalled: false, mutation: false });
      expect(rec(j.items, 'a1').historical.status).toBe('matched');
      expect(rec(j.items, 'a2').historical.status).toBe('no_report_row');
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('tools/call preview: ready, blocked and validation errors; no network', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('network must not be used');
    });
    await withServer(async (rpc) => {
      vi.stubGlobal('fetch', fetchSpy);
      const ok = await rpc('tools/call', {
        name: 'rpp_change_preview',
        arguments: {
          ...texts,
          cpcBounds: { min: 10 },
          proposedOperations: [{ op: 'set_keyword_cpc', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40, proposedCpc: 42 }]
        }
      });
      const j = JSON.parse(ok.content![0].text);
      expect(j).toMatchObject({ ok: true, allValid: true, uploadFile: null, mutation: false });
      expect(j.draftRows).toHaveLength(1);

      const blocked = JSON.parse(
        (await rpc('tools/call', {
          name: 'rpp_change_preview',
          arguments: { ...texts, proposedOperations: [{ op: 'set_item_cpc', productId: 'ghost', expectedCurrentCpc: null, proposedCpc: 30 }] }
        })).content![0].text
      );
      expect(blocked).toMatchObject({ ok: true, allValid: false, draftRows: [] });

      // unknown op, unknown field, missing expected value, empty list -> schema rejection
      for (const proposedOperations of [
        [{ op: 'delete_item', productId: 'a1' }],
        [{ op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 25, controlColumn: 'u' }],
        [{ op: 'set_item_cpc', productId: 'a1', proposedCpc: 25 }],
        []
      ]) {
        const bad = await rpc('tools/call', { name: 'rpp_change_preview', arguments: { ...texts, proposedOperations } });
        expect(bad.isError).toBe(true);
      }
      const wrongFile = await rpc('tools/call', {
        name: 'rpp_change_preview',
        arguments: { ...texts, exclusionListCsv: ITEM_CSV, proposedOperations: [{ op: 'register_exclusion', productId: 'a1', expectedCurrentlyExcluded: false }] }
      });
      expect(wrongFile.isError).toBe(true);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
