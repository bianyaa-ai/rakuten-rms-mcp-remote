import { parseCsvWithLines } from "./csv.js";
import {
  MAX_CSV_CHARS,
  MAX_ROWS,
  analyzeRppCsv,
  type AnalyzeResult,
  type AttributionChoice,
  type GroupResult
} from "./analyze.js";

/**
 * Current RPP settings (CPC / manual keywords / exclusions) as downloaded from
 * RMS, plus a read-only reconciliation against optional native reports.
 *
 * The CURRENT settings CSVs are the only source of truth for what is set.
 * Report bids (入札単価), observed CPC (実績額/クリック数) and 目安CPC are never
 * used as settings. Pure functions: no I/O, no network, no mutation.
 */

export const ITEM_SETTINGS_HEADERS = [
  "コントロールカラム",
  "商品管理番号",
  "商品名",
  "価格",
  "商品URL",
  "商品CPC",
  "除外登録済み商品"
] as const;
export const KEYWORD_SETTINGS_HEADERS = [
  "コントロールカラム",
  "商品管理番号",
  "商品名",
  "価格",
  "商品URL",
  "商品CPC",
  "キーワード",
  "キーワードCPC",
  "目安CPC"
] as const;
export const EXCLUSION_LIST_HEADERS = ["コントロールカラム", "商品管理番号"] as const;

export type Severity = "error" | "warning" | "info";

export interface SettingsIssue {
  code: string;
  severity: Severity;
  message: string;
  productId?: string;
  keyword?: string;
  lines?: { file: string; line: number }[];
}

/**
 * A CPC cell from a current-settings CSV. A blank cell is NOT zero and is NOT
 * asserted to mean "default": it only means the CSV carries no registered value.
 */
export type CpcState =
  | { status: "registered"; value: number }
  | { status: "not_registered_or_default"; value: null }
  | { status: "invalid"; value: null; raw: string };

export type ExclusionFlag = "Yes" | "No" | "blank" | "invalid";
export type ExclusionStatus = "excluded" | "not_excluded" | "conflict" | "unknown";

export interface ItemEntry {
  productId: string;
  name: string | null;
  price: string | null;
  url: string | null;
  itemCpc: CpcState;
  exclusionFlag: ExclusionFlag;
  listedInExclusionList: boolean;
  exclusionStatus: ExclusionStatus;
  /** duplicate/conflicting rows: excluded from joins and from change preview */
  ambiguous: boolean;
  lines: number[];
  keywordRowCount: number;
  /** distinct 商品CPC states written in the keyword file for this item */
  itemCpcInKeywordFile: CpcState[];
  /** item file vs keyword file (or keyword rows among themselves) disagree */
  cpcSourcesDisagree: boolean;
}

export interface KeywordEntry {
  productId: string;
  keyword: string;
  itemCpcInKeywordFile: CpcState;
  keywordCpc: CpcState;
  suggestedCpc: number | null;
  ambiguous: boolean;
  lines: number[];
}

export interface FileMeta {
  headerLine: number;
  preambleRowCount: number;
  dataRows: number;
  extraColumns: string[];
}

export interface CurrentSettings {
  items: Map<string, ItemEntry>;
  keywords: Map<string, KeywordEntry>;
  exclusionList: Map<string, number[]>;
  issues: SettingsIssue[];
  files: { itemSettings: FileMeta; keywordSettings: FileMeta; exclusionList: FileMeta };
}

export interface SettingsTexts {
  itemSettingsCsv: string;
  keywordSettingsCsv: string;
  exclusionListCsv: string;
}

export const kwKey = (productId: string, keyword: string) => `${productId}\u0000${keyword}`;

// ------------------------------------------------------------------ parsing

interface Table {
  meta: FileMeta;
  header: string[];
  rows: { cells: string[]; line: number }[];
}

function readTable(
  label: string,
  text: string,
  required: readonly string[],
  exactColumns: number | null,
  rejectHeader: string | null,
  errors: string[],
  issues: SettingsIssue[]
): Table | null {
  if (text.length > MAX_CSV_CHARS) {
    errors.push(`${label}: CSVが大きすぎます（上限 ${MAX_CSV_CHARS} 文字）`);
    return null;
  }
  let parsed: { rows: string[][]; lines: number[] };
  try {
    parsed = parseCsvWithLines(text);
  } catch (e) {
    errors.push(`${label}: ${e instanceof Error ? e.message : "CSVを解析できません"}`);
    return null;
  }
  let h = -1;
  for (let i = 0; i < Math.min(parsed.rows.length, 50); i++) {
    const cells = parsed.rows[i].map((c) => c.trim());
    if (required.every((r) => cells.includes(r))) {
      h = i;
      break;
    }
  }
  if (h < 0) {
    errors.push(`${label}: 必須ヘッダー行が見つかりません。期待するヘッダー: ${required.join(",")}`);
    return null;
  }
  const header = parsed.rows[h].map((c) => c.trim());
  if (new Set(header).size !== header.length) {
    errors.push(`${label}: ヘッダーに重複した列名があります`);
    return null;
  }
  if (exactColumns !== null && header.length !== exactColumns) {
    errors.push(
      `${label}: 列数が ${header.length} です（${exactColumns} 列のはず）。別種のCSVが渡された可能性があります`
    );
    return null;
  }
  if (rejectHeader !== null && header.includes(rejectHeader)) {
    errors.push(`${label}: 「${rejectHeader}」列があります。別種のCSVが渡された可能性があります`);
    return null;
  }
  const dataRows = parsed.rows.slice(h + 1);
  if (dataRows.length > MAX_ROWS) {
    errors.push(`${label}: 行数が多すぎます（上限 ${MAX_ROWS} 行）`);
    return null;
  }
  const extraColumns = header.filter((c) => !required.includes(c));
  if (extraColumns.length > 0)
    issues.push({
      code: "EXTRA_COLUMNS",
      severity: "warning",
      message: `${label}: 想定外の列は読み飛ばします: ${extraColumns.join(", ")}`
    });
  return {
    header,
    meta: { headerLine: parsed.lines[h], preambleRowCount: h, dataRows: dataRows.length, extraColumns },
    rows: dataRows.map((cells, i) => ({ cells, line: parsed.lines[h + 1 + i] }))
  };
}

export function parseCpc(raw: string): CpcState {
  const t = raw.trim().replace(/,/g, "");
  if (t === "") return { status: "not_registered_or_default", value: null };
  if (/^-?\d+(\.\d+)?$/.test(t)) return { status: "registered", value: Number(t) };
  return { status: "invalid", value: null, raw };
}

export const cpcEquals = (a: CpcState, b: CpcState): boolean =>
  a.status === b.status && a.value === b.value;

export function describeCpc(c: CpcState): string {
  return c.status === "registered" ? String(c.value) : c.status === "invalid" ? `invalid:${c.raw}` : "空欄";
}

function parseFlag(raw: string): ExclusionFlag {
  if (raw === "Yes") return "Yes";
  if (raw === "No") return "No";
  return raw.trim() === "" ? "blank" : "invalid";
}

const blankToNull = (s: string): string | null => (s.trim() === "" ? null : s);

// ------------------------------------------------------------------ loader

export function loadCurrentSettings(
  texts: SettingsTexts
): { ok: true; data: CurrentSettings } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const issues: SettingsIssue[] = [];
  const IT = "商品設定CSV";
  const KW = "キーワード設定CSV";
  const EX = "除外リストCSV";
  const itemT = readTable(IT, texts.itemSettingsCsv, ITEM_SETTINGS_HEADERS, null, "キーワード", errors, issues);
  const kwT = readTable(KW, texts.keywordSettingsCsv, KEYWORD_SETTINGS_HEADERS, null, null, errors, issues);
  const exT = readTable(EX, texts.exclusionListCsv, EXCLUSION_LIST_HEADERS, EXCLUSION_LIST_HEADERS.length, null, errors, issues);
  if (errors.length > 0 || !itemT || !kwT || !exT) return { ok: false, errors };

  const cell = (t: Table, r: { cells: string[] }, name: string) => r.cells[t.header.indexOf(name)] ?? "";
  const at = (file: string, line: number) => [{ file, line }];
  const checkRow = (file: string, t: Table, r: { cells: string[]; line: number }, id: string, keyword?: string) => {
    const base = { productId: id, keyword, lines: at(file, r.line) };
    if (r.cells.length !== t.header.length)
      issues.push({ code: "ROW_COLUMN_COUNT_MISMATCH", severity: "warning", message: `${file}: ${r.line} 行目の列数が ${r.cells.length}（ヘッダー ${t.header.length}）`, ...base });
    const ctl = cell(t, r, "コントロールカラム");
    if (ctl.trim() !== "")
      issues.push({ code: "CONTROL_COLUMN_NOT_BLANK", severity: "warning", message: `${file}: ${r.line} 行目のコントロールカラムが空欄ではありません（値 "${ctl}"。解釈しません）`, ...base });
    if (id !== id.trim())
      issues.push({ code: "ID_HAS_SURROUNDING_WHITESPACE", severity: "warning", message: `${file}: ${r.line} 行目の商品管理番号の前後に空白があります。そのまま（完全一致で）扱います`, ...base });
  };

  // ---- exclusion list
  const exclusionList = new Map<string, number[]>();
  for (const r of exT.rows) {
    const id = cell(exT, r, "商品管理番号");
    checkRow(EX, exT, r, id);
    if (id.trim() === "") {
      issues.push({ code: "BLANK_PRODUCT_ID", severity: "error", message: `${EX}: ${r.line} 行目の商品管理番号が空です`, lines: at(EX, r.line) });
      continue;
    }
    exclusionList.set(id, [...(exclusionList.get(id) ?? []), r.line]);
  }
  for (const [id, lines] of exclusionList)
    if (lines.length > 1)
      issues.push({ code: "DUPLICATE_ID", severity: "warning", message: `${EX}: 商品管理番号 "${id}" が ${lines.length} 回あります（同一内容の重複）`, productId: id, lines: lines.map((l) => ({ file: EX, line: l })) });

  // ---- item settings
  const items = new Map<string, ItemEntry>();
  const itemSigs = new Map<string, Set<string>>();
  for (const r of itemT.rows) {
    const id = cell(itemT, r, "商品管理番号");
    checkRow(IT, itemT, r, id);
    if (id.trim() === "") {
      issues.push({ code: "BLANK_PRODUCT_ID", severity: "error", message: `${IT}: ${r.line} 行目の商品管理番号が空です`, lines: at(IT, r.line) });
      continue;
    }
    const sig = JSON.stringify(ITEM_SETTINGS_HEADERS.slice(1).map((h) => cell(itemT, r, h)));
    const existing = items.get(id);
    if (existing) {
      existing.ambiguous = true;
      existing.lines.push(r.line);
      itemSigs.get(id)!.add(sig);
      continue;
    }
    itemSigs.set(id, new Set([sig]));
    const cpc = parseCpc(cell(itemT, r, "商品CPC"));
    items.set(id, {
      productId: id,
      name: blankToNull(cell(itemT, r, "商品名")),
      price: blankToNull(cell(itemT, r, "価格")),
      url: blankToNull(cell(itemT, r, "商品URL")),
      itemCpc: cpc,
      exclusionFlag: parseFlag(cell(itemT, r, "除外登録済み商品")),
      listedInExclusionList: exclusionList.has(id),
      exclusionStatus: "unknown",
      ambiguous: false,
      lines: [r.line],
      keywordRowCount: 0,
      itemCpcInKeywordFile: [],
      cpcSourcesDisagree: false
    });
    if (cpc.status === "invalid")
      issues.push({ code: "INVALID_CPC_VALUE", severity: "warning", message: `${IT}: ${r.line} 行目の商品CPC "${cpc.raw}" は数値ではありません`, productId: id, lines: at(IT, r.line) });
    if (cpc.status === "registered" && cpc.value <= 0)
      issues.push({ code: "NON_POSITIVE_CPC", severity: "warning", message: `${IT}: ${r.line} 行目の商品CPCが 0 以下です（${cpc.value}）`, productId: id, lines: at(IT, r.line) });
  }
  for (const e of items.values()) {
    if (!e.ambiguous) continue;
    const same = itemSigs.get(e.productId)!.size === 1;
    issues.push({
      code: same ? "DUPLICATE_ID" : "CONFLICTING_DUPLICATE_ID",
      severity: "error",
      message: `${IT}: 商品管理番号 "${e.productId}" が複数行あります（${same ? "内容は同一" : "内容が食い違い"}）。曖昧なため結合・変更対象から除外します`,
      productId: e.productId,
      lines: e.lines.map((l) => ({ file: IT, line: l }))
    });
  }

  // ---- manual keyword settings
  const keywords = new Map<string, KeywordEntry>();
  const kwSigs = new Map<string, Set<string>>();
  const kwRowOf = new Map<string, { cells: string[]; line: number }>();
  for (const r of kwT.rows) {
    const id = cell(kwT, r, "商品管理番号");
    const keyword = cell(kwT, r, "キーワード");
    checkRow(KW, kwT, r, id, keyword);
    if (id.trim() === "" || keyword.trim() === "") {
      issues.push({ code: id.trim() === "" ? "BLANK_PRODUCT_ID" : "BLANK_KEYWORD", severity: "error", message: `${KW}: ${r.line} 行目の商品管理番号またはキーワードが空です`, lines: at(KW, r.line) });
      continue;
    }
    if (keyword !== keyword.trim())
      issues.push({ code: "KEYWORD_HAS_SURROUNDING_WHITESPACE", severity: "warning", message: `${KW}: ${r.line} 行目のキーワードの前後に空白があります。そのまま（完全一致で）扱います`, productId: id, keyword, lines: at(KW, r.line) });
    const key = kwKey(id, keyword);
    const sig = JSON.stringify(KEYWORD_SETTINGS_HEADERS.slice(1).map((h) => cell(kwT, r, h)));
    const existing = keywords.get(key);
    if (existing) {
      existing.ambiguous = true;
      existing.lines.push(r.line);
      kwSigs.get(key)!.add(sig);
      continue;
    }
    kwSigs.set(key, new Set([sig]));
    kwRowOf.set(key, r);
    const kwCpc = parseCpc(cell(kwT, r, "キーワードCPC"));
    const sugRaw = cell(kwT, r, "目安CPC");
    const sug = parseCpc(sugRaw);
    keywords.set(key, {
      productId: id,
      keyword,
      itemCpcInKeywordFile: parseCpc(cell(kwT, r, "商品CPC")),
      keywordCpc: kwCpc,
      suggestedCpc: sug.status === "registered" ? sug.value : null,
      ambiguous: false,
      lines: [r.line]
    });
    if (kwCpc.status === "invalid")
      issues.push({ code: "INVALID_CPC_VALUE", severity: "warning", message: `${KW}: ${r.line} 行目のキーワードCPC "${kwCpc.raw}" は数値ではありません`, productId: id, keyword, lines: at(KW, r.line) });
    if (kwCpc.status === "registered" && kwCpc.value <= 0)
      issues.push({ code: "NON_POSITIVE_CPC", severity: "warning", message: `${KW}: ${r.line} 行目のキーワードCPCが 0 以下です`, productId: id, keyword, lines: at(KW, r.line) });
    if (sug.status === "invalid")
      issues.push({ code: "INVALID_CPC_VALUE", severity: "warning", message: `${KW}: ${r.line} 行目の目安CPC "${sugRaw}" は数値ではありません`, productId: id, keyword, lines: at(KW, r.line) });
  }
  for (const [key, e] of keywords) {
    if (!e.ambiguous) continue;
    const same = kwSigs.get(key)!.size === 1;
    issues.push({
      code: same ? "DUPLICATE_ID" : "CONFLICTING_DUPLICATE_ID",
      severity: "error",
      message: `${KW}: 商品管理番号 "${e.productId}" × キーワード "${e.keyword}" が複数行あります（${same ? "内容は同一" : "内容が食い違い"}）。曖昧なため結合・変更対象から除外します`,
      productId: e.productId,
      keyword: e.keyword,
      lines: e.lines.map((l) => ({ file: KW, line: l }))
    });
  }

  // ---- exclusion: list vs Yes/No flag
  for (const e of items.values()) {
    const listed = e.listedInExclusionList;
    e.exclusionStatus =
      e.exclusionFlag === "Yes"
        ? listed ? "excluded" : "conflict"
        : e.exclusionFlag === "No"
          ? listed ? "conflict" : "not_excluded"
          : "unknown";
    if (e.exclusionStatus === "conflict")
      issues.push({ code: "EXCLUSION_LIST_VS_FLAG_MISMATCH", severity: "error", message: `商品 "${e.productId}": 除外登録済み商品=${e.exclusionFlag} ですが、除外リストには${listed ? "あります" : "ありません"}`, productId: e.productId });
    if (e.exclusionFlag === "blank" || e.exclusionFlag === "invalid")
      issues.push({ code: "EXCLUSION_FLAG_BLANK_OR_INVALID", severity: "warning", message: `商品 "${e.productId}": 除外登録済み商品が Yes/No ではありません（${e.exclusionFlag}）。除外状態は不明として扱います`, productId: e.productId });
  }
  for (const id of exclusionList.keys())
    if (!items.has(id))
      issues.push({ code: "EXCLUSION_ID_NOT_IN_ITEM_SETTINGS", severity: "warning", message: `除外リストの商品管理番号 "${id}" が商品設定CSVにありません`, productId: id });

  // ---- keyword rows vs item settings
  const kwByItem = new Map<string, KeywordEntry[]>();
  for (const k of keywords.values()) kwByItem.set(k.productId, [...(kwByItem.get(k.productId) ?? []), k]);
  for (const [id, list] of kwByItem) {
    const item = items.get(id);
    if (!item) {
      for (const k of list)
        issues.push({ code: "KEYWORD_ITEM_NOT_IN_ITEM_SETTINGS", severity: "warning", message: `${KW}の商品管理番号 "${id}"（キーワード "${k.keyword}"）が商品設定CSVにありません`, productId: id, keyword: k.keyword, lines: at(KW, k.lines[0]) });
      continue;
    }
    item.keywordRowCount = list.length;
    const states: CpcState[] = [];
    for (const k of list) if (!states.some((s) => cpcEquals(s, k.itemCpcInKeywordFile))) states.push(k.itemCpcInKeywordFile);
    item.itemCpcInKeywordFile = states;
    if (states.length > 1) {
      item.cpcSourcesDisagree = true;
      issues.push({ code: "CONFLICTING_ITEM_CPC_IN_KEYWORD_FILE", severity: "warning", message: `商品 "${id}": ${KW}内で商品CPCが行により異なります`, productId: id });
    }
    if (!item.ambiguous && !(states.length === 1 && cpcEquals(states[0], item.itemCpc))) {
      item.cpcSourcesDisagree = true;
      issues.push({ code: "ITEM_CPC_MISMATCH_BETWEEN_FILES", severity: "warning", message: `商品 "${id}": ${IT}の商品CPC（${describeCpc(item.itemCpc)}）と${KW}の商品CPC（${states.map(describeCpc).join(" / ")}）が一致しません`, productId: id });
    }
    if (!item.ambiguous) {
      for (const k of list) {
        const r = kwRowOf.get(kwKey(k.productId, k.keyword));
        if (!r) continue;
        if (blankToNull(cell(kwT, r, "商品名")) !== item.name || blankToNull(cell(kwT, r, "価格")) !== item.price)
          issues.push({ code: "CONFLICTING_ITEM_ATTRIBUTES", severity: "warning", message: `商品 "${id}": 商品名または価格が${IT}と${KW}で異なります`, productId: id, keyword: k.keyword, lines: at(KW, k.lines[0]) });
      }
    }
  }
  // excluded items that still carry CPC settings
  for (const e of items.values()) {
    if (e.exclusionStatus !== "excluded" && e.exclusionStatus !== "conflict") continue;
    const kwReg = (kwByItem.get(e.productId) ?? []).filter((k) => k.keywordCpc.status === "registered").length;
    if (e.itemCpc.status === "registered" || kwReg > 0)
      issues.push({ code: "EXCLUDED_ITEM_HAS_CPC", severity: "warning", message: `商品 "${e.productId}": 除外状態（${e.exclusionStatus}）ですが、CPCが登録されています（商品CPC=${describeCpc(e.itemCpc)}、登録済みキーワードCPC ${kwReg} 件）`, productId: e.productId });
  }

  return {
    ok: true,
    data: {
      items,
      keywords,
      exclusionList,
      issues,
      files: { itemSettings: itemT.meta, keywordSettings: kwT.meta, exclusionList: exT.meta }
    }
  };
}

// --------------------------------------------------------------- reconcile

export interface ReconcileOptions extends SettingsTexts {
  itemReportCsv?: string;
  keywordReportCsv?: string;
  attributionWindow?: AttributionChoice;
  limit?: number;
  onlyWithIssues?: boolean;
}

const ISSUE_CAP = 200;
const HISTORICAL_ONLY_CAP = 50;

type Historical =
  | { status: "no_report_provided" }
  | { status: "no_report_row"; note: string }
  | {
      status: "matched";
      reportRows: number;
      clicks: number;
      cost: number;
      /** cost / clicks of the report: observed, not a setting */
      observedAvgCpc: number | null;
      orders: number | null;
      sales: number | null;
      roasPercent: number | null;
      cvr: number | null;
      partialMetrics: string[];
      secondaryWindow?: GroupResult["secondaryWindow"];
    };

const NO_ROW: Historical = {
  status: "no_report_row",
  note: "レポートに該当行なし。成績は不明であり、0ではない"
};

function matched(g: GroupResult): Historical {
  return {
    status: "matched",
    reportRows: g.rows,
    clicks: g.clicks,
    cost: g.cost,
    observedAvgCpc: g.avgCpc,
    orders: g.orders,
    sales: g.sales,
    roasPercent: g.roasPercent,
    cvr: g.cvr,
    partialMetrics: g.partialMetrics,
    ...(g.secondaryWindow ? { secondaryWindow: g.secondaryWindow } : {})
  };
}

function loadReport(
  label: string,
  text: string,
  type: "item" | "keyword",
  attributionWindow: AttributionChoice
): { ok: true; result: AnalyzeResult } | { ok: false; errors: string[] } {
  const result = analyzeRppCsv({
    csvText: text,
    groupBy: type === "item" ? "item" : "item_keyword",
    format: "rpp_native",
    attributionWindow,
    limit: MAX_ROWS
  });
  if (!result.ok) return { ok: false, errors: result.errors.map((e) => `${label}: ${e}`) };
  if (result.report?.reportType !== type)
    return {
      ok: false,
      errors: [
        `${label}: ${type === "item" ? "商品別" : "キーワード別"}レポートを期待しましたが、検出された種別は ${result.report?.reportType ?? "不明"} です`
      ]
    };
  return { ok: true, result };
}

function countBy<T>(xs: T[], f: (x: T) => string) {
  const o: Record<string, number> = {};
  for (const x of xs) o[f(x)] = (o[f(x)] ?? 0) + 1;
  return o;
}

export function reconcileSettings(opts: ReconcileOptions) {
  const { attributionWindow = "720", limit = 100, onlyWithIssues = false } = opts;
  const base = { readOnly: true as const, rakutenApiCalled: false as const, mutation: false as const };
  const loaded = loadCurrentSettings(opts);
  if (!loaded.ok) return { ok: false as const, ...base, errors: loaded.errors };
  const cur = loaded.data;

  const errors: string[] = [];
  let itemReport: AnalyzeResult | null = null;
  let kwReport: AnalyzeResult | null = null;
  if (opts.itemReportCsv !== undefined) {
    const r = loadReport("商品別レポート", opts.itemReportCsv, "item", attributionWindow);
    if (r.ok) itemReport = r.result;
    else errors.push(...r.errors);
  }
  if (opts.keywordReportCsv !== undefined) {
    const r = loadReport("キーワード別レポート", opts.keywordReportCsv, "keyword", attributionWindow);
    if (r.ok) kwReport = r.result;
    else errors.push(...r.errors);
  }
  if (errors.length > 0) return { ok: false as const, ...base, errors };

  const issues = [...cur.issues];
  const itemGroups = new Map<string, GroupResult>();
  for (const g of itemReport?.groups ?? []) itemGroups.set(g.key, g);
  const kwGroups = new Map<string, GroupResult>();
  for (const g of kwReport?.groups ?? [])
    if (g.itemKey !== undefined && g.keyword !== undefined) kwGroups.set(kwKey(g.itemKey, g.keyword), g);

  const itemHist = new Map<string, Historical>();
  for (const e of cur.items.values()) {
    if (e.ambiguous) continue;
    const g = itemGroups.get(e.productId);
    itemHist.set(e.productId, !itemReport ? { status: "no_report_provided" } : g ? matched(g) : NO_ROW);
    if (itemReport && !g)
      issues.push({ code: "CURRENT_ONLY_ITEM", severity: "info", message: `商品 "${e.productId}" は現在設定にありますが商品別レポートに行がありません`, productId: e.productId });
  }
  const kwHist = new Map<string, Historical>();
  for (const [key, k] of cur.keywords) {
    if (k.ambiguous) continue;
    const g = kwGroups.get(key);
    kwHist.set(key, !kwReport ? { status: "no_report_provided" } : g ? matched(g) : NO_ROW);
    if (kwReport && !g)
      issues.push({ code: "CURRENT_ONLY_KEYWORD", severity: "info", message: `商品 "${k.productId}" × キーワード "${k.keyword}" は現在設定にありますがキーワード別レポートに行がありません`, productId: k.productId, keyword: k.keyword });
  }
  const histOnlyItems = [...itemGroups.values()].filter((g) => !cur.items.has(g.key));
  const histOnlyKeywords = [...kwGroups.entries()].filter(([key]) => !cur.keywords.has(key)).map(([, g]) => g);
  for (const g of histOnlyItems)
    issues.push({ code: "HISTORICAL_ONLY_ITEM", severity: "info", message: `商品 "${g.key}" は商品別レポートにありますが現在の商品設定CSVにありません`, productId: g.key });
  for (const g of histOnlyKeywords)
    issues.push({ code: "HISTORICAL_ONLY_KEYWORD", severity: "info", message: `商品 "${g.itemKey}" × キーワード "${g.keyword}" はレポートにありますが現在のキーワード設定CSVにありません`, productId: g.itemKey, keyword: g.keyword });

  const itemCodes = new Map<string, Set<string>>();
  const kwCodes = new Map<string, Set<string>>();
  for (const i of issues) {
    if (i.productId === undefined) continue;
    const m = i.keyword === undefined ? itemCodes : kwCodes;
    const key = i.keyword === undefined ? i.productId : kwKey(i.productId, i.keyword);
    m.set(key, (m.get(key) ?? new Set()).add(i.code));
  }

  const kwByItem = new Map<string, KeywordEntry[]>();
  for (const k of cur.keywords.values()) kwByItem.set(k.productId, [...(kwByItem.get(k.productId) ?? []), k]);

  const itemRecords = [...cur.items.values()].map((e) => {
    const kws = kwByItem.get(e.productId) ?? [];
    return {
      productId: e.productId,
      name: e.name,
      price: e.price,
      itemCpc: e.itemCpc,
      exclusion: { flag: e.exclusionFlag, listedInExclusionList: e.listedInExclusionList, status: e.exclusionStatus },
      manualKeywordRows: kws.length,
      manualKeywordsWithRegisteredCpc: kws.filter((k) => k.keywordCpc.status === "registered").length,
      itemCpcInKeywordFile: e.itemCpcInKeywordFile,
      cpcSourcesDisagree: e.cpcSourcesDisagree,
      ambiguous: e.ambiguous,
      sourceLines: e.lines,
      issueCodes: [...(itemCodes.get(e.productId) ?? [])].sort(),
      historical: e.ambiguous ? undefined : itemHist.get(e.productId)
    };
  });
  const keywordRecords = [...cur.keywords.entries()].map(([key, k]) => {
    const item = cur.items.get(k.productId);
    const cmp =
      k.keywordCpc.status === "registered" && item?.itemCpc.status === "registered"
        ? k.keywordCpc.value > item.itemCpc.value
          ? "keyword_above_item"
          : k.keywordCpc.value < item.itemCpc.value
            ? "keyword_below_item"
            : "equal"
        : "not_comparable";
    return {
      productId: k.productId,
      keyword: k.keyword,
      keywordCpc: k.keywordCpc,
      itemCpcInKeywordFile: k.itemCpcInKeywordFile,
      suggestedCpc: k.suggestedCpc,
      keywordCpcVsItemCpc: cmp,
      itemInItemSettings: !!item,
      ambiguous: k.ambiguous,
      sourceLines: k.lines,
      issueCodes: [...(kwCodes.get(key) ?? [])].sort(),
      historical: k.ambiguous ? undefined : kwHist.get(key)
    };
  });

  const filt = <T extends { issueCodes: string[] }>(xs: T[]) =>
    onlyWithIssues ? xs.filter((x) => x.issueCodes.length > 0) : xs;
  const itemsOut = filt(itemRecords);
  const kwOut = filt(keywordRecords);
  const sevOrder = { error: 0, warning: 1, info: 2 } as const;
  const sortedIssues = [...issues].sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);
  const hs = (h: Historical | undefined) => h?.status ?? "ambiguous_not_joined";
  const reportMeta = (r: AnalyzeResult | null) =>
    r && {
      reportType: r.report?.reportType,
      executedAt: r.report?.executedAt,
      aggregationUnit: r.report?.aggregationUnitLabel,
      period: r.report?.periodLabel,
      preamblePeriod: r.report?.preamblePeriod,
      rows: r.rowCount,
      attribution: r.attribution,
      warnings: r.warnings
    };
  const pick = (g: GroupResult) => ({
    clicks: g.clicks,
    cost: g.cost,
    observedAvgCpc: g.avgCpc,
    orders: g.orders,
    sales: g.sales,
    partialMetrics: g.partialMetrics
  });

  return {
    ok: true as const,
    ...base,
    sourceOfTruth:
      "現在設定CSV（商品設定・キーワード設定・除外リスト）。レポートの入札単価・商品CPC・キーワードCPC・目安CPC・観測CPCは設定値として使いません",
    files: { ...cur.files, itemReport: reportMeta(itemReport), keywordReport: reportMeta(kwReport) },
    summary: {
      items: cur.items.size,
      itemsAmbiguous: itemRecords.filter((i) => i.ambiguous).length,
      itemCpc: countBy(itemRecords, (i) => i.itemCpc.status),
      exclusionStatus: countBy(itemRecords, (i) => i.exclusion.status),
      exclusionListIds: cur.exclusionList.size,
      manualKeywordRows: cur.keywords.size,
      manualKeywordsAmbiguous: keywordRecords.filter((k) => k.ambiguous).length,
      keywordCpc: countBy(keywordRecords, (k) => k.keywordCpc.status),
      itemHistorical: countBy(itemRecords, (i) => hs(i.historical)),
      keywordHistorical: countBy(keywordRecords, (k) => hs(k.historical)),
      historicalOnlyItems: histOnlyItems.length,
      historicalOnlyKeywords: histOnlyKeywords.length,
      issues: countBy(issues, (i) => i.severity),
      issueCounts: countBy(issues, (i) => i.code),
      combinedTotals: null as null
    },
    items: itemsOut.slice(0, limit),
    itemsTruncated: itemsOut.length > limit,
    keywords: kwOut.slice(0, limit),
    keywordsTruncated: kwOut.length > limit,
    historicalOnly: {
      items: histOnlyItems.slice(0, HISTORICAL_ONLY_CAP).map((g) => ({ productId: g.key, itemName: g.itemName ?? null, ...pick(g) })),
      keywords: histOnlyKeywords.slice(0, HISTORICAL_ONLY_CAP).map((g) => ({
        productId: g.itemKey,
        keyword: g.keyword,
        bulkKeywordFeatureValues: g.bulkKeywordFeatureValues,
        ...pick(g)
      })),
      capPerList: HISTORICAL_ONLY_CAP
    },
    issues: sortedIssues.slice(0, ISSUE_CAP),
    issuesTruncated: sortedIssues.length > ISSUE_CAP,
    notes: [
      "空欄のCPCは『CSVに値なし』（not_registered_or_default）であり、0ではなく、既定値とも断定しません",
      "レポートに行がない（no_report_row）ことは成績0を意味しません",
      "商品別レポートとキーワード別レポートは別々に結合します。合算値は返しません（商品別にはキーワード経由の成績が含まれます）",
      "このツールは読み取り専用です。楽天APIを呼ばず、設定を変更しません"
    ]
  };
}
