import { describe, expect, it } from "vitest";
import { groupWidgetIds } from "../src/contents/module-groups.js";

describe("groupWidgetIds", () => {
  it("keeps ten or fewer widget IDs in each module", () => {
    const ids = Array.from({ length: 25 }, (_, i) => String(i));
    const groups = groupWidgetIds(ids);
    expect(groups.map(group => group.length)).toEqual([9, 8, 8]);
    expect(groups.flat()).toEqual(ids);
    expect(groups.every(group => group.length <= 10)).toBe(true);
  });

  it("preserves existing WIDGET modules when the new content is smaller", () => {
    const ids = Array.from({ length: 12 }, (_, i) => String(i));
    const groups = groupWidgetIds(ids, 3);
    expect(groups.map(group => group.length)).toEqual([4, 4, 4]);
    expect(groups.flat()).toEqual(ids);
  });

  it("does not create empty modules", () => {
    expect(() => groupWidgetIds(["only-one"], 2)).toThrow(/パーツ数が不足/);
  });

  it("rejects empty input", () => {
    expect(() => groupWidgetIds([])).toThrow(/widgetIdがありません/);
  });
});
