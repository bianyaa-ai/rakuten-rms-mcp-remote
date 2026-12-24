import { describe, expect, it, vi } from "vitest";
import { jstReportPeriod, snapshotFromCapture, uploadSnapshot } from "../local-tools/rpp-browser/upload.js";
import type { Success } from "../local-tools/rpp-browser/history.js";
import { SNAPSHOT_KINDS, prepareSnapshot } from "../src/rpp/snapshot.js";
import { FILES, PERIOD } from "./helpers/rpp-fixtures.js";

const shop = "IWISS TOOLs 楽天市場店";
const now = new Date("2026-11-29T01:00:00Z");
const captured = new Map(SNAPSHOT_KINDS.map(kind => [kind, FILES[kind]]));
const result: Success = {
  ok: true, mode: "fresh_exports", inventory: [], log: [],
  files: SNAPSHOT_KINDS.map(kind => ({
    kind, rowTimestamp: "2026-11-29 09:30:00", entry: kind + ".csv",
    rows: 1, period: kind.endsWith("_report") ? PERIOD : null, savedAs: kind
  }))
};

describe("RPP capture-to-snapshot transfer", () => {
  it("uses JST for day and month transitions", () => {
    const boundary = new Date("2025-12-31T15:00:00Z");
    expect(jstReportPeriod("previous-month", boundary)).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    expect(() => jstReportPeriod("month-to-date", boundary)).toThrow();
    expect(jstReportPeriod("month-to-date", new Date("2026-01-01T15:00:00Z")))
      .toEqual({ start: "2026-01-01", end: "2026-01-01" });
  });

  it("never builds a body from partial downloads or mismatched report evidence", () => {
    expect(() => snapshotFromCapture(result, shop, PERIOD, new Map(), now)).toThrow("incomplete_capture");
    expect(() => snapshotFromCapture(result, shop, { ...PERIOD, start: "2026-11-02" }, captured, now))
      .toThrow("incomplete_capture");
  });

  it("sends one authenticated request for a complete capture and accepts a duplicate acknowledgement", async () => {
    const input = snapshotFromCapture(result, shop, PERIOD, captured, now);
    const id = prepareSnapshot(input, shop).id;
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, id, duplicate: true }));
    expect(await uploadSnapshot(input, "a".repeat(64), request)).toEqual({ ok: true, id, duplicate: true });
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\.up\.railway\.app\/rpp\/snapshots$/),
      expect.objectContaining({ method: "POST", redirect: "error",
        headers: { Authorization: "Bearer " + "a".repeat(64), "Content-Type": "application/octet-stream" } }));
  });

  it("rejects wrong shop before transfer and does not retry on auth failure", async () => {
    const input = snapshotFromCapture(result, shop, PERIOD, captured, now);
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
    await expect(uploadSnapshot({ ...input, shop: "another store" }, "a".repeat(64), request))
      .rejects.toThrow("shop_mismatch");
    expect(request).not.toHaveBeenCalled();
    await expect(uploadSnapshot(input, "a".repeat(64), request)).rejects.toThrow("upload_failed_http_401");
    expect(request).toHaveBeenCalledTimes(1);
  });
});
