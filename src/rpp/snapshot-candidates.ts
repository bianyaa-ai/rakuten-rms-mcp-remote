import type { GroupResult } from "./analyze.js";

export const candidateDefaults = {
  increase: 1000, reviewIncrease: 700, maintain: 500, reviewDecrease: 300,
  zeroSalesCost: 1000, zeroOrderClicks: 20
};

export function classifyCandidate(group: GroupResult, complete: boolean, rules: typeof candidateDefaults) {
  if (!complete) return "attribution_pending";
  if (group.cost >= rules.zeroSalesCost && group.sales === 0 && group.orders === 0) return "priority_exclusion_review";
  if (group.clicks >= rules.zeroOrderClicks && group.orders === 0 && (group.sales === null || group.sales === 0))
    return "additional_exclusion_review";
  if (group.roasPercent === null || group.orders === null || group.cost === 0) return "insufficient_data";
  if (group.roasPercent >= rules.increase && group.orders > 0) return "increase_candidate";
  if (group.roasPercent >= rules.reviewIncrease) return "maintain_or_review_increase";
  if (group.roasPercent >= rules.maintain) return "maintain";
  if (group.roasPercent >= rules.reviewDecrease) return "review_decrease";
  return "priority_improvement";
}

export interface CandidateEvidence {
  productId: string;
  availableUnits: number | null;
  marginPercent: number | null;
}

export function classifyCandidateWithEvidence(
  group: GroupResult, complete: boolean, rules: typeof candidateDefaults, evidence?: CandidateEvidence
) {
  if (!complete) return "attribution_pending";
  if (evidence?.availableUnits === 0) return "review_stockout_exclusion";
  const recommendation = classifyCandidate(group, complete, rules);
  const margin = evidence?.marginPercent ?? null;
  if (group.sales !== null && !group.partialMetrics.includes("sales") && margin !== null &&
      group.cost > group.sales * margin / 100) return "review_bid_reduction_below_break_even";
  if (recommendation === "increase_candidate" || recommendation === "maintain_or_review_increase") {
    if (margin === null || evidence?.availableUnits == null) return "verify_stock_and_margin_before_increase";
    if (group.sales === null || group.partialMetrics.includes("sales") ||
        group.cost >= group.sales * margin / 100) return "hold_increase_without_positive_contribution";
  }
  return recommendation;
}
