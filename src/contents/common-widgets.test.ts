import { describe, it, expect } from "vitest";
import { widgetSchema, validateWidgetLocally } from "./widgets.js";

const ranking = { type: "IN_SHOP_RANKING", displayFormat: "LANDSCAPE" };
const filtered = { type: "FILTERED_ITEM_LIST", displayFormat: "LANDSCAPE", body: [{ productAmount: 12, orderRule: "NEW", filter: "IN_STOCK", searchConditions: [{ searchType: "IN_SHOP_CATEGORY", categoryId: "936" }] }] };
const review = { type: "ITEM_REVIEW", body: [{ reviewAmount: 5 }] };
const banners = { type: "LARGE_COMMON_BANNERS", displayFormat: "LANDSCAPE", pcDisplaySettings: { size: 50, alignment: "LEFT" } };

describe("standard common widgets", () => {
  for (const input of [ranking, filtered, review, banners]) {
    it("accepts " + input.type + " without registering", () => {
      const result = validateWidgetLocally(widgetSchema.parse(input));
      expect(result.validatedWidget).toEqual(input);
      expect(result.localValidationOnly).toBe(true);
      expect(result.rakutenApiCalled).toBe(false);
      expect(result.registered).toBe(false);
    });
  }
  it("accepts another category and observed six-item configuration", () => {
    expect(widgetSchema.safeParse({ ...filtered, body: [{ ...filtered.body[0], productAmount: 6, searchConditions: [{ searchType: "IN_SHOP_CATEGORY", categoryId: "123" }] }] }).success).toBe(true);
  });
  it("rejects unsupported settings and unknown fields", () => {
    for (const input of [
      { ...ranking, displayFormat: "PORTRAIT" },
      { ...filtered, body: [{ ...filtered.body[0], productAmount: 99 }] },
      { ...filtered, body: [{ ...filtered.body[0], searchConditions: [{ searchType: "IN_SHOP_CATEGORY", categoryId: "invalid" }] }] },
      { ...review, body: [{ reviewAmount: 99 }] },
      { ...banners, pcDisplaySettings: { size: 100, alignment: "CENTER" } },
      { ...ranking, widgetId: "existing" }
    ]) expect(widgetSchema.safeParse(input).success).toBe(false);
  });
  it("preserves existing SHOP_NOTICE support", () => {
    expect(widgetSchema.safeParse({ type: "SHOP_NOTICE", body: [{ caption: "Q1", format: "TEXT", text: "回答" }] }).success).toBe(true);
  });
});
