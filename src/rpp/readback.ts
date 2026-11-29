import * as z from "zod/v4";
import { kwKey, loadCurrentSettings, type SettingsTexts } from "./settings.js";

const key = z.string().min(1).max(200).refine((value) => value === value.trim() && !value.includes("\u0000"));
const cpc = z.number().positive().nullable();
const productId = key;

export const readbackCheck = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("item_cpc"), productId, expected: cpc }),
  z.strictObject({ type: z.literal("keyword_cpc"), productId, keyword: key, expected: cpc }),
  z.strictObject({ type: z.literal("keyword_removed"), productId, keyword: key }),
  z.strictObject({ type: z.literal("exclusion"), productId, expected: z.boolean() })
]);

type Check = z.infer<typeof readbackCheck>;

export function verifySettingsReadback(input: SettingsTexts & { checks: Check[] }) {
  const loaded = loadCurrentSettings(input);
  if (!loaded.ok) return { ok: false, errors: loaded.errors };
  const { items, keywords, exclusionList } = loaded.data;
  const results = input.checks.map((check) => {
    const item = items.get(check.productId);
    const keyword = "keyword" in check ? keywords.get(kwKey(check.productId, check.keyword)) : undefined;
    const lines = exclusionList.get(check.productId) ?? [];
    const unconfirmed = { check, status: "unconfirmed", observed: null } as const;
    if (item?.ambiguous || keyword?.ambiguous || lines.length > 1) return unconfirmed;
    const result = (observed: number | boolean | null, expected: typeof observed) => ({
      check, observed, status: observed === expected ? "matched" : "mismatch"
    });
    switch (check.type) {
      case "item_cpc":
        if (!item || item.cpcSourcesDisagree || item.itemCpc.status === "invalid") return unconfirmed;
        return result(item.itemCpc.value, check.expected);
      case "keyword_cpc":
        if (!keyword || keyword.keywordCpc.status === "invalid") return unconfirmed;
        return result(keyword.keywordCpc.value, check.expected);
      case "keyword_removed":
        return result(Boolean(keyword), false);
      case "exclusion":
        if (item?.exclusionStatus === "conflict") return unconfirmed;
        return result(lines.length === 1, check.expected);
    }
  });
  return {
    ok: true, allMatched: results.every((entry) => entry.status === "matched"),
    results,
    note: "対象店舗の反映後に取得した全件CSV3種を使用してください。結果はCSVの状態を示します。CPCのnullはCSVの空欄です。"
  };
}
