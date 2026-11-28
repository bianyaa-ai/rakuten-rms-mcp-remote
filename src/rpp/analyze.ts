import { parseCsv, parseNumber } from "./csv.js";

/**
 * Read-only RPP report analysis over user-provided CSV text.
 *
 * Nothing here calls Rakuten. The canonical column names below are THIS
 * repository's schema, not Rakuten's export headers (those are unverified).
 * Callers map their file's headers onto the canonical names with `columnMap`.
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

export interface AnalyzeOptions {
  csvText: string;
  groupBy: Dimension;
  /** canonical field -> header name in the CSV. Unmapped fields use the canonical name. */
  columnMap?: Partial<Record<CanonicalField, string>>;
  /** Target ROAS as a percentage (sales / cost * 100). Omit to skip the LOW_ROAS flag. */
  targetRoasPercent?: number;
  minClicks?: number;
  /** Cost (JPY) at which a zero-order group is flagged as wasted spend. */
  wasteCostThreshold?: number;
  minOrdersForScale?: number;
  limit?: number;
}

export interface Metrics {
  impressions: number | null;
  clicks: number;
  cost: number;
  orders: number | null;
  sales: number | null;
  itemViews: number | null;
  ctr: number | null;
  avgCpc: number | null;
  /** orders / clicks (ad click conversion rate), 0..1 */
  cvr: number | null;
  /** sales / cost as a ratio */
  roas: number | null;
  roasPercent: number | null;
  /** orders / itemViews, only when an itemViews column is mapped */
  itemViewCvr: number | null;
}

export type Flag = "NO_CONVERSION_WASTE" | "LOW_ROAS" | "SCALE_CANDIDATE";

export interface GroupResult extends Metrics {
  key: string;
  rows: number;
  maxCpcBid: number | null;
  flags: Flag[];
}

export interface AnalyzeResult {
  ok: boolean;
  readOnly: true;
  rakutenApiCalled: false;
  groupBy: Dimension;
  rowCount: number;
  skippedRows: { line: number; reason: string }[];
  skippedRowsTruncated: boolean;
  columnsUsed: Partial<Record<CanonicalField, string>>;
  errors: string[];
  totals: Metrics | null;
  groups: GroupResult[];
  groupCount: number;
  note: string;
}

const ratio = (n: number | null, d: number | null): number | null =>
  n === null || d === null || d === 0 ? null : n / d;

const round = (v: number | null, digits = 4): number | null =>
  v === null ? null : Number(v.toFixed(digits));

interface Acc {
  rows: number;
  impressions: number | null;
  clicks: number;
  cost: number;
  orders: number | null;
  sales: number | null;
  itemViews: number | null;
  maxCpcBid: number | null;
}

const newAcc = (): Acc => ({
  rows: 0,
  impressions: null,
  clicks: 0,
  cost: 0,
  orders: null,
  sales: null,
  itemViews: null,
  maxCpcBid: null
});

const add = (a: number | null, b: number | null): number | null =>
  b === null ? a : (a ?? 0) + b;

function metrics(a: Acc): Metrics {
  const roas = ratio(a.sales, a.cost);
  return {
    impressions: a.impressions,
    clicks: a.clicks,
    cost: a.cost,
    orders: a.orders,
    sales: a.sales,
    itemViews: a.itemViews,
    ctr: round(ratio(a.clicks, a.impressions)),
    avgCpc: round(ratio(a.cost, a.clicks), 2),
    cvr: round(ratio(a.orders, a.clicks)),
    roas: round(roas),
    roasPercent: round(roas === null ? null : roas * 100, 2),
    itemViewCvr: round(ratio(a.orders, a.itemViews))
  };
}

export function analyzeRppCsv(opts: AnalyzeOptions): AnalyzeResult {
  const {
    csvText,
    groupBy,
    columnMap = {},
    targetRoasPercent,
    minClicks = 20,
    wasteCostThreshold = 1000,
    minOrdersForScale = 3,
    limit = 50
  } = opts;

  const base = {
    readOnly: true as const,
    rakutenApiCalled: false as const,
    groupBy,
    note:
      "ローカル集計のみ。楽天APIは呼び出していません。入札・予算・ON/OFFの変更は行いません（フラグは人手判断用の候補）。"
  };
  const fail = (errors: string[]): AnalyzeResult => ({
    ...base,
    ok: false,
    rowCount: 0,
    skippedRows: [],
    skippedRowsTruncated: false,
    columnsUsed: {},
    errors,
    totals: null,
    groups: [],
    groupCount: 0
  });

  if (csvText.length > MAX_CSV_CHARS)
    return fail([`CSVが大きすぎます（上限 ${MAX_CSV_CHARS} 文字）`]);

  let table: string[][];
  try {
    table = parseCsv(csvText);
  } catch (e) {
    return fail([e instanceof Error ? e.message : "CSVを解析できません"]);
  }
  if (table.length < 2) return fail(["ヘッダー行とデータ行が必要です"]);
  if (table.length - 1 > MAX_ROWS)
    return fail([`行数が多すぎます（上限 ${MAX_ROWS} 行）`]);

  const header = table[0].map((h) => h.normalize("NFKC").trim());
  const colIndex = (field: CanonicalField): number => {
    const mapped = Object.hasOwn(columnMap, field) ? columnMap[field] : undefined;
    const name = (mapped ?? field).normalize("NFKC").trim();
    return header.indexOf(name);
  };

  const idx = {} as Record<CanonicalField, number>;
  const columnsUsed: Partial<Record<CanonicalField, string>> = {};
  for (const f of CANONICAL_FIELDS) {
    idx[f] = colIndex(f);
    if (idx[f] >= 0) columnsUsed[f] = header[idx[f]];
  }

  const errors: string[] = [];
  if (idx[groupBy] < 0)
    errors.push(
      `集計単位 "${groupBy}" の列 "${columnMap[groupBy] ?? groupBy}" がCSVのヘッダーにありません。` +
        `columnMapで {"${groupBy}": "<CSVのヘッダー名>"} を指定してください。ヘッダー: ${header.join(" | ")}`
    );
  for (const f of ["clicks", "cost"] as const)
    if (idx[f] < 0)
      errors.push(
        `必須列 "${f}" の列 "${columnMap[f] ?? f}" がCSVのヘッダーにありません。` +
          `columnMapで {"${f}": "<CSVのヘッダー名>"} を指定してください。ヘッダー: ${header.join(" | ")}`
      );
  if (errors.length) return { ...fail(errors), columnsUsed };

  const skipped: { line: number; reason: string }[] = [];
  const groups = new Map<string, Acc>();
  const total = newAcc();
  let rowCount = 0;

  for (let r = 1; r < table.length; r++) {
    const cells = table[r];
    const line = r + 1;
    const key = (cells[idx[groupBy]] ?? "").trim();
    if (!key) {
      skipped.push({ line, reason: `${groupBy} が空です` });
      continue;
    }
    const num = (f: MetricField): number | null =>
      idx[f] < 0 ? null : parseNumber(cells[idx[f]]);
    const clicks = num("clicks");
    const cost = num("cost");
    if (clicks === null || cost === null || clicks < 0 || cost < 0) {
      skipped.push({ line, reason: "clicks/cost が数値でない、または負です" });
      continue;
    }
    const vals: Record<MetricField, number | null> = {
      impressions: num("impressions"),
      clicks,
      cost,
      orders: num("orders"),
      sales: num("sales"),
      itemViews: num("itemViews"),
      cpcBid: num("cpcBid")
    };
    rowCount++;
    for (const acc of [groups.get(key) ?? groups.set(key, newAcc()).get(key)!, total]) {
      acc.rows++;
      acc.impressions = add(acc.impressions, vals.impressions);
      acc.clicks += clicks;
      acc.cost += cost;
      acc.orders = add(acc.orders, vals.orders);
      acc.sales = add(acc.sales, vals.sales);
      acc.itemViews = add(acc.itemViews, vals.itemViews);
      if (vals.cpcBid !== null)
        acc.maxCpcBid = Math.max(acc.maxCpcBid ?? 0, vals.cpcBid);
    }
  }

  const results: GroupResult[] = [...groups.entries()].map(([key, acc]) => {
    const m = metrics(acc);
    const flags: Flag[] = [];
    if (
      m.orders !== null &&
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
      m.orders !== null &&
      m.orders >= minOrdersForScale &&
      m.roasPercent >= targetRoasPercent * 1.5
    )
      flags.push("SCALE_CANDIDATE");
    return { key, rows: acc.rows, maxCpcBid: acc.maxCpcBid, ...m, flags };
  });
  results.sort((a, b) => b.cost - a.cost || a.key.localeCompare(b.key));

  return {
    ...base,
    ok: true,
    rowCount,
    skippedRows: skipped.slice(0, 50),
    skippedRowsTruncated: skipped.length > 50,
    columnsUsed,
    errors: [],
    totals: metrics(total),
    groups: results.slice(0, limit),
    groupCount: results.length
  };
}
