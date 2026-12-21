import { describe, expect, it } from "vitest";
import { groupWidgetIds } from "../src/contents/module-groups.js";

describe("groupWidgetIds", () => {
  it("keeps up to ten widget IDs in the single supported WIDGET module", () => {
    const ids = Array.from({ length: 10 }, (_, i) => String(i));
    expect(groupWidgetIds(ids)).toEqual([ids]);
  });

  it("rejects more than ten widgets before any Rakuten write request", () => {
    const ids = Array.from({ length: 11 }, (_, i) => String(i));
    expect(() => groupWidgetIds(ids)).toThrow(/BE0012/);
  });

  it("rejects multiple existing WIDGET modules rather than rebuilding them", () => {
    expect(() => groupWidgetIds(["a", "b"], 2)).toThrow(/WIDGETモジュールは1つのみ/);
  });

  it("rejects empty input", () => {
    expect(() => groupWidgetIds([])).toThrow(/widgetIdがありません/);
  });
});
