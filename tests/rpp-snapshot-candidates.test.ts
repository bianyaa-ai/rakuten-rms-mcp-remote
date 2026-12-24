import { expect, it } from "vitest";
import { analyzeRppCsv } from "../src/rpp/analyze.js";
import { candidateDefaults, classifyCandidate } from "../src/rpp/snapshot-candidates.js";
import { FILES } from "./helpers/rpp-fixtures.js";

const group = analyzeRppCsv({ csvText: FILES.item_report, format: "rpp_native",
  groupBy: "item", attributionWindow: "both" }).groups[0];

it("uses only mature primary attribution and explicit evidence of no return", () => {
  const zero = { ...group, cost: 1000, clicks: 20, sales: 0, orders: 0, roasPercent: 0 };
  expect(classifyCandidate(zero, false, candidateDefaults)).toBe("attribution_pending");
  expect(classifyCandidate(zero, true, candidateDefaults)).toBe("priority_exclusion_review");
  expect(classifyCandidate({ ...zero, sales: null }, true, candidateDefaults)).toBe("additional_exclusion_review");
  expect(classifyCandidate({ ...zero, sales: null, orders: null, roasPercent: null }, true, candidateDefaults))
    .toBe("insufficient_data");
});

it("applies a configurable threshold to reported ROAS", () => {
  const profitable = { ...group, cost: 100, orders: 1, sales: 950, roasPercent: 950 };
  expect(classifyCandidate(profitable, true, candidateDefaults)).toBe("maintain_or_review_increase");
  expect(classifyCandidate(profitable, true, { ...candidateDefaults, increase: 900 })).toBe("increase_candidate");
});
