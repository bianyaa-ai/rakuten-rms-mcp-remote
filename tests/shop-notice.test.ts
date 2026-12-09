import { describe, expect, it } from "vitest";
import { shopNoticeSchema } from "../src/contents/widgets.js";

const entry = { caption: "Q1. 対応AWGは？", format: "TEXT", text: "A. 工具の適合範囲を確認してください。" };
const notice = { type: "SHOP_NOTICE", body: [entry, entry, entry] };

describe("SHOP_NOTICE", () => {
  it("accepts text-only notice entries in observed RMS format", () => {
    expect(shopNoticeSchema.parse(notice)).toEqual(notice);
  });
  it("rejects empty or excessive entries", () => {
    for (const body of [[], [entry, entry, entry, entry]]) {
      expect(shopNoticeSchema.safeParse({ ...notice, body }).success).toBe(false);
    }
  });
  it("rejects unsupported formats, missing fields and extra properties", () => {
    for (const item of [{ ...entry, format: "HTML" }, { caption: "Q" }, { ...entry, url: "https://example.com" }]) {
      expect(shopNoticeSchema.safeParse({ ...notice, body: [item] }).success).toBe(false);
    }
  });
  it("rejects blank, over-limit and control-character text", () => {
    for (const item of [{ ...entry, caption: " " }, { ...entry, caption: "a".repeat(51) }, { ...entry, text: "a".repeat(1001) }, { ...entry, text: "\u0000" }, { ...entry, text: " " }]) {
      expect(shopNoticeSchema.safeParse({ ...notice, body: [item] }).success).toBe(false);
    }
  });
});
