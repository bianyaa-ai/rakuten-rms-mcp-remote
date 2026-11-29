import { decodeCp932 } from "../../src/rpp/cp932.js";
import { verifyFile, type Expectation, type Kind } from "./verify.js";
import { readZip } from "./zip.js";

export type Ingested =
  | { ok: true; text: string; entry: string; rows: number; period: { start: string; end: string } | null }
  | { ok: false; reason: "unexpected_zip_contents" | "bad_zip" | "undecodable" | "verification_failed"; detail: string };

const clip = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);

/**
 * Shared by the browser workflows and the offline manifest: take downloaded
 * bytes (ZIP with one CSV, or a bare CSV), decode CP932 and verify kind /
 * headers / period / rows. Pure; nothing is written.
 */
export function ingestDownload(kind: Kind, bytes: Uint8Array, suggestedName: string, exp?: Expectation): Ingested {
  let csvBytes: Buffer = Buffer.from(bytes);
  let entry = suggestedName;
  if (csvBytes.length >= 2 && csvBytes[0] === 0x50 && csvBytes[1] === 0x4b) {
    try {
      const csvs = readZip(csvBytes).filter((e) => e.name.toLowerCase().endsWith(".csv"));
      if (csvs.length !== 1) return { ok: false, reason: "unexpected_zip_contents", detail: `ZIP内のCSVが ${csvs.length} 件です（1件のはず）` };
      csvBytes = csvs[0].data;
      entry = csvs[0].name;
    } catch (e) {
      return { ok: false, reason: "bad_zip", detail: e instanceof Error ? e.message : "ZIPを読めません" };
    }
  }
  const text = decodeCp932(csvBytes);
  if (text === null) return { ok: false, reason: "undecodable", detail: "CP932として復号できません" };
  const v = verifyFile(kind, text, exp);
  if (!v.ok) return { ok: false, reason: "verification_failed", detail: v.errors.join(" / ") };
  return { ok: true, text, entry: clip(entry), rows: v.rows, period: v.period };
}
