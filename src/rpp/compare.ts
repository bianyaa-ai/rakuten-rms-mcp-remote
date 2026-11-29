import { MAX_ROWS, analyzeRppCsv, type AnalyzeOptions, type Metrics } from "./analyze.js";

const DAY_MS = 86_400_000;
const ATTRIBUTION_MS = 720 * 3_600_000;

function dateInJst(date: string, time = "00:00:00"): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) return NaN;
  const ms = Date.parse(`${date}T${time}+09:00`);
  if (!Number.isFinite(ms)) return NaN;
  return new Date(ms + 9 * 3_600_000).toISOString().slice(0, 19) === `${date}T${time}` ? ms : NaN;
}

export interface CompareOptions {
  currentCsv: string;
  previousCsv: string;
  groupBy: "item" | "keyword" | "item_keyword";
  targetRoasPercent?: number;
  minClicks: number;
  wasteCostThreshold: number;
  minOrdersForScale: number;
  limit: number;
}

function summarizeMetrics(metrics: Metrics) {
  return {
    clicks: metrics.clicks,
    cost: metrics.cost,
    sales: metrics.partialMetrics.includes("sales") ? null : metrics.sales,
    orders: metrics.partialMetrics.includes("orders") ? null : metrics.orders,
    avgCpc: metrics.avgCpc,
    cvr: metrics.cvr,
    roasPercent: metrics.roasPercent
  };
}

function difference(current: Metrics, previous: Metrics) {
  const a = summarizeMetrics(current);
  const b = summarizeMetrics(previous);
  const result = (Object.keys(a) as (keyof typeof a)[]).map((key) => {
    const now = a[key];
    const before = b[key];
    return [key, now === null || before === null ? null : Number((now - before).toFixed(4))];
  });
  return Object.fromEntries(result);
}

export function evaluatePeriod(options: AnalyzeOptions) {
  const analysis = analyzeRppCsv(options);
  const info = analysis.report;
  const period = info?.preamblePeriod;
  if (!analysis.ok || !analysis.totals || !period || !info || info.periodGranularity === "unknown"
    || info.dataPeriods.some((row) => row.start !== period.start || row.end !== period.end)
    || analysis.skippedRows.length > 0) {
    return { error: "全期間で表示した楽天RPPレポートが必要です。期間不一致やスキップ行がある場合は比較できません。", details: analysis.errors };
  }
  const start = dateInJst(period.start);
  const end = dateInJst(period.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
    return { error: "レポートの集計期間を確認できません。" };
  }
  const cutoff = end + DAY_MS + ATTRIBUTION_MS;
  const [reportDate, reportTime] = info.executedAt?.normalize("NFKC").split(/[T ]/) ?? [];
  const exported = reportDate && reportTime ? dateInJst(reportDate, reportTime) : NaN;
  return {
    analysis,
    totals: analysis.totals,
    reportType: info.reportType,
    period,
    start,
    end,
    days: (end - start) / DAY_MS + 1,
    attributionComplete: exported >= cutoff,
    exportedAt: info.executedAt,
    attributionCompleteFromJst: new Date(cutoff + 9 * 3_600_000).toISOString().slice(0, 10)
  };
}

export function compareRppReports(input: CompareOptions) {
  const options = {
    groupBy: input.groupBy, format: "rpp_native" as const, attributionWindow: "720" as const,
    targetRoasPercent: input.targetRoasPercent, minClicks: input.minClicks,
    wasteCostThreshold: input.wasteCostThreshold, minOrdersForScale: input.minOrdersForScale, limit: MAX_ROWS
  };
  const current = evaluatePeriod({ ...options, csvText: input.currentCsv });
  const previous = evaluatePeriod({ ...options, csvText: input.previousCsv });
  if ("error" in current || "error" in previous) {
    return { ok: false, currentError: current.error, previousError: previous.error };
  }
  if (current.reportType !== previous.reportType || previous.end >= current.start || current.days !== previous.days) {
    return { ok: false, error: "同じレポート種別で、重複のない同日数の期間を指定してください。" };
  }
  const key = (group: (typeof current.analysis.groups)[number]) =>
    JSON.stringify([group.itemKey ?? null, group.keyword ?? null, group.key]);
  const oldGroups = new Map(previous.analysis.groups.map((group) => [key(group), group]));
  const groups = current.analysis.groups.map((group) => {
    const prior = oldGroups.get(key(group));
    oldGroups.delete(key(group));
    return {
      key: group.key, item: group.itemKey, keyword: group.keyword,
      current: summarizeMetrics(group), previous: prior ? summarizeMetrics(prior) : null,
      delta: prior ? difference(group, prior) : null,
      currentFlags: current.attributionComplete ? group.flags : []
    };
  });
  const previousOnly = [...oldGroups.values()];
  return {
    ok: true, readOnly: true, attributionHours: 720, reportType: current.reportType,
    current: { period: current.period, exportedAt: current.exportedAt, attributionComplete: current.attributionComplete, attributionCompleteFromJst: current.attributionCompleteFromJst, totals: summarizeMetrics(current.totals) },
    previous: { period: previous.period, exportedAt: previous.exportedAt, attributionComplete: previous.attributionComplete, attributionCompleteFromJst: previous.attributionCompleteFromJst, totals: summarizeMetrics(previous.totals) },
    totalsDelta: difference(current.totals, previous.totals),
    currentGroupCount: groups.length,
    groups: groups.slice(0, input.limit),
    previousOnlyCount: previousOnly.length,
    previousOnly: previousOnly.slice(0, input.limit).map((group) => ({
      key: group.key, item: group.itemKey, keyword: group.keyword, previous: summarizeMetrics(group)
    })),
    notes: [
      "差分は今回−前回です。CVRは比率、ROAS差分はポイントです。片方の期間に出力がない行の差分は算出しません。",
      "720時間の帰属期間は集計最終日の終了時刻から保守的に判定します。出力日時が確認できない期間や帰属期間内の数値は暫定です。",
      "今回の帰属期間が満了したレポートのみ、ROAS・売上件数に基づく候補フラグを返します。"
    ]
  };
}
