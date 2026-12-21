import { describe, expect, it } from "vitest";
import { validateWidgetLocally, widgetSchema } from "../src/contents/widgets.js";
const entry = (s: string) => ({keywordType: "IN_SHOP_SEARCH" as const, displayText: s, searchText: s});
const input = (body: unknown[]) => ({type: "IN_SHOP_KEYWORDS", body});
describe("IN_SHOP_KEYWORDS", () => {
  it("validates ten entries without network or registration", () => {
    const w = widgetSchema.parse(input(Array.from({length:10}, (_,i)=>entry("鍋"+i))));
    expect(validateWidgetLocally(w)).toMatchObject({ok:true, rakutenApiCalled:false, registered:false});
  });
  it("preserves distinct display and search text", () => {
    const w = input([{...entry("IH 鍋"),displayText:"IH対応鍋"}]);
    expect(widgetSchema.parse(w)).toEqual(w);
  });
  it.each([[], Array.from({length:11},(_,i)=>entry("鍋"+i)), [entry(" ")], [entry("a".repeat(31))], [entry("a\nb")], [entry("IH"),entry("ＩＨ")], [{...entry("鍋"),keywordType:"OTHER"}], [{...entry("鍋"),url:"https://example.com"}]].map(body => ({body})))("rejects invalid body %#", ({body}) => {
    expect(widgetSchema.safeParse(input(body)).success).toBe(false);
  });
});
