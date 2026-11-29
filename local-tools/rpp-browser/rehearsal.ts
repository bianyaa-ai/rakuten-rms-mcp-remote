import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type Change =
  | { kind: "item_cpc"; productId: string; before: number | null; after: number | null }
  | { kind: "keyword_cpc"; productId: string; keyword: string; before: number | null; after: number | null }
  | { kind: "exclusion"; productId: string; before: boolean; after: boolean }
  | { kind: "campaign_budget"; campaignId: string; before: number; after: number }
  | { kind: "campaign_enabled"; campaignId: string; before: boolean; after: boolean };

type Value = number | boolean | null;
type State = ReadonlyMap<string, Value>;

export function changeTarget(change: Change): string {
  const id = "campaignId" in change ? change.campaignId : change.productId;
  return JSON.stringify([change.kind, id, "keyword" in change ? change.keyword : null]);
}

function valid(change: Change): boolean {
  const id = "campaignId" in change ? change.campaignId : change.productId;
  if (!id.trim() || id !== id.trim() || ("keyword" in change && !change.keyword.trim())) return false;
  return [change.before, change.after].every((value) => {
    switch (change.kind) {
      case "campaign_enabled":
      case "exclusion":
        return typeof value === "boolean";
      case "campaign_budget":
        return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
      default:
        return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
    }
  });
}

/** Development-only rehearsal. All mutations occur in an isolated in-memory map. */
export async function rehearseChanges(input: {
  shop: string;
  journalDir: string;
  current: State;
  changes: Change[];
  simulateInterruptedReadback?: boolean;
}) {
  const planned = input.changes.map((change) => ({ target: changeTarget(change), change }))
    .sort((a, b) => Buffer.compare(Buffer.from(a.target), Buffer.from(b.target)));
  if (!input.shop.trim() || !planned.length || planned.length > 200 ||
      planned.some(({ change }) => !valid(change)) ||
      new Set(planned.map(({ target }) => target)).size !== planned.length) {
    return { status: "invalid_plan", simulated: true } as const;
  }
  const id = createHash("sha256").update(JSON.stringify([
    input.shop, planned.map(({ target, change }) => [target, change.before, change.after])
  ])).digest("hex");
  await mkdir(input.journalDir, { recursive: true, mode: 0o700 });
  const logFile = join(input.journalDir, `${id}.jsonl`);
  const conflicts = planned.filter(({ target, change }) => input.current.get(target) !== change.before);
  if (conflicts.length) return { status: "stale_baseline", simulated: true, id, conflicts: conflicts.map(({ target }) => target) } as const;
  const record = (status: string) => JSON.stringify({ id, simulated: true, status, time: new Date().toISOString() }) + "\n";
  try {
    await writeFile(logFile, record("reserved"), { flag: "wx", mode: 0o600, flush: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return { status: "duplicate_or_unresolved", simulated: true, id } as const;
    }
    throw error;
  }

  const after = new Map(input.current);
  for (const { target, change } of planned) after.set(target, change.after);
  const results = input.simulateInterruptedReadback ? [] : planned.map(({ target, change }) => ({
    target, expected: change.after, observed: after.get(target), matched: after.get(target) === change.after
  }));
  const status = results.length === planned.length && results.every((result) => result.matched)
    ? "verified" : "readback_unresolved";
  await writeFile(logFile, record(status), { flag: "a", mode: 0o600, flush: true });
  return { status, simulated: true, id, results } as const;
}
