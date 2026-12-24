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
