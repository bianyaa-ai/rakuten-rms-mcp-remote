import { describe, expect, it } from "vitest";
import { compareRppReports } from "../src/rpp/compare.js";
import { report } from "./helpers/rpp-fixtures.js";

function csv(start: string, end: string, exportTime: string, item = "a1") {
  return report("item", `${start} - ${end}`)
    .replace("2026年11月01日～2026年11月28日", [start, end].map((date) => date.replace(/^(\d+)-(\d+)-(\d+)$/, "$1年$2月$3日")).join("～"))
    .replace("2026-11-29 09:01:14", exportTime)
    .replace('"a1"', `"${item}"`)
    .replace('"10","1000","","","","",""', '"30","1000","","0","0","",""');
}

const prior = csv("2026-10-04", "2026-10-31", "2026-12-29 01:00:00");
const compare = (currentCsv: string, previousCsv = prior) => compareRppReports({
  currentCsv, previousCsv, groupBy: "item", minClicks: 20,
  wasteCostThreshold: 1000, minOrdersForScale: 3, limit: 50
});
const current = (exportTime: string, item?: string) => csv("2026-11-01", "2026-11-28", exportTime, item);

describe("RPP report comparison", () => {
  it("withholds waste flags until the last day's attribution window closes in Japan", () => {
    expect(compare(current("2026-12-28 23:59:59"))).toMatchObject({
      ok: true, current: { attributionComplete: false }, groups: [{ currentFlags: [] }]
    });
    expect(compare(current("2026-12-29 00:00:00"))).toMatchObject({
      ok: true, current: { attributionComplete: true }, groups: [{ currentFlags: ["NO_CONVERSION_WASTE"] }]
    });
  });

  it("retains groups absent from either period without imputing zeros", () => {
    expect(compare(current("2026-11-29 09:01:14", "new-item"))).toMatchObject({
      ok: true, groups: [{ key: "new-item", previous: null, delta: null }],
      previousOnly: [{ key: "a1" }], totalsDelta: { clicks: 0, cost: 0 }
    });
  });

  it("rejects overlap and inconsistent period labels", () => {
    const same = current("2026-11-29 09:01:14");
    expect(compare(same, same)).toMatchObject({ ok: false });
    expect(compare(report("item", "2026-10-04 - 2026-10-31"))).toMatchObject({ ok: false });
  });
});
