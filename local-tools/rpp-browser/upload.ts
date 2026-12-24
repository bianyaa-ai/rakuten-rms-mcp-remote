import { SNAPSHOT_KINDS, prepareSnapshot, type SnapshotInput } from "../../src/rpp/snapshot.js";
import { morningPeriods } from "../../src/rpp/morning-periods.js";
import { captureManifest } from "./capture-manifest.js";
import type { Success } from "./history.js";
import type { Kind } from "./verify.js";

export const SNAPSHOT_UPLOAD_LIMIT = 32 * 1024 * 1024;
export const RPP_SHOP = "IWISS TOOLs 楽天市場店";
const ENDPOINT = "https://rakuten-rms-mcp-remote-production-d136cebe.up.railway.app/rpp/snapshots";

export function jstReportPeriod(mode: string, now = new Date()): SnapshotInput["period"] {
  const jst = new Date(now.getTime() + 9 * 3600000);
  const year = jst.getUTCFullYear(), month = jst.getUTCMonth();
  const iso = (m: number, d: number) => new Date(Date.UTC(year, m, d)).toISOString().slice(0, 10);
  if (mode === "previous-month") return { start: iso(month - 1, 1), end: iso(month, 0) };
  const periods = morningPeriods(now);
  if (mode === "yesterday") return periods.yesterday;
  if (mode === "last-7-days") return periods.last7Days;
  if (mode === "month-to-date" && periods.monthToDate) return periods.monthToDate;
  throw new Error(mode === "month-to-date" ? "当月の前日までの実績期間はまだありません" : "不明な期間プリセット");
}

export function snapshotFromCapture(result: Success, shop: string, period: SnapshotInput["period"] | undefined,
  captured: ReadonlyMap<Kind, string>, now: Date): SnapshotInput {
  const metadata = captureManifest(result, shop, period, now);
  if (!metadata || captured.size !== SNAPSHOT_KINDS.length) throw new Error("incomplete_capture");
  const files = {} as SnapshotInput["files"];
  for (const kind of SNAPSHOT_KINDS) {
    const csvText = captured.get(kind);
    if (csvText === undefined) throw new Error("incomplete_capture");
    files[kind] = { csvText, sourceExportedAt: metadata.sourceExportedAt[kind] };
  }
  return { shop: metadata.shop, period: metadata.period, acquiredAt: metadata.acquiredAt, files };
}

export function uploadToken() {
  const token = process.env.RPP_SNAPSHOT_INGEST_TOKEN;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new Error("missing_ingest_token");
  return token;
}

export async function uploadSnapshot(input: SnapshotInput, token: string, request = fetch) {
  const verified = prepareSnapshot(input, RPP_SHOP);
  const body = JSON.stringify(input);
  if (Buffer.byteLength(body) > SNAPSHOT_UPLOAD_LIMIT) throw new Error("payload_too_large");
  const response = await request(ENDPOINT, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/octet-stream" }, body
  });
  if (!response.ok) throw new Error("upload_failed_http_" + response.status);
  const result = await response.json() as { ok?: boolean; id?: string; duplicate?: boolean };
  if (result.ok !== true || typeof result.id !== "string" || !/^[a-f0-9]{64}$/.test(result.id) ||
      (result.duplicate !== true && result.id !== verified.id)) throw new Error("invalid_upload_acknowledgement");
  return { ok: true, id: result.id, duplicate: result.duplicate === true };
}
