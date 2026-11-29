import { isAbsolute, normalize } from "node:path";
import { ingestDownload } from "./ingest.js";
import { KINDS, type Kind } from "./verify.js";

/**
 * OFFLINE input: files the operator already downloaded by hand. No browser,
 * no network. Same verification as the browser workflows.
 *
 * manifest.json:
 *   { "reportPeriod": {"start":"2026-11-01","end":"2026-11-28"},
 *     "files": { "item_report": "item_report.zip", "keyword_report": "...", ... } }
 * Paths are relative to the manifest's directory and may not leave it.
 */
export interface Manifest {
  reportPeriod?: { start: string; end: string };
  files: Partial<Record<Kind, string>>;
}
export type ManifestResult =
  | { ok: true; files: { kind: Kind; path: string; entry: string; rows: number; period: { start: string; end: string } | null; savedAs: string }[]; missing: Kind[] }
  | { ok: false; kind: Kind | "manifest"; reason: string; detail: string; completed: Kind[] };

const MAX_BYTES = 20_000_000;

export async function ingestManifest(
  m: unknown,
  readBytes: (relativePath: string) => Promise<Uint8Array>,
  save: (kind: Kind, text: string) => Promise<string>
): Promise<ManifestResult> {
  const bad = (reason: string, detail: string, kind: Kind | "manifest" = "manifest", completed: Kind[] = []): ManifestResult => ({ ok: false, kind, reason, detail, completed });
  if (typeof m !== "object" || m === null || typeof (m as Manifest).files !== "object" || (m as Manifest).files === null)
    return bad("bad_manifest", "manifest には files オブジェクトが必要です");
  const man = m as Manifest;
  const entries = Object.entries(man.files);
  for (const [k] of entries) if (!(KINDS as readonly string[]).includes(k)) return bad("bad_manifest", `未知の種類です: ${k.slice(0, 50)}`);
  if (entries.length === 0) return bad("bad_manifest", "files が空です");
  const kinds = KINDS.filter((k) => man.files[k] !== undefined);
  if (kinds.some((k) => typeof man.files[k] !== "string" || (man.files[k] as string).trim() === "")) return bad("bad_manifest", "各ファイルは相対パス文字列で指定してください");
  const rp = man.reportPeriod;
  if (kinds.some((k) => k === "item_report" || k === "keyword_report")) {
    if (!rp || !/^\d{4}-\d{2}-\d{2}$/.test(rp.start ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(rp.end ?? "") || rp.start > rp.end)
      return bad("expected_period_missing", "レポートには reportPeriod（YYYY-MM-DD の start/end）が必要です");
  }
  const out: Extract<ManifestResult, { ok: true }>["files"] = [];
  const completed: Kind[] = [];
  // verify everything first; save only if all pass (all-or-nothing)
  const verified: { kind: Kind; path: string; ing: Extract<ReturnType<typeof ingestDownload>, { ok: true }> }[] = [];
  for (const kind of kinds) {
    const path = man.files[kind] as string;
    const n = normalize(path);
    if (isAbsolute(path) || n.startsWith("..") || n.includes("\0")) return bad("unsafe_path", "マニフェストのディレクトリの外は指定できません", kind, completed);
    let bytes: Uint8Array;
    try {
      bytes = await readBytes(n);
    } catch {
      return bad("read_failed", "ファイルを読めません", kind, completed);
    }
    if (bytes.length > MAX_BYTES) return bad("too_large", "ファイルが大きすぎます", kind, completed);
    const ing = ingestDownload(kind, bytes, path, kind === "item_report" || kind === "keyword_report" ? { period: rp } : {});
    if (!ing.ok) return bad(ing.reason, ing.detail, kind, completed);
    verified.push({ kind, path, ing });
    completed.push(kind);
  }
  for (const v of verified) out.push({ kind: v.kind, path: v.path, entry: v.ing.entry, rows: v.ing.rows, period: v.ing.period, savedAs: await save(v.kind, v.ing.text) });
  return { ok: true, files: out, missing: KINDS.filter((k) => !kinds.includes(k)) };
}
