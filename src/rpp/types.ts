/** Shared types for the read-only RPP CSV analysis. */

export interface Warning {
  code: string;
  message: string;
}

/** Bid-like values are kept distinct. Never derive one from another. */
export interface BidValues {
  /** 商品CPC / キーワードCPC: the CPC currently set in RMS (null when blank). */
  configured: number | null;
  /** 目安CPC: a suggestion shown by Rakuten, NOT a set value. */
  suggested: number | null;
  /** 入札単価 (item report): meaning unverified, NOT treated as the set CPC. */
  unit: number | null;
}

export interface WindowVals {
  orders: number | null;
  sales: number | null;
}

/** One validated CSV data row in the normalized shape used for aggregation. */
export interface NormRow {
  line: number;
  campaign: string | null;
  item: string | null;
  keyword: string | null;
  itemName: string | null;
  impressions: number | null;
  clicks: number;
  cost: number;
  itemViews: number | null;
  /** keyed by window label ("720", "12", or "generic") */
  windows: Record<string, WindowVals>;
  /** generic CSV only: user-declared bid column */
  cpcBid: number | null;
  /** native RPP CSV only */
  bids: BidValues | null;
  bulkFeature: string | null;
  reportedCtrPercent: number | null;
}

export interface BidColumnInfo {
  present: boolean;
  columnName: string | null;
}

export interface PeriodInfo {
  label: string;
  start: string | null;
  end: string | null;
}

export interface ReportInfo {
  format: "rpp_native" | "generic";
  reportType: "item" | "keyword" | null;
  executedAt: string | null;
  aggregationUnitLabel: string | null;
  periodLabel: string | null;
  preamblePeriod: { start: string; end: string } | null;
  headerLine: number | null;
  preambleRowCount: number;
  /** distinct 日付 cell values found in data rows */
  dataPeriods: PeriodInfo[];
  periodGranularity: "period" | "daily" | "unknown" | null;
  /** distinct non-blank コントロールカラム values; recorded, not interpreted */
  controlColumnValues: string[];
}
