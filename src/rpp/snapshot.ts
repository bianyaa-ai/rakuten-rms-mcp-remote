/**
 * RPP cloud snapshot core, phase 1. No HTTP route, MCP registration or Rakuten
 * calls. The future authenticated transport must bind the expected store and
 * server-controlled root; caller metadata alone is not proof of store identity.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, link, unlink, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_CSV_CHARS, analyzeRppCsv } from "./analyze.js";
import { evaluatePeriod } from "./compare.js";
import { loadCurrentSettings } from "./settings.js";

export const SNAPSHOT_KINDS = [
  "item_report", "keyword_report", "item_settings", "keyword_settings", "exclusion_list"
] as const;
export type SnapshotKind = typeof SNAPSHOT_KINDS[number];
export type SnapshotFile = {
  csvText: string;
  /** RMS download-history row timestamp. Reports also carry their own CSV output timestamp. */
  sourceExportedAt: string;
};
export type SnapshotInput = {
  shop: string;
  acquiredAt: string;
  period: { start: string; end: string };
  files: Record<SnapshotKind, SnapshotFile>;
};
const MAX_BYTES = 32 * 1024 * 1024;
// RMS can register a history row shortly before the report finishes writing.
// Only this ordering check has a tolerance; the actual timestamps stay intact.
const MAX_REPORT_AFTER_HISTORY_MS = 10_000;
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const iso = (s: string) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|\+09:00)$/.test(s)) throw new Error("invalid_timestamp");
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw new Error("invalid_timestamp");
  const offset = s.endsWith("+09:00") ? 9 * 3600000 : 0;
  if (new Date(ms + offset).toISOString().slice(0,19) !== s.slice(0,19)) throw new Error("invalid_timestamp");
  return new Date(ms).toISOString();
};
const exactKeys = (value: unknown, keys: readonly string[]) =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));

export function prepareSnapshot(input: SnapshotInput, expectedShop: string, now = new Date()) {
  if (!exactKeys(input, ["shop", "acquiredAt", "period", "files"]) || !exactKeys(input.period, ["start", "end"])) throw new Error("invalid_snapshot_shape");
  if (!expectedShop || input.shop !== expectedShop) throw new Error("shop_mismatch");
  if (!exactKeys(input.files, SNAPSHOT_KINDS)) throw new Error("missing_or_unknown_file");
  const acquiredAt = iso(input.acquiredAt);
  if (Date.parse(acquiredAt) > now.getTime()) throw new Error("future_acquisition");
  const files = {} as Record<SnapshotKind, SnapshotFile & { sha256: string; bytes: number }>;
  for (const kind of SNAPSHOT_KINDS) {
    const f = input.files[kind];
    if (!exactKeys(f, ["csvText","sourceExportedAt"]) || typeof f.csvText !== "string" ||
        !f.csvText.length || f.csvText.length > MAX_CSV_CHARS || f.csvText.includes("\uFFFD") ||
        f.csvText.includes("\u0000")) throw new Error("invalid_csv:" + kind);
    const sourceExportedAt = iso(f.sourceExportedAt);
    if (Date.parse(sourceExportedAt) > Date.parse(acquiredAt)) throw new Error("export_after_acquisition:" + kind);
    files[kind] = { csvText: f.csvText, sourceExportedAt, sha256: sha(f.csvText), bytes: Buffer.byteLength(f.csvText, "utf8") };
  }
  const reports = (["item_report", "keyword_report"] as const).map(kind => {
    const groupBy = kind === "item_report" ? "item" : "item_keyword";
    const result = evaluatePeriod({ csvText: files[kind].csvText, groupBy, format: "rpp_native", attributionWindow: "both", limit: 1 });
    if ("error" in result || result.reportType !== (kind === "item_report" ? "item" : "keyword") ||
        result.period.start !== input.period.start || result.period.end !== input.period.end ||
        result.analysis.report?.periodGranularity !== "period") throw new Error("report_type_or_period_mismatch:" + kind);
    const exported = result.exportedAt?.normalize("NFKC").replace(" ", "T");
    if (!exported) throw new Error("missing_report_export_time:" + kind);
    const reportExportedAt = iso(exported + "+09:00");
    const reportMs = Date.parse(reportExportedAt);
    const historyMs = Date.parse(files[kind].sourceExportedAt);
    if (reportMs - historyMs > MAX_REPORT_AFTER_HISTORY_MS) throw new Error("report_export_after_history:" + kind);
    if (reportMs < result.end + 86_400_000) throw new Error("report_export_before_period_end:" + kind);
    if (reportMs > Date.parse(acquiredAt)) throw new Error("report_export_after_acquisition:" + kind);
    const cutoff12 = result.end + 86_400_000 + 12 * 3_600_000;
    return { kind, rows: result.analysis.rowCount, reportExportedAt, attributionComplete: result.attributionComplete,
      attributionWindows: {
        hours12: { complete: reportMs >= cutoff12, completeFrom: new Date(cutoff12).toISOString() },
        hours720: { complete: result.attributionComplete, completeFrom: new Date(result.end + 86_400_000 + 720 * 3_600_000).toISOString() }
      },
      attributionCompleteFromJst: result.attributionCompleteFromJst, totals: result.totals, warnings: result.analysis.warnings };
  });
  const settings = loadCurrentSettings({
    itemSettingsCsv: files.item_settings.csvText,
    keywordSettingsCsv: files.keyword_settings.csvText,
    exclusionListCsv: files.exclusion_list.csvText
  });
  if (!settings.ok) throw new Error("invalid_settings");
  const meta = { version: 1 as const, shop: expectedShop, acquiredAt,
    period: { start: input.period.start, end: input.period.end },
    granularity: "period" as const };
  const payload = { ...meta, files };
  const id = sha(JSON.stringify(payload));
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) throw new Error("snapshot_too_large");
  return { id, payload, serialized, reports, settings: { files: settings.data.files, issues: settings.data.issues } };
}

export type PreparedSnapshot = ReturnType<typeof prepareSnapshot>;

// Root must be supplied by trusted server configuration, never a request.
// Immutable content-addressed files are published by atomic hard link, not
// overwrite. A retry of identical content is safe; corrupt existing data fails.
export async function persistSnapshot(root: string, input: SnapshotInput, expectedShop: string, now = new Date()) {
  const prepared = prepareSnapshot(input, expectedShop, now);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const target = join(root, prepared.id + ".json");
  const temp = join(root, ".pending-" + randomUUID());
  const handle = await open(temp, "wx", 0o600);
  try {
    try { await handle.writeFile(prepared.serialized, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    try { await link(temp, target); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const info = await lstat(target);
      if (!info.isFile() || info.size > MAX_BYTES || await readFile(target, "utf8") !== prepared.serialized)
        throw new Error("snapshot_conflict");
    }
  } finally { await unlink(temp); }
  return { id: prepared.id, acquiredAt: prepared.payload.acquiredAt, period: prepared.payload.period };
}

export async function readSnapshot(root: string, id: string, expectedShop: string, now = new Date()) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("invalid_snapshot_id");
  const path = join(root, id + ".json");
  const info = await lstat(path);
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error("invalid_snapshot_file");
  const serialized = await readFile(path, "utf8");
  if (sha(serialized) !== id) throw new Error("snapshot_hash_mismatch");
  const payload = JSON.parse(serialized);
  if (payload.version !== 1 || payload.granularity !== "period") throw new Error("unsupported_snapshot");
  const files = Object.fromEntries(SNAPSHOT_KINDS.map(k => [k, {
    csvText: payload.files[k].csvText, sourceExportedAt: payload.files[k].sourceExportedAt
  }])) as SnapshotInput["files"];
  const verified = prepareSnapshot({ shop: payload.shop, acquiredAt: payload.acquiredAt, period: payload.period, files }, expectedShop, now);
  if (verified.id !== id || verified.serialized !== serialized) throw new Error("snapshot_hash_mismatch");
  return verified;
}

// Exact-period only until daily coverage is implemented. No inferred zeros.
export function snapshotSummary(snapshot: PreparedSnapshot, period: SnapshotInput["period"]) {
  const availablePeriod = snapshot.payload.period;
  if (period.start !== availablePeriod.start || period.end !== availablePeriod.end)
    return { ok: false as const, reason: "period_not_available", requestedPeriod: period, availablePeriod, totals: null };
  return { ok: true as const, snapshotId: snapshot.id, shop: snapshot.payload.shop,
    acquiredAt: snapshot.payload.acquiredAt, period: availablePeriod, reports: snapshot.reports,
    note: "商品別とキーワード別の合計は加算しない。帰属期間満了の判定は出力時点。"};
}

export function snapshotPerformance(snapshot: PreparedSnapshot, kind: "item_report" | "keyword_report", period: SnapshotInput["period"], limit = 50) {
  const summary = snapshotSummary(snapshot, period);
  if (!summary.ok) return summary;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
  const result = analyzeRppCsv({ csvText: snapshot.payload.files[kind].csvText,
    groupBy: kind === "item_report" ? "item" : "item_keyword", format: "rpp_native", attributionWindow: "both", limit });
  const complete = snapshot.reports.find(r => r.kind === kind)?.attributionComplete === true;
  return { ...result, snapshotId: snapshot.id, acquiredAt: snapshot.payload.acquiredAt, period,
    attributionComplete: complete, groups: result.groups.map(g => ({ ...g, flags: complete ? g.flags : [] })) };
}
