import * as z from "zod/v4";
import { MAX_ROWS } from "./analyze.js";
import { evaluatePeriod } from "./compare.js";

export const inventoryEvidenceSchema = z.strictObject({
  productId: z.string().trim().min(1).max(200),
  availableUnits: z.number().int().nonnegative().nullable(),
  unitsSold: z.number().int().nonnegative().nullable(),
  salesDays: z.number().int().min(1).max(90)
});
type InventoryEvidence = z.infer<typeof inventoryEvidenceSchema>;

export function adviseRpp(input: {
  csvText: string;
  inventory: InventoryEvidence[];
  minimumStockDays: number;
  targetRoasPercent: number;
  limit: number;
}) {
  const evidence = new Map(input.inventory.map((row) => [row.productId, row]));
  if (evidence.size !== input.inventory.length) {
    return { ok: false, error: "在庫・販売実績に商品管理番号の重複があります。" };
  }
  const report = evaluatePeriod({
    csvText: input.csvText, groupBy: "item", format: "rpp_native",
    attributionWindow: "720", targetRoasPercent: input.targetRoasPercent, limit: MAX_ROWS
  });
  if ("error" in report) return { ok: false, error: report.error };
  if (report.reportType !== "item") return { ok: false, error: "商品別RPPレポートを指定してください。" };

  const items = report.analysis.groups.map((group) => {
    const stock = evidence.get(group.itemKey ?? "");
    const available = stock?.availableUnits ?? null;
    const sold = stock?.unitsSold ?? null;
    const stockDays = stock && available !== null && sold !== null && sold > 0
      ? available * stock.salesDays / sold : null;
    let recommendation = "maintain_or_collect_data";
    if (available === 0) recommendation = "review_stockout_exclusion";
    else if (stockDays !== null && stockDays < input.minimumStockDays) recommendation = "hold_increase_low_stock";
    else if (!report.attributionComplete) recommendation = "wait_for_attribution";
    else if (group.flags.some((flag) => flag === "NO_CONVERSION_WASTE" || flag === "LOW_ROAS")) {
      recommendation = "review_bid_reduction";
    } else if (stockDays !== null && group.flags.includes("SCALE_CANDIDATE")) {
      recommendation = "consider_bid_increase";
    }
    return {
      productId: group.itemKey,
      clicks: group.clicks, adSpend: group.cost, observedCpc: group.avgCpc, roasPercent: group.roasPercent,
      availableUnits: available, unitsSold: sold, salesDays: stock?.salesDays ?? null,
      stockDays: stockDays === null ? null : Number(stockDays.toFixed(2)),
      recommendation
    };
  });

  const counts: Record<string, number> = {};
  for (const item of items) counts[item.recommendation] = (counts[item.recommendation] ?? 0) + 1;
  return {
    ok: true, readOnly: true, period: report.period, attributionComplete: report.attributionComplete,
    thresholds: { minimumStockDays: input.minimumStockDays, targetRoasPercent: input.targetRoasPercent },
    counts, items: items.slice(0, input.limit),
    notes: [
      "在庫と販売数量には対象商品の全SKUを集計した同じ店舗の値を入力してください。欠測にはnullを指定してください。",
      "在庫日数は実測販売ペースからの推定です。販売数量が0または欠測の場合は算出しません。",
      "提案は確認候補です。広告設定の適用や在庫・販売実績の自動取得は行いません。"
    ]
  };
}
