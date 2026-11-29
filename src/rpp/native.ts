import { parseNumber } from "./csv.js";
import type {
  BidColumnInfo,
  NormRow,
  PeriodInfo,
  ReportInfo,
  Warning
} from "./types.js";

/**
 * Native Rakuten RPP report CSV (商品別 / キーワード別), as exported from RMS.
 *
 * The caller decodes the CP932 file to Unicode text; this module works on
 * parsed rows only. Column names below are the headers seen in real exports
 * supplied by the user. Nothing here calls Rakuten, and nothing writes CSV.
 */

export const ATTRIBUTION_WINDOWS = ["720", "12"] as const;
export type AttributionWindow = (typeof ATTRIBUTION_WINDOWS)[number];

const H = {
  control: "コントロールカラム",
  date: "日付",
  url: "商品ページURL",
  manageNumber: "商品管理番号",
  itemName: "商品名",
  keyword: "キーワード",
  bulkKeyword: "一括キーワード運用機能",
  ctr: "CTR(%)",
  clicks: "クリック数(合計)",
  cost: "実績額(合計)",
  clicksNew: "クリック数(新規)",
  costNew: "実績額(新規)",
  clicksExisting: "クリック数(既存)",
  costExisting: "実績額(既存)",
  itemCpc: "商品CPC",
  keywordCpc: "キーワードCPC",
  suggestedCpc: "目安CPC",
  bidUnit: "入札単価"
} as const;

export const salesColumn = (w: string) => `売上金額(合計${w}時間)`;
export const ordersColumn = (w: string) => `売上件数(合計${w}時間)`;

const norm = (s: string) => s.normalize("NFKC").trim();

/** Header row = first row (within the first 50) holding both 合計 click and cost columns. */
export function findNativeHeaderRow(rows: string[][]): number {
  const limit = Math.min(rows.length, 50);
  for (let i = 0; i < limit; i++) {
    const cells = rows[i].map(norm);
    if (cells.includes(H.clicks) && cells.includes(H.cost)) return i;
  }
  return -1;
}

const PREAMBLE_KEYS = ["実行日時", "集計単位", "集計期間", "検索条件"];
const DATE_RE = /(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/g;
const ISO_RE = /(\d{4})-(\d{2})-(\d{2})/g;

const iso = (y: string, m: string, d: string) =>
  `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;

function parseJpPeriod(raw: string): { start: string; end: string } | null {
  const s = raw.normalize("NFKC");
  const found = [...s.matchAll(DATE_RE)].map((m) => iso(m[1], m[2], m[3]));
  if (found.length === 0) return null;
  return { start: found[0], end: found[found.length - 1] };
}

function parseIsoPeriod(raw: string): { start: string; end: string } | null {
  const found = [...raw.normalize("NFKC").matchAll(ISO_RE)].map((m) =>
    iso(m[1], m[2], m[3])
  );
  if (found.length === 0) return null;
  return { start: found[0], end: found[found.length - 1] };
}

export interface NativeParseResult {
  errors: string[];
  warnings: Warning[];
  report: ReportInfo;
  rows: NormRow[];
  skippedRows: { line: number; reason: string }[];
  skippedTotal: number;
  columnsUsed: Record<string, string>;
  bidColumns: {
    configured: BidColumnInfo;
    suggested: BidColumnInfo;
    bidUnit: BidColumnInfo;
  };
  duplicateRows: { line: number; firstLine: number; key: string }[];
}

export function parseNativeRpp(
  table: { rows: string[][]; lines: number[] },
  headerIdx: number,
  windows: AttributionWindow[],
  hasUndecodableChars: boolean
): NativeParseResult {
  const { rows: all, lines } = table;
  const header = all[headerIdx].map(norm);
  const col = (name: string) => header.indexOf(name);
  const errors: string[] = [];
  const warnings: Warning[] = [];
  const skipped: { line: number; reason: string }[] = [];

  if (hasUndecodableChars)
    warnings.push({
      code: "ENCODING_SUSPECT",
      message:
        "テキストに U+FFFD（文字化け）が含まれます。CP932 を Unicode に正しく変換してから渡してください。"
    });

  // --- preamble (parsed rows before the header) ---
  const meta: Record<string, string> = {};
  for (let i = 0; i < headerIdx; i++) {
    const first = norm(all[i][0] ?? "");
    const m = /^(.+?)\s*[:：]\s*(.*)$/.exec(first);
    if (m && PREAMBLE_KEYS.includes(m[1].trim())) meta[m[1].trim()] = m[2].trim();
  }
  const unitLabel = meta["集計単位"] ?? null;
  const periodLabel = meta["集計期間"] ?? null;
  const preamblePeriod = periodLabel ? parseIsoPeriod(periodLabel) : null;

  const idx = {
    control: col(H.control),
    date: col(H.date),
    url: col(H.url),
    manage: col(H.manageNumber),
    name: col(H.itemName),
    keyword: col(H.keyword),
    bulk: col(H.bulkKeyword),
    ctr: col(H.ctr),
    clicks: col(H.clicks),
    cost: col(H.cost),
    clicksNew: col(H.clicksNew),
    costNew: col(H.costNew),
    clicksEx: col(H.clicksExisting),
    costEx: col(H.costExisting),
    itemCpc: col(H.itemCpc),
    keywordCpc: col(H.keywordCpc),
    suggested: col(H.suggestedCpc),
    bidUnit: col(H.bidUnit)
  };

  // --- report type: header columns decide, preamble must agree ---
  const headerType: "item" | "keyword" = idx.keyword >= 0 ? "keyword" : "item";
  let preambleType: "item" | "keyword" | null = null;
  if (unitLabel !== null) {
    if (unitLabel.startsWith("商品")) preambleType = "item";
    else if (unitLabel.startsWith("キーワード")) preambleType = "keyword";
    else
      warnings.push({
        code: "UNKNOWN_AGGREGATION_UNIT",
        message: `集計単位 "${unitLabel}" は商品別/キーワードのどちらとも判定できません。ヘッダー列から ${headerType} レポートとして扱います。`
      });
  } else {
    warnings.push({
      code: "PREAMBLE_MISSING",
      message:
        "集計単位などの前置き行がありません。ヘッダー列からレポート種別を推定しました（集計期間の出典は日付列のみ）。"
    });
  }
  if (preambleType && preambleType !== headerType)
    errors.push(
      `集計単位 "${unitLabel}" と列構成が一致しません（ヘッダーは ${headerType} レポート）。別レポートが混在している可能性があるため集計しません。`
    );
  const reportType = headerType;

  if (idx.manage < 0 && idx.url < 0)
    errors.push(
      `商品を識別する列（"${H.manageNumber}" または "${H.url}"）がありません。`
    );

  const cols: Record<string, string> = {
    clicks: H.clicks,
    cost: H.cost
  };
  if (idx.manage >= 0) cols.item = H.manageNumber;
  else if (idx.url >= 0) cols.item = H.url;
  if (idx.name >= 0) cols.itemName = H.itemName;
  if (idx.keyword >= 0) cols.keyword = H.keyword;
  if (idx.date >= 0) cols.date = H.date;

  const winIdx: Record<string, { orders: number; sales: number }> = {};
  for (const w of windows) {
    winIdx[w] = { orders: col(ordersColumn(w)), sales: col(salesColumn(w)) };
    for (const [k, n] of [
      ["orders", ordersColumn(w)],
      ["sales", salesColumn(w)]
    ] as const) {
      if (winIdx[w][k] >= 0) cols[`${k}_${w}h`] = n;
      else
        warnings.push({
          code: "WINDOW_COLUMN_MISSING",
          message: `"${n}" 列がありません。${w}時間の ${k} は未提供（null）として扱い、0 にはしません。`
        });
    }
  }

  const bidColumns = {
    configured: {
      present: (reportType === "keyword" ? idx.keywordCpc : idx.itemCpc) >= 0,
      columnName: reportType === "keyword" ? H.keywordCpc : H.itemCpc
    },
    suggested: { present: idx.suggested >= 0, columnName: H.suggestedCpc },
    bidUnit: { present: idx.bidUnit >= 0, columnName: H.bidUnit }
  };
  const configuredIdx = reportType === "keyword" ? idx.keywordCpc : idx.itemCpc;

  const report: ReportInfo = {
    format: "rpp_native",
    reportType,
    executedAt: meta["実行日時"] ?? null,
    aggregationUnitLabel: unitLabel,
    periodLabel,
    preamblePeriod,
    headerLine: lines[headerIdx],
    preambleRowCount: headerIdx,
    dataPeriods: [],
    periodGranularity: null,
    controlColumnValues: []
  };

  const out: NormRow[] = [];
  const dupes: { line: number; firstLine: number; key: string }[] = [];
  const seen = new Map<string, number>();
  const mixed: number[] = [];
  const splitMismatch: number[] = [];
  const dates = new Map<string, number>();
  const controls = new Set<string>();
  let blankDates = 0;
  const headerJoined = header.join("\u0000");

  for (let r = headerIdx + 1; r < all.length; r++) {
    const cells = all[r];
    const line = lines[r];
    const first = norm(cells[0] ?? "");
    if (
      cells.map(norm).join("\u0000") === headerJoined ||
      PREAMBLE_KEYS.some((k) => first.startsWith(`${k}:`) || first.startsWith(`${k}：`))
    ) {
      mixed.push(line);
      continue;
    }
    if (cells.length < 2) {
      skipped.push({ line, reason: "列数が足りない行です（データ行ではありません）" });
      continue;
    }
    const get = (i: number) => (i >= 0 ? (cells[i] ?? "").trim() : "");
    const item = get(idx.manage) || get(idx.url);
    const itemName = get(idx.name) || null;
    if (!item) {
      skipped.push({ line, reason: "商品管理番号と商品ページURLが空です" });
      continue;
    }
    if (/^(合計|総計|全体)$/.test(item) || (itemName && /^(合計|総計)$/.test(itemName))) {
      skipped.push({
        line,
        reason: "合計行の可能性があるため除外しました（二重計上防止）"
      });
      continue;
    }
    const keyword = reportType === "keyword" ? get(idx.keyword) : "";
    if (reportType === "keyword" && !keyword) {
      skipped.push({ line, reason: "キーワードが空です" });
      continue;
    }
    const clicks = parseNumber(cells[idx.clicks]);
    const cost = parseNumber(cells[idx.cost]);
    if (clicks === null || cost === null || clicks < 0 || cost < 0) {
      skipped.push({
        line,
        reason: "クリック数(合計)/実績額(合計)が数値でない、または負です"
      });
      continue;
    }

    const windowsVals: NormRow["windows"] = {};
    let bad = false;
    for (const w of windows) {
      const orders = winIdx[w].orders >= 0 ? parseNumber(cells[winIdx[w].orders]) : null;
      const sales = winIdx[w].sales >= 0 ? parseNumber(cells[winIdx[w].sales]) : null;
      if ((orders !== null && orders < 0) || (sales !== null && sales < 0)) bad = true;
      windowsVals[w] = { orders, sales };
    }
    if (bad) {
      skipped.push({ line, reason: "売上金額/売上件数が負です" });
      continue;
    }

    const date = get(idx.date);
    if (idx.date >= 0 && !date) blankDates++;
    const key = [date, item, keyword].join("\u0000");
    const prior = seen.get(key);
    if (prior !== undefined) {
      dupes.push({
        line,
        firstLine: prior,
        key: [date, item, keyword].filter(Boolean).join(" / ")
      });
      continue;
    }
    seen.set(key, line);
    if (date) dates.set(date, (dates.get(date) ?? 0) + 1);
    const control = get(idx.control);
    if (control) controls.add(control);

    for (const [a, b, c] of [
      [idx.clicksNew, idx.clicksEx, clicks],
      [idx.costNew, idx.costEx, cost]
    ] as const) {
      if (a < 0 || b < 0) continue;
      const n = parseNumber(cells[a]);
      const e = parseNumber(cells[b]);
      if (n !== null && e !== null && Math.abs(n + e - c) > 0.01) {
        splitMismatch.push(line);
        break;
      }
    }

    out.push({
      line,
      campaign: null,
      item,
      keyword: reportType === "keyword" ? keyword : null,
      itemName,
      impressions: null, // native reports carry no impressions column
      clicks,
      cost,
      itemViews: null,
      windows: windowsVals,
      cpcBid: null,
      bids: {
        configured: configuredIdx >= 0 ? parseNumber(cells[configuredIdx]) : null,
        suggested: idx.suggested >= 0 ? parseNumber(cells[idx.suggested]) : null,
        unit: idx.bidUnit >= 0 ? parseNumber(cells[idx.bidUnit]) : null
      },
      bulkFeature: idx.bulk >= 0 ? get(idx.bulk) || null : null,
      reportedCtrPercent: idx.ctr >= 0 ? parseNumber(cells[idx.ctr]) : null
    });
  }

  // --- mixed / duplicate content: refuse rather than double count ---
  if (mixed.length)
    errors.push(
      `同じCSV内に別の前置き行またはヘッダー行が再出現しています（行 ${mixed.slice(0, 10).join(", ")}）。複数レポートの連結は二重計上になるため集計しません。1ファイルずつ渡してください。`
    );
  if (dupes.length)
    errors.push(
      `同一キー（日付・商品${reportType === "keyword" ? "・キーワード" : ""}）の重複行があります（${dupes.length} 件。例: 行 ${dupes
        .slice(0, 5)
        .map((d) => `${d.line}=行${d.firstLine}`)
        .join(", ")}）。二重計上を避けるため集計しません。`
    );

  // --- period provenance ---
  const periods: (PeriodInfo & { count: number })[] = [...dates.entries()].map(
    ([label, count]) => {
      const p = parseJpPeriod(label);
      return { label, start: p?.start ?? null, end: p?.end ?? null, count };
    }
  );
  report.dataPeriods = periods.map(({ label, start, end }) => ({ label, start, end }));
  const parsed = periods.filter((p) => p.start && p.end) as (PeriodInfo & {
    start: string;
    end: string;
    count: number;
  })[];
  if (periods.length === 0 || parsed.length < periods.length)
    report.periodGranularity = "unknown";
  else
    report.periodGranularity = parsed.every((p) => p.start === p.end)
      ? "daily"
      : "period";
  const sorted = [...parsed].sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].start <= sorted[i - 1].end) {
      errors.push(
        `日付列に重なる集計期間があります（"${sorted[i - 1].label}" と "${sorted[i].label}"）。期間が重複したまま足すと二重計上になるため集計しません。`
      );
      break;
    }
  if (idx.date >= 0 && blankDates > 0)
    warnings.push({
      code: "DATE_BLANK",
      message: `日付が空の行が ${blankDates} 行あります。期間を確認できません。`
    });
  if (idx.date < 0)
    warnings.push({
      code: "DATE_COLUMN_MISSING",
      message: "日付列がありません。集計期間は前置き行の記載のみが根拠です。"
    });
  if (preamblePeriod && sorted.length) {
    const start = sorted[0].start;
    const end = sorted.reduce((m, p) => (p.end > m ? p.end : m), sorted[0].end);
    if (start !== preamblePeriod.start || end !== preamblePeriod.end)
      warnings.push({
        code: "PERIOD_MISMATCH",
        message: `前置き行の集計期間 ${preamblePeriod.start} - ${preamblePeriod.end} と日付列の範囲 ${start} - ${end} が一致しません。`
      });
  }
  if (splitMismatch.length)
    warnings.push({
      code: "TOTAL_SPLIT_MISMATCH",
      message: `クリック数/実績額の 合計 ≠ 新規＋既存 の行があります（${splitMismatch.length} 行。例: 行 ${splitMismatch
        .slice(0, 10)
        .join(", ")}）。`
    });
  report.controlColumnValues = [...controls].slice(0, 10);

  return {
    errors,
    warnings,
    report,
    rows: out,
    skippedRows: skipped.slice(0, 50),
    skippedTotal: skipped.length,
    columnsUsed: cols,
    bidColumns,
    duplicateRows: dupes.slice(0, 20)
  };
}
