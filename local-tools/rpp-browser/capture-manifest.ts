import { parseHistoryTimestamp, type Success } from "./history.js";
import { SNAPSHOT_KINDS, type SnapshotInput } from "../../src/rpp/snapshot.js";

/** Convert the already verified five downloads into upload metadata.
 * No browser/network operation. Partial or inventory-only runs never qualify. */
export function captureManifest(result: Success, shop: string, period: SnapshotInput["period"] | undefined, acquiredAt: Date) {
  if (result.mode === "inventory" || !period || result.files.length !== SNAPSHOT_KINDS.length) return null;
  const sourceExportedAt = {} as Record<typeof SNAPSHOT_KINDS[number],string>;
  for (const kind of SNAPSHOT_KINDS) {
    const matching = result.files.filter(f=>f.kind===kind);
    if(matching.length!==1) return null;
    const f=matching[0], ts=parseHistoryTimestamp(f.rowTimestamp);
    if(ts===null || ts>acquiredAt.getTime()) return null;
    if((kind==="item_report"||kind==="keyword_report") &&
       (f.period?.start!==period.start || f.period?.end!==period.end)) return null;
    sourceExportedAt[kind]=new Date(ts).toISOString();
  }
  return {shop,period,acquiredAt:acquiredAt.toISOString(),sourceExportedAt};
}
