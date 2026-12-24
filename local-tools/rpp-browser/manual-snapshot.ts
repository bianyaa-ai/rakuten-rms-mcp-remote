import { SNAPSHOT_KINDS, type SnapshotInput } from "../../src/rpp/snapshot.js";
import { ingestManifest, type Manifest } from "./manifest.js";
import { RPP_SHOP } from "./upload.js";

export async function readManualSnapshot(value: unknown, readBytes: (name: string) => Promise<Uint8Array>) {
  if (!value || typeof value !== "object") throw new Error("invalid_manual_manifest");
  const manifest = value as Partial<Omit<SnapshotInput, "files">> & { files?: Manifest["files"]; sourceExportedAt?: Record<string, string> };
  if (manifest.shop !== RPP_SHOP || !manifest.acquiredAt || !manifest.period || !manifest.files ||
      !manifest.sourceExportedAt || typeof manifest.sourceExportedAt !== "object" ||
      Object.keys(manifest.files).length !== SNAPSHOT_KINDS.length || Object.keys(manifest.sourceExportedAt).length !== SNAPSHOT_KINDS.length ||
      SNAPSHOT_KINDS.some(kind => !Object.hasOwn(manifest.files!, kind) ||
        !Object.hasOwn(manifest.sourceExportedAt!, kind) || typeof manifest.sourceExportedAt![kind] !== "string"))
    throw new Error("incomplete_manual_manifest");
  const captured = {} as SnapshotInput["files"];
  const manifestFiles = Object.values(manifest.files);
  if (manifestFiles.some(name => typeof name !== "string" || !/^[^/\\:\x00-\x1f]+\.(csv|zip)$/i.test(name)) ||
      new Set(manifestFiles.map(name => name.toLowerCase())).size !== SNAPSHOT_KINDS.length)
    throw new Error("invalid_manual_filenames");
  const result = await ingestManifest({ reportPeriod: manifest.period, files: manifest.files }, readBytes,
    async (kind, csvText) => {
      captured[kind] = { csvText, sourceExportedAt: manifest.sourceExportedAt![kind] };
      return kind;
    });
  if (!result.ok) throw new Error("manual_" + result.kind + "_" + result.reason);
  if (result.missing.length) throw new Error("incomplete_manual_manifest");
  return { shop: manifest.shop, acquiredAt: manifest.acquiredAt, period: manifest.period, files: captured };
}
