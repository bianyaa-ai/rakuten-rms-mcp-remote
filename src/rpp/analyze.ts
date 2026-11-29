import { parseCsvWithLines, parseNumber } from "./csv.js";
import {
  ATTRIBUTION_WINDOWS,
  type AttributionWindow,
  findNativeHeaderRow,
  parseNativeRpp
} from "./native.js";
import type {
  BidColumnInfo,
  NormRow,
  ReportInfo,
  Warning
} from "./types.js";

/**
 * Read-only RPP report analysis over user-provided CSV text.
 *
 * Two input shapes:
 *  - native Rakuten RPP report CSV (商品別 / キーワード別 with its preamble),
 *    auto-detected from the parsed rows (see native.ts);
 *  - a generic CSV in this repository's canonical columns, remapped with
 *    `columnMap`.
 *
 * Nothing here calls Rakuten. A blank/absent value is "not provided" (null),
 * never 0. Different CPC concepts are never derived from one another.
 */

export const MAX_CSV_CHARS = 2_000_000;
export const MAX_ROWS = 20_000;

export const DIMENSION_FIELDS = ["campaign", "item", "keyword"] as const;
export const METRIC_FIELDS = [
  "impressions",
  "clicks",
  "cost",
  "orders",
  "sales",
  "itemViews",
  "cpcBid"
] as const;

export type Dimension = (typeof DIMENSION_FIELDS)[number];
export type MetricField = (typeof METRIC_FIELDS)[number];
export type CanonicalField = Dimension | MetricField;
export const CANONICAL_FIELDS: readonly CanonicalField[] = [
  ...DIMENSION_FIELDS,
  ...METRIC_FIELDS
];

/** `item_keyword` = one group per (item, keyword) pair. */
export const GROUP_BY_VALUES = [...DIMENSION_FIELDS, "item_keyword"] as const;
export type GroupBy = (typeof GROUP_BY_VALUES)[number];

export const FORMAT_VALUES = ["auto", "generic", "rpp_native"] as const;
export type CsvFormat = (typeof FORMAT_VALUES)[number];

export const ATTRIBUTION_CHOICES = ["720", "12", "both"] as const;
export type AttributionChoice = (typeof ATTRIBUTION_CHOICES)[number];
export const DEFAULT_ATTRIBUTION: AttributionChoice = "720";

export interface AnalyzeOptions {
  csvText: string;
  groupBy: GroupBy;
  /** auto (default): native RPP report if its header is found, else generic. */
  format?: CsvFormat;
  /** Native reports only. Default "720". "both" reports 720h as primary plus 12h. */
  attributionWindow?: AttributionChoice;
  /** Generic format only: canonical field -> header name in the CSV. */
  columnMap?: Partial<Record<CanonicalField, string>>;
  /** Target ROAS as a percentage (sales / cost * 100). Omit to skip ROAS flags. */
  targetRoasPercent?: number;
  minClicks?: number;
  /** Cost (JPY) at which a zero-order group is flagged as wasted spend. */
  wasteCostThreshold?: number;
  minOrdersForScale?: number;
  limit?: number;
}

export interface WindowMetrics {
  windowHours: number | null;
  orders: number | null;
  sales: number | null;
  /** orders / clicks, 0..1 */
  cvr: number | null;
  roas: number | null;
  roasPercent: number | null;
  /** metrics where only some rows had a value: the sum is incomplete, ratios are null */
  partialMetrics: string[];
}

export interface Metrics extends WindowMetrics {
  impressions: number | null;
  clicks: number;
  cost: number;
  itemViews: number | null;
  /** clicks / impressions; null whenever impressions are not (fully) provided */
  ctr: number | null;
  /** cost / clicks: computed OBSERVED average CPC, not a set bid */
  avgCpc: number | null;
  itemViewCvr: number | null;
  /** present when attributionWindow = both */
  secondaryWindow?: WindowMetrics;
}

export type Flag = "NO_CONVERSION_WASTE" | "LOW_ROAS" | "SCALE_CANDIDATE";

export interface BidSummary {
  columnName: string;
  rowsWithValue: number;
  rowsBlank: number;
  min: number | null;
  max: number | null;
}

export interface GroupResult extends Metrics {
  key: string;
  itemKey?: string;
  itemName?: string | null;
  keyword?: string;
  rows: number;
  /** generic CSV only (user-declared cpcBid column) */
  maxCpcBid: number | null;
  /** native RPP only; each concept stays separate, null = column not in this report */
  bids: {
    configuredCpc: BidSummary | null;
    suggestedCpc: BidSummary | null;
    bidUnitPrice: BidSummary | null;
  } | null;
  /** native single-row groups only: CTR(%) as printed by Rakuten */
  reportedCtrPercent: number | null;
  bulkKeywordFeatureValues?: string[];
  distinctItems?: number;
  distinctKeywords?: number;
  flags: Flag[];
}

export interface AnalyzeResult {
  ok: boolean;
  readOnly: true;
  rakutenApiCalled: false;
  groupBy: GroupBy;
  report: ReportInfo | null;
  attribution: {
    requested: AttributionChoice;
    defaultWindowHours: 720;
    primaryWindowHours: number;
    secondaryWindowHours: number | null;
    note: string;
  } | null;
  rowCount: number;
  skippedRows: { line: number; reason: string }[];
  skippedRowsTruncated: boolean;
  columnsUsed: Record<string, string>;
  errors: string[];
  warnings: Warning[];
  totals: (Metrics & { scope: string }) | null;
  groups: GroupResult[];
  groupCount: number;
  bidSemantics: Record<string, string> | null;
  notes: string[];
  note: string;
}

const BID_SEMANTICS = {
  configuredCpc:
    "商品CPC/キーワードCPC列＝RMSに現在設定されているCPC。空欄は『CSVに値なし』であり、0とも未設定とも断定しない",
  suggestedCpc: "目安CPC列＝楽天の提示する目安。設定値ではない",
  bidUnitPrice: "入札単価列＝意味は未確認。設定値とは見なさない",
  observedAvgCpc:
    "avgCpc＝実績額(合計)/クリック数(合計)の計算値（観測値）。設定CPCの推定には使わない"
};

const ratio = (n: number | null, d: number | null): number | null =>
  n === null || d === null || d === 0 ? null : n / d;

const round = (v: number | null, digits = 4): number | null =>
  v === null ? null : Number(v.toFixed(digits));

/** Sum plus a count of rows that actually had a value. */
interface Cov {
  sum: number;
  n: number;
}
const cov = (): Cov => ({ sum: 0, n: 0 });
const addCov = (c: Cov, v: number | null) => {
  if (v !== null) {
    c.sum += v;
    c.n++;
  }
};

interface BidAcc {
  withValue: number;
  blank: number;
  min: number | null;
  max: number | null;
}
const newBid = (): BidAcc => ({ withValue: 0, blank: 0, min: null, max: null });
const addBid = (b: BidAcc, v: number | null) => {
  if (v === null) {
    b.blank++;
    return;
  }
  b.withValue++;
  b.min = b.min === null ? v : Math.min(b.min, v);
  b.max = b.max === null ? v : Math.max(b.max, v);
};

interface Acc {
  rows: number;
  impressions: Cov;
  clicks: number;
  cost: number;
  itemViews: Cov;
  win: Record<string, { orders: Cov; sales: Cov }>;
  maxCpcBid: number | null;
  bids: { configured: BidAcc; suggested: BidAcc; unit: BidAcc };
  items: Set<string>;
  keywords: Set<string>;
  itemName: string | null;
  bulk: Set<string>;
  reportedCtrPercent: number | null;
  itemKey: string | null;
  keyword: string | null;
}

const newAcc = (windowKeys: string[]): Acc => ({
  rows: 0,
  impressions: cov(),
  clicks: 0,
  cost: 0,
  itemViews: cov(),
  win: Object.fromEntries(
    windowKeys.map((k) => [k, { orders: cov(), sales: cov() }])
  ),
  maxCpcBid: null,
  bids: { configured: newBid(), suggested: newBid(), unit: newBid() },
  items: new Set(),
  keywords: new Set(),
  itemName: null,
  bulk: new Set(),
  reportedCtrPercent: null,
  itemKey: null,
  keyword: null
});

function accumulate(acc: Acc, row: NormRow) {
  acc.rows++;
  addCov(acc.impressions, row.impressions);
  acc.clicks += row.clicks;
  acc.cost += row.cost;
  addCov(acc.itemViews, row.itemViews);
  for (const [k, w] of Object.entries(row.windows)) {
    addCov(acc.win[k].orders, w.orders);
    addCov(acc.win[k].sales, w.sales);
  }
  if (row.cpcBid !== null) acc.maxCpcBid = Math.max(acc.maxCpcBid ?? 0, row.cpcBid);
  if (row.bids) {
    addBid(acc.bids.configured, row.bids.configured);
    addBid(acc.bids.suggested, row.bids.suggested);
    addBid(acc.bids.unit, row.bids.unit);
  }
  if (row.item) acc.items.add(row.item);
  if (row.keyword) acc.keywords.add(row.keyword);
  acc.itemName ??= row.itemName;
  if (row.bulkFeature) acc.bulk.add(row.bulkFeature);
  acc.reportedCtrPercent = row.reportedCtrPercent;
  acc.itemKey ??= row.item;
  acc.keyword ??= row.keyword;
}

const covValue = (c: Cov): number | null => (c.n === 0 ? null : c.sum);
const isPartial = (c: Cov, rows: number) => c.n > 0 && c.n < rows;

function windowMetrics(acc: Acc, key: string): WindowMetrics {
  const w = acc.win[key];
  const partialMetrics: string[] = [];
  const ordersPartial = isPartial(w.orders, acc.rows);
  const salesPartial = isPartial(w.sales, acc.rows);
  if (ordersPartial) partialMetrics.push("orders");
  if (salesPartial) partialMetrics.push("sales");
  const orders = covValue(w.orders);
  const sales = covValue(w.sales);
  const roas = salesPartial ? null : ratio(sales, acc.cost);
  return {
    windowHours: /^\d+$/.test(key) ? Number(key) : null,
    orders,
    sales,
    cvr: round(ordersPartial ? null : ratio(orders, acc.clicks)),
    roas: round(roas),
    roasPercent: round(roas === null ? null : roas * 100, 2),
    partialMetrics
  };
}

function metrics(acc: Acc, windowKeys: string[]): Metrics {
  const primary = windowMetrics(acc, windowKeys[0]);
  const impressionsPartial = isPartial(acc.impressions, acc.rows);
  const viewsPartial = isPartial(acc.itemViews, acc.rows);
  const impressions = covValue(acc.impressions);
  const itemViews = covValue(acc.itemViews);
  const partial = [...primary.partialMetrics];
  if (impressionsPartial) partial.push("impressions");
  if (viewsPartial) partial.push("itemViews");
  return {
    ...primary,
    partialMetrics: partial,
    impressions,
    clicks: acc.clicks,
    cost: acc.cost,
    itemViews,
    ctr: round(impressionsPartial ? null : ratio(acc.clicks, impressions)),
    avgCpc: round(ratio(acc.cost, acc.clicks), 2),
    itemViewCvr: round(
      viewsPartial || primary.partialMetrics.includes("orders")
        ? null
        : ratio(primary.orders, itemViews)
    ),
    ...(windowKeys.length > 1
      ? { secondaryWindow: windowMetrics(acc, windowKeys[1]) }
      : {})
  };
}

function bidSummary(b: BidAcc, info: BidColumnInfo): BidSummary | null {
  if (!info.present || !info.columnName) return null;
  return {
    columnName: info.columnName,
    rowsWithValue: b.withValue,
    rowsBlank: b.blank,
    min: b.min,
    max: b.max
  };
}

function emptyResult(
  groupBy: GroupBy,
  extra: Partial<AnalyzeResult> & { errors: string[] }
): AnalyzeResult {
  return {
    readOnly: true,
    rakutenApiCalled: false,
    groupBy,
    ok: false,
    report: null,
    attribution: null,
    rowCount: 0,
    skippedRows: [],
    skippedRowsTruncated: false,
    columnsUsed: {},
    warnings: [],
    totals: null,
    groups: [],
    groupCount: 0,
    bidSemantics: null,
    notes: [],
    note: "ローカル集計のみ。楽天APIは呼び出していません。入札・予算・ON/OFFの変更は行いません（フラグは人手判断用の候補）。",
    ...extra
  };
}

export function analyzeRppCsv(opts: AnalyzeOptions): AnalyzeResult {
  const {
    csvText,
    groupBy,
    format = "auto",
    attributionWindow = DEFAULT_ATTRIBUTION,
    columnMap = {},
    targetRoasPercent,
    minClicks = 20,
    wasteCostThreshold = 1000,
    minOrdersForScale = 3,
    limit = 50
  } = opts;

  const fail = (errors: string[], extra: Partial<AnalyzeResult> = {}) =>
    emptyResult(groupBy, { errors, ...extra });

  if (csvText.length > MAX_CSV_CHARS)
    return fail([`CSVが大きすぎます（上限 ${MAX_CSV_CHARS} 文字）`]);

  let table: { rows: string[][]; lines: number[] };
  try {
    table = parseCsvWithLines(csvText);
  } catch (e) {
    return fail([e instanceof Error ? e.message : "CSVを解析できません"]);
  }
  if (table.rows.length < 2) return fail(["ヘッダー行とデータ行が必要です"]);
  if (table.rows.length - 1 > MAX_ROWS)
    return fail([`行数が多すぎます（上限 ${MAX_ROWS} 行）`]);

  const nativeHeader = format === "generic" ? -1 : findNativeHeaderRow(table.rows);
  if (format === "rpp_native" && nativeHeader < 0)
    return fail([
      'format="rpp_native" ですが RPP レポートのヘッダー行（"クリック数(合計)" と "実績額(合計)" を含む行）が見つかりません。'
    ]);

  const warnings: Warning[] = [];
  const notes: string[] = [];
  let rows: NormRow[];
  let windowKeys: string[];
  let report: ReportInfo;
  let skipped: { line: number; reason: string }[] = [];
  let skippedTotal = 0;
  let columnsUsed: Record<string, string> = {};
  let bidColumns: {
    configured: BidColumnInfo;
    suggested: BidColumnInfo;
    bidUnit: BidColumnInfo;
  } | null = null;
  let attribution: AnalyzeResult["attribution"] = null;

  if (nativeHeader >= 0) {
    // ---------------- native Rakuten RPP report ----------------
    const windows: AttributionWindow[] =
      attributionWindow === "both"
        ? [...ATTRIBUTION_WINDOWS]
        : [attributionWindow];
    const native = parseNativeRpp(
      table,
      nativeHeader,
      windows,
      csvText.includes("\uFFFD")
    );
    warnings.push(...native.warnings);
    report = native.report;
    columnsUsed = native.columnsUsed;
    if (Object.keys(columnMap).length > 0)
      warnings.push({
        code: "COLUMNMAP_IGNORED",
        message:
          'RPP標準形式として読み取ったため columnMap は使用していません（汎用CSV形式でのみ有効。強制するには format="generic"）。'
      });

    const errors = [...native.errors];
    if (
      report.reportType === "item" &&
      (groupBy === "keyword" || groupBy === "item_keyword")
    )
      errors.push(
        `商品別レポートにはキーワード列がないため groupBy="${groupBy}" は使えません。キーワード別レポートを渡してください（商品別とキーワード別の値は合算しないでください）。`
      );
    if (groupBy === "campaign")
      errors.push(
        'RPP標準形式にはキャンペーン列がないため groupBy="campaign" は使えません。'
      );
    if (errors.length)
      return fail(errors, {
        report,
        warnings,
        columnsUsed,
        skippedRows: native.skippedRows,
        skippedRowsTruncated: native.skippedTotal > native.skippedRows.length,
        notes: native.duplicateRows.length
          ? [`重複行: ${JSON.stringify(native.duplicateRows)}`]
          : []
      });
    if (report.reportType === "keyword" && groupBy === "item")
      warnings.push({
        code: "KEYWORD_REPORT_ITEM_ROLLUP",
        message:
          "キーワード別レポートを商品単位に集計しています。含まれるのはキーワード経由の成績のみで、商品別レポートの値とは一致せず、合算もできません。"
      });

    rows = native.rows;
    skipped = native.skippedRows;
    skippedTotal = native.skippedTotal;
    windowKeys = windows;
    bidColumns = native.bidColumns;
    attribution = {
      requested: attributionWindow,
      defaultWindowHours: 720,
      primaryWindowHours: Number(windows[0]),
      secondaryWindowHours: windows[1] ? Number(windows[1]) : null,
      note:
        (attributionWindow === DEFAULT_ATTRIBUTION
          ? "attributionWindowが720（既定）: 売上金額/売上件数(合計720時間)で集計。"
          : `attributionWindow=${attributionWindow}。`) +
        " 12時間と720時間は同じ注文を重複して含み得るため、窓をまたいで足さないこと。フラグは主窓のみで判定。"
    };
    notes.push(
      "このレポートの合計は、このCSV内の行だけの合計です。商品別レポートにはキーワード経由の成績が含まれるため、商品別とキーワード別の合計を足し合わせないでください。",
      "impressions列が無いため集計CTRは算出できません（null）。CTR(%)は1行だけのグループで reportedCtrPercent として転記します。",
      "コントロールカラムは解釈していません（値は report.controlColumnValues に記録のみ）。"
    );
  } else {
    // ---------------- generic canonical CSV ----------------
    const header = table.rows[0].map((h) => h.normalize("NFKC").trim());
    const idx = {} as Record<CanonicalField, number>;
    for (const f of CANONICAL_FIELDS) {
      const mapped = Object.hasOwn(columnMap, f) ? columnMap[f] : undefined;
      idx[f] = header.indexOf((mapped ?? f).normalize("NFKC").trim());
      if (idx[f] >= 0) columnsUsed[f] = header[idx[f]];
    }
    const needed: Dimension[] =
      groupBy === "item_keyword" ? ["item", "keyword"] : [groupBy];
    const errors: string[] = [];
    for (const f of [...needed, "clicks", "cost"] as const)
      if (idx[f] < 0)
        errors.push(
          `${f === "clicks" || f === "cost" ? "必須列" : "集計単位の列"} "${f}" の列 "${columnMap[f] ?? f}" がCSVのヘッダーにありません。` +
            `columnMapで {"${f}": "<CSVのヘッダー名>"} を指定してください。ヘッダー: ${header.join(" | ")}`
        );
    if (errors.length) return fail(errors, { columnsUsed });

    rows = [];
    for (let r = 1; r < table.rows.length; r++) {
      const cells = table.rows[r];
      const line = table.lines[r];
      const text = (f: Dimension) =>
        idx[f] >= 0 ? (cells[idx[f]] ?? "").trim() : "";
      const missingKey = needed.find((f) => !text(f));
      if (missingKey) {
        skippedTotal++;
        if (skipped.length < 50)
          skipped.push({ line, reason: `${missingKey} が空です` });
        continue;
      }
      const num = (f: MetricField): number | null =>
        idx[f] < 0 ? null : parseNumber(cells[idx[f]]);
      const clicks = num("clicks");
      const cost = num("cost");
      if (clicks === null || cost === null || clicks < 0 || cost < 0) {
        skippedTotal++;
        if (skipped.length < 50)
          skipped.push({
            line,
            reason: "clicks/cost が数値でない、または負です"
          });
        continue;
      }
      rows.push({
        line,
        campaign: text("campaign") || null,
        item: text("item") || null,
        keyword: text("keyword") || null,
        itemName: null,
        impressions: num("impressions"),
        clicks,
        cost,
        itemViews: num("itemViews"),
        windows: { generic: { orders: num("orders"), sales: num("sales") } },
        cpcBid: num("cpcBid"),
        bids: null,
        bulkFeature: null,
        reportedCtrPercent: null
      });
    }
    windowKeys = ["generic"];
    report = {
      format: "generic",
      reportType: null,
      executedAt: null,
      aggregationUnitLabel: null,
      periodLabel: null,
      preamblePeriod: null,
      headerLine: table.lines[0],
      preambleRowCount: 0,
      dataPeriods: [],
      periodGranularity: null,
      controlColumnValues: []
    };
    notes.push(
      "汎用CSV: 期間・重複行の検証は行いません。同じキーの行は加算されます。"
    );
    if (attributionWindow !== DEFAULT_ATTRIBUTION)
      warnings.push({
        code: "ATTRIBUTION_IGNORED",
        message:
          "attributionWindow は RPP 標準形式でのみ有効です（汎用CSVには集計窓の列がありません）。"
      });
  }

  // ---------------- aggregation ----------------
  const keyOf = (r: NormRow): string => {
    switch (groupBy) {
      case "campaign":
        return r.campaign ?? "";
      case "item":
        return r.item ?? "";
      case "keyword":
        return r.keyword ?? "";
      case "item_keyword":
        return `${r.item ?? ""}\u0000${r.keyword ?? ""}`;
    }
  };
  const groups = new Map<string, Acc>();
  const total = newAcc(windowKeys);
  for (const row of rows) {
    const k = keyOf(row);
    let acc = groups.get(k);
    if (!acc) groups.set(k, (acc = newAcc(windowKeys)));
    accumulate(acc, row);
    accumulate(total, row);
  }

  const results: GroupResult[] = [...groups.entries()].map(([k, acc]) => {
    const m = metrics(acc, windowKeys);
    const ordersOk = m.orders !== null && !m.partialMetrics.includes("orders");
    const flags: Flag[] = [];
    if (
      ordersOk &&
      m.orders === 0 &&
      acc.cost >= wasteCostThreshold &&
      acc.clicks >= minClicks
    )
      flags.push("NO_CONVERSION_WASTE");
    if (
      targetRoasPercent !== undefined &&
      m.roasPercent !== null &&
      acc.clicks >= minClicks &&
      m.roasPercent < targetRoasPercent
    )
      flags.push("LOW_ROAS");
    if (
      targetRoasPercent !== undefined &&
      m.roasPercent !== null &&
      ordersOk &&
      (m.orders ?? 0) >= minOrdersForScale &&
      m.roasPercent >= targetRoasPercent * 1.5
    )
      flags.push("SCALE_CANDIDATE");

    return {
      key: k.replace("\u0000", " :: "),
      ...(groupBy === "item" || groupBy === "item_keyword"
        ? { itemKey: acc.itemKey ?? "", itemName: acc.itemName }
        : {}),
      ...(groupBy === "keyword" || groupBy === "item_keyword"
        ? { keyword: acc.keyword ?? "" }
        : {}),
      rows: acc.rows,
      maxCpcBid: acc.maxCpcBid,
      bids: bidColumns
        ? {
            configuredCpc: bidSummary(acc.bids.configured, bidColumns.configured),
            suggestedCpc: bidSummary(acc.bids.suggested, bidColumns.suggested),
            bidUnitPrice: bidSummary(acc.bids.unit, bidColumns.bidUnit)
          }
        : null,
      reportedCtrPercent:
        bidColumns && acc.rows === 1 ? acc.reportedCtrPercent : null,
      ...(acc.bulk.size
        ? { bulkKeywordFeatureValues: [...acc.bulk].sort() }
        : {}),
      ...(groupBy === "keyword" && acc.items.size
        ? { distinctItems: acc.items.size }
        : {}),
      ...(groupBy === "item" && acc.keywords.size
        ? { distinctKeywords: acc.keywords.size }
        : {}),
      ...m,
      flags
    };
  });
  results.sort((a, b) => b.cost - a.cost || a.key.localeCompare(b.key));

  const totals = metrics(total, windowKeys);
  if (totals.partialMetrics.length)
    warnings.push({
      code: "PARTIAL_METRICS",
      message: `一部の行で値が空の指標があります（${totals.partialMetrics.join(", ")}）。合計は不完全で、これらから算出する比率とフラグは null / 無効です。空欄は0として扱っていません。`
    });

  return emptyResult(groupBy, {
    ok: true,
    errors: [],
    report,
    attribution,
    rowCount: rows.length,
    skippedRows: skipped,
    skippedRowsTruncated: skippedTotal > skipped.length,
    columnsUsed,
    warnings,
    totals: {
      ...totals,
      scope:
        report.format === "rpp_native"
          ? `this ${report.reportType} report only; never add to another report`
          : "all accepted rows of this CSV"
    },
    groups: results.slice(0, limit),
    groupCount: results.length,
    bidSemantics: bidColumns ? BID_SEMANTICS : null,
    notes
  });
}
