import { analyzeRppCsv } from "../../src/rpp/analyze.js";
import { ingestDownload } from "./ingest.js";

type ReportKind = "item_report" | "keyword_report";
type Period = { start: string; end: string };
type Request = { shop: string; kind: ReportKind; period: Period };
type Receipt = Request & { id: string };
type ExportResult = { state: "pending" | "failed" } | { state: "complete"; receipt: Receipt };
type Download = { bytes: Uint8Array; suggestedName: string };

/** Adapter contract for fixture replay while RMS report generation is unverified. */
export interface ReportFixture {
  findExisting?(request: Request): Promise<Receipt[]>;
  generate(request: Request): Promise<Receipt>;
  readStatus(id: string): Promise<ExportResult>;
  download(receipt: Receipt): Promise<Download>;
}

function calendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function matches(a: Receipt, b: Request, id = a.id): boolean {
  return a.id === id && id.trim() !== "" && a.shop === b.shop && a.kind === b.kind
    && a.period.start === b.period.start && a.period.end === b.period.end;
}

/** One simulated generation and download. A pending job can be resumed by receipt. */
export async function rehearseReportJob(input: Request & {
  fixture: ReportFixture;
  existingReceipt?: Receipt;
  /** Mock-only bounded status polling. A pending receipt can still be resumed explicitly. */
  maxStatusReads?: number;
  waitForStatus?: () => Promise<void>;
  save: (kind: ReportKind, text: string) => Promise<string>;
}) {
  const { shop, kind, period, fixture, existingReceipt, save } = input;
  const request = { shop, kind, period };
  const simulated = true as const;
  if (!shop.trim() || !calendarDate(period.start) || !calendarDate(period.end) || period.start > period.end) {
    return { ok: false, simulated, stage: "invalid_request" };
  }
  const maxReads = input.maxStatusReads ?? 1;
  if (!Number.isInteger(maxReads) || maxReads < 1 || maxReads > 10 || (maxReads > 1 && !input.waitForStatus))
    return { ok: false, simulated, stage: "invalid_poll_limit" };
  let receipt = existingReceipt;
  if (!receipt) {
    const matches = await fixture.findExisting?.(request) ?? [];
    if (matches.length > 1) return { ok: false, simulated, stage: "ambiguous_existing_job" };
    receipt = matches[0];
  }
  if (!receipt) {
    try { receipt = await fixture.generate(request); }
    catch { return { ok: false, simulated, stage: "generation_outcome_unknown" }; }
  }
  if (!matches(receipt, request)) return { ok: false, simulated, stage: "wrong_receipt" };
  let status = await fixture.readStatus(receipt.id);
  for (let reads = 1; status.state === "pending" && reads < maxReads; reads++) {
    await input.waitForStatus!();
    status = await fixture.readStatus(receipt.id);
  }
  if (status.state !== "complete") return { ok: false, simulated, stage: status.state, receipt };
  if (!matches(status.receipt, request, receipt.id)) return { ok: false, simulated, stage: "wrong_completed_job", receipt };
  const dl = await fixture.download(status.receipt);
  const verified = ingestDownload(kind, dl.bytes, dl.suggestedName, { period });
  if (!verified.ok) return { ok: false, simulated, stage: "invalid_download", receipt, reason: verified.reason };
  const analyzed = analyzeRppCsv({
    csvText: verified.text, format: "rpp_native", groupBy: kind === "item_report" ? "item" : "item_keyword",
    attributionWindow: "both", limit: 1
  });
  if (!analyzed.ok) return { ok: false, simulated, stage: "analysis_failed", receipt, errors: analyzed.errors };
  const path = await save(kind, verified.text);
  return { ok: true, simulated, receipt, path, rows: verified.rows, totals: analyzed.totals };
}
