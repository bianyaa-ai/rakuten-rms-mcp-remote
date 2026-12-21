import { describe, expect, it } from "vitest";
import { groupWidgetIds } from "../src/contents/module-groups.js";

describe("groupWidgetIds", () => {
  it("keeps all parts in the single supported WIDGET module", () => {
    const ids = Array.from({ length: 42 }, (_, i) => String(i));
    expect(groupWidgetIds(ids)).toEqual([ids]);
  });

  it("rejects multiple WIDGET modules", () => {
    expect(() => groupWidgetIds(["a", "b"], 2)).toThrow(/WIDGETモジュールは1つのみ/);
  });

  it("rejects empty input", () => {
    expect(() => groupWidgetIds([])).toThrow(/widgetIdがありません/);
  });
});
