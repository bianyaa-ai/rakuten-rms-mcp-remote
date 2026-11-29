import { analyzeRppCsv } from "../../src/rpp/analyze.js";
import { parseCsvWithLines } from "../../src/rpp/csv.js";
import { EXCLUSION_LIST_HEADERS, ITEM_SETTINGS_HEADERS, KEYWORD_SETTINGS_HEADERS } from "../../src/rpp/settings.js";

export const KINDS = ["item_report", "keyword_report", "item_settings", "keyword_settings", "exclusion_list"] as const;
export type Kind = (typeof KINDS)[number];

export interface Expectation {
  /** reports: the period the operator expects (ISO dates). Required for report kinds. */
  period?: { start: string; end: string };
  minRows?: number;
  exactRows?: number;
}

const SETTINGS_HEADERS: Record<string, readonly string[]> = {
  item_settings: ITEM_SETTINGS_HEADERS,
  keyword_settings: KEYWORD_SETTINGS_HEADERS,
  exclusion_list: EXCLUSION_LIST_HEADERS
};

export type Verdict =
  | { ok: true; rows: number; period: { start: string; end: string } | null; periodChecked: boolean }
  | { ok: false; errors: string[] };

/** Offline check that a downloaded file is the kind we asked for, for the period we expect. */
export function verifyFile(kind: Kind, text: string, exp: Expectation = {}): Verdict {
  const errors: string[] = [];
  let rows = 0;
  let period: { start: string; end: string } | null = null;
  let periodChecked = false;
  if (kind === "item_report" || kind === "keyword_report") {
    const r = analyzeRppCsv({
      csvText: text,
      groupBy: kind === "item_report" ? "item" : "item_keyword",
      format: "rpp_native",
      limit: 1
    });
    if (!r.ok) return { ok: false, errors: r.errors };
    const want = kind === "item_report" ? "item" : "keyword";
    if (r.report?.reportType !== want) errors.push(`レポート種別が違います（期待 ${want}、実際 ${r.report?.reportType ?? "不明"}）`);
    rows = r.rowCount;
    period = r.report?.preamblePeriod ?? null;
    if (!exp.period) errors.push("レポートには期待する集計期間（period）の指定が必要です");
    else {
      periodChecked = true;
      if (!period) errors.push("ファイルの前置きから集計期間を読み取れません");
      else if (period.start !== exp.period.start || period.end !== exp.period.end)
        errors.push(`集計期間が違います（期待 ${exp.period.start} - ${exp.period.end}、実際 ${period.start} - ${period.end}）`);
    }
  } else {
    const want = SETTINGS_HEADERS[kind];
    let parsed;
    try {
      parsed = parseCsvWithLines(text);
    } catch (e) {
      return { ok: false, errors: [e instanceof Error ? e.message : "CSVを解析できません"] };
    }
    const h = parsed.rows.slice(0, 50).findIndex((c) => c.length === want.length && c.every((v, i) => v.trim() === want[i]));
    if (h < 0) errors.push(`ヘッダー行が一致しません。期待: ${want.join(",")}`);
    else rows = parsed.rows.length - h - 1;
  }
  if (exp.exactRows !== undefined && rows !== exp.exactRows) errors.push(`行数が違います（期待 ${exp.exactRows}、実際 ${rows}）`);
  if (exp.minRows !== undefined && rows < exp.minRows) errors.push(`行数が少なすぎます（期待 ${exp.minRows} 以上、実際 ${rows}）`);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, rows, period, periodChecked };
}
