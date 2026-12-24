import { expect, it, vi } from "vitest";
import { readManualSnapshot } from "../local-tools/rpp-browser/manual-snapshot.js";
import { RPP_SHOP } from "../local-tools/rpp-browser/upload.js";
import { SNAPSHOT_KINDS, prepareSnapshot } from "../src/rpp/snapshot.js";
import { cp932, FILES, PERIOD, zipOf } from "./helpers/rpp-fixtures.js";

const SHOP = RPP_SHOP;
const TIME = "2026-11-29T09:30:00+09:00";
const manifest = {
  shop: SHOP, acquiredAt: "2026-11-29T10:00:00+09:00", period: PERIOD,
  sourceExportedAt: Object.fromEntries(SNAPSHOT_KINDS.map(kind => [kind, TIME])),
  files: Object.fromEntries(SNAPSHOT_KINDS.map(kind => [kind, kind + (kind === "item_report" ? ".zip" : ".csv")]))
};

it("accepts manual ZIP, CP932 and UTF-8 files with independent history timestamps", async () => {
  const input = await readManualSnapshot(manifest, async name => {
    const kind = SNAPSHOT_KINDS.find(k => name.startsWith(k))!;
    return kind === "item_report" ? zipOf(kind) :
      kind === "keyword_report" ? Buffer.from(FILES[kind], "utf8") : cp932(FILES[kind]);
  });
  expect(prepareSnapshot(input, SHOP).reports).toHaveLength(2);
  expect(input.files.keyword_settings.sourceExportedAt).toBe(TIME);
  expect(input.files.keyword_report.csvText).toBe(FILES.keyword_report);
});
it("rejects incomplete, duplicated and escaped inputs before reading the files", async () => {
  const read = vi.fn();
  await expect(readManualSnapshot({ ...manifest, files: {} }, read)).rejects.toThrow("incomplete_manual_manifest");
  for (const item of ["../file.zip", "item_settings.csv"]) {
    await expect(readManualSnapshot({ ...manifest, files: { ...manifest.files, item_report: item } }, read))
      .rejects.toThrow("invalid_manual_filenames");
  }
  expect(read).not.toHaveBeenCalled();
});
