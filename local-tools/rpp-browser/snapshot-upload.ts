import { lstat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { SNAPSHOT_KINDS, prepareSnapshot, type SnapshotInput } from "../../src/rpp/snapshot.js";
import { readManualSnapshot } from "./manual-snapshot.js";
import { RPP_SHOP, SNAPSHOT_UPLOAD_LIMIT, uploadSnapshot, uploadToken } from "./upload.js";

async function main() {
  const args = process.argv.slice(2);
  const manual = args[0] === "--manual";
  if (manual) args.shift();
  if (args.length !== 2 || !["--dry-run", "--send"].includes(args[0])) throw new Error("invalid_arguments");
  const path = resolve(args[1]);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 65536) throw new Error("invalid_manifest");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  async function readBytes(name: string) {
    const file = join(dirname(path), name);
    const s = await lstat(file);
    if (!s.isFile() || s.size > SNAPSHOT_UPLOAD_LIMIT) throw new Error("invalid_file");
    return readFile(file);
  }
  let input: SnapshotInput;
  if (manual) {
    input = await readManualSnapshot(manifest, readBytes);
  } else {
    const files = {} as SnapshotInput["files"];
    for (const kind of SNAPSHOT_KINDS) {
      files[kind] = {
        csvText: new TextDecoder("utf-8", { fatal: true }).decode(await readBytes(kind + ".csv")),
        sourceExportedAt: manifest.sourceExportedAt[kind]
      };
    }
    input = { shop: manifest.shop, acquiredAt: manifest.acquiredAt, period: manifest.period, files };
  }

  const verified = prepareSnapshot(input, RPP_SHOP);
  if (Buffer.byteLength(JSON.stringify(input)) > SNAPSHOT_UPLOAD_LIMIT) throw new Error("payload_too_large");
  if (args[0] === "--dry-run") {
    console.log(JSON.stringify({ ok: true, dryRun: true, id: verified.id, shop: input.shop, period: input.period,
      acquiredAt: verified.payload.acquiredAt, reports: verified.reports.map(report => ({
        kind: report.kind, rows: report.rows, exportedAt: report.reportExportedAt,
        attributionWindows: report.attributionWindows, totals: report.totals
      })),
      files: SNAPSHOT_KINDS.map(kind => ({ kind, sha256: verified.payload.files[kind].sha256,
        sourceExportedAt: verified.payload.files[kind].sourceExportedAt })) }));
    return;
  }
  console.log(JSON.stringify(await uploadSnapshot(input, uploadToken())));
}

main().catch((error: unknown) => {
  const reason = error instanceof Error && /^[a-z0-9_:]+$/.test(error.message) ? error.message : "snapshot_failed";
  console.error(JSON.stringify({ ok: false, reason }));
  process.exitCode = 1;
});
