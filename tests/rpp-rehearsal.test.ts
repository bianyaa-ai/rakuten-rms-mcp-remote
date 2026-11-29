import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { changeTarget, rehearseChanges, type Change } from "../local-tools/rpp-browser/rehearsal.js";

it("logs simulated changes and prevents a concurrent duplicate across all requested settings", async () => {
  const journalDir = await mkdtemp(join(tmpdir(), "rpp-rehearsal-"));
  const changes: Change[] = [
    { kind: "item_cpc", productId: "a", before: 20, after: 25 },
    { kind: "keyword_cpc", productId: "a", keyword: "工具", before: 40, after: null },
    { kind: "exclusion", productId: "b", before: false, after: true },
    { kind: "campaign_budget", campaignId: "1", before: 20000, after: 30000 },
    { kind: "campaign_enabled", campaignId: "1", before: true, after: false }
  ];
  const current = new Map(changes.map((change) => [changeTarget(change), change.before]));
  const input = { shop: "test", journalDir, changes, current };
  try {
    const outcomes = await Promise.all([rehearseChanges(input), rehearseChanges({ ...input, changes: [...changes].reverse() })]);
    const verified = outcomes.find((row) => row.status === "verified");
    expect(verified).toMatchObject({ status: "verified", simulated: true });
    expect(outcomes.map((row) => row.status).sort()).toEqual(["duplicate_or_unresolved", "verified"]);
    expect(verified?.results).toHaveLength(5);
    const log = await readFile(join(journalDir, `${verified?.id}.jsonl`), "utf8");
    expect(log.trim().split("\n").map((line) => JSON.parse(line).status)).toEqual(["reserved", "verified"]);
    expect(current.get(changeTarget(changes[0]))).toBe(20);
    expect(await rehearseChanges({ ...input, current: new Map() })).toMatchObject({ status: "stale_baseline" });
    expect(await rehearseChanges({ ...input, shop: "another fixture", simulateInterruptedReadback: true })).toMatchObject({ status: "readback_unresolved" });
    expect(await rehearseChanges({ ...input, shop: "another fixture" })).toMatchObject({ status: "duplicate_or_unresolved" });
  } finally {
    await rm(journalDir, { force: true, recursive: true });
  }
});
