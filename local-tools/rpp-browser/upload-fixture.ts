import { decodeCp932 } from "../../src/rpp/cp932.js";
import { parseCsv } from "../../src/rpp/csv.js";
import { DRAFT_HEADERS } from "../../src/rpp/csvdraft.js";
import { changeTarget, rehearseChanges, type Change } from "./rehearsal.js";

type CsvKind = keyof typeof DRAFT_HEADERS;
type Upload = { kind: CsvKind; bytes: Uint8Array };

function decodeUpload(upload: Upload, expected: ReadonlyMap<string, Change>): string[] | null {
  const text = decodeCp932(upload.bytes);
  if (text === null) return null;
  const [header, ...rows] = parseCsv(text);
  if (JSON.stringify(header) !== JSON.stringify(DRAFT_HEADERS[upload.kind]) || !rows.length) return null;
  const targets: string[] = [];
  for (const row of rows) {
    if (row.length !== header.length) return null;
    const [control, productId] = row;
    const keyword = upload.kind === "keyword" ? row[2] : null;
    const kind = upload.kind === "itemCpc" ? "item_cpc" : upload.kind === "keyword" ? "keyword_cpc" : "exclusion";
    const target = JSON.stringify([kind, productId, keyword]);
    const change = expected.get(target);
    if (!change) return null;
    const action = change.kind === "exclusion"
      ? (change.after ? "n" : "d") : change.after === null ? "d" : change.before === null ? "n" : "u";
    if (control !== action) return null;
    if (change.kind !== "exclusion") {
      const value = change.after ?? change.before;
      if (value === null || row.at(-1) !== String(value)) return null;
    }
    targets.push(target);
  }
  return targets;
}

/** Simulated file selection and submission. Uses synthetic deletion rows only. */
export async function rehearseCsvUpload(input: Omit<Parameters<typeof rehearseChanges>[0], "changes"> & {
  previewedChanges: Change[];
  uploads: Upload[];
}) {
  const fail = { status: "invalid_upload", simulated: true } as const;
  const scoped = input.previewedChanges.filter((change) => !("campaignId" in change));
  if (!scoped.length || scoped.length !== input.previewedChanges.length || input.uploads.length > 3
      || input.uploads.some(({ bytes }) => bytes.length > 1_000_000)) return fail;

  const expected = new Map(scoped.map((change) => [
    changeTarget(change), change
  ]));
  const submitted = new Set<string>();
  for (const upload of input.uploads) {
    let targets: string[] | null;
    try {
      targets = decodeUpload(upload, expected);
    } catch {
      return fail;
    }
    if (!targets) return fail;
    for (const target of targets) {
      if (submitted.has(target)) return fail;
      submitted.add(target);
    }
  }
  if (submitted.size !== scoped.length) return fail;
  return rehearseChanges({ ...input, changes: scoped });
}
