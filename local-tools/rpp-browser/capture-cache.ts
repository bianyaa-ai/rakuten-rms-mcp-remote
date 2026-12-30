import { readFile, lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { catalogue, selectSnapshot, snapshotMeta } from "../../src/rpp/snapshot-access.js";
import { prepareSnapshot, type PreparedSnapshot, type SnapshotInput } from "../../src/rpp/snapshot.js";
import { readManualSnapshot } from "./manual-snapshot.js";
import { SNAPSHOT_UPLOAD_LIMIT } from "./upload.js";

export async function cacheDecision(input: {
  manifest?: string;
  cacheRoot?: string;
  shop: string;
  period: SnapshotInput["period"];
  refreshAttribution: boolean;
}, now = new Date()) {
  let verified: PreparedSnapshot | undefined;
  if (input.cacheRoot) verified = selectSnapshot(await catalogue({ root: input.cacheRoot, shop: input.shop }, now), input.period);
  if (!verified && input.manifest) {
    const path = resolve(input.manifest);
    const source = await lstat(path);
    if (!source.isFile() || source.size > 65536) throw new Error("invalid_cache_manifest");
    const capture = await readManualSnapshot(JSON.parse(await readFile(path, "utf8")), async name => {
      const file = join(dirname(path), name);
      const info = await lstat(file);
      if (!info.isFile() || info.size > SNAPSHOT_UPLOAD_LIMIT) throw new Error("invalid_cache_file");
      return readFile(file);
    });
    verified = prepareSnapshot(capture, input.shop, now);
  }
  if (!verified) return { acquire: !input.refreshAttribution, reason: "no_cache" };
  const meta = snapshotMeta(verified, now);
  if (meta.period.start !== input.period.start || meta.period.end !== input.period.end)
    return { acquire: !input.refreshAttribution, reason: "period_not_cached" };
  if (input.refreshAttribution) {
    const due = meta.attribution.some(report => Object.values(report.windows)
      .some(window => !window.complete && Date.parse(window.completeFrom) <= now.getTime()));
    return { acquire: due, reason: due ? "attribution_matured_since_export" : "no_attribution_refresh_due" };
  }
  return { acquire: meta.freshness !== "recent", reason: meta.freshness };
}
