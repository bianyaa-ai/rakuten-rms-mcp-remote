import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Express } from "express";
import * as z from "zod/v4";
import { morningPeriods } from "./morning-periods.js";
import { catalogue, selectSnapshot, snapshotConfig, snapshotMeta, type SnapshotConfig } from "./snapshot-access.js";
import { validIngestToken } from "./snapshot-ingest.js";
import type { SnapshotInput } from "./snapshot.js";

const leaseMs = 5 * 60_000;
const jobSchema = z.object({
  id: z.uuid(), shop: z.string(), period: z.object({ start: z.iso.date(), end: z.iso.date() }),
  state: z.enum(["queued", "running", "succeeded", "failed"]),
  updatedAt: z.number(), expiresAt: z.number(), reason: z.string().nullable(),
  refreshAttribution: z.boolean(), snapshotId: z.string().nullable()
});
type Job = z.infer<typeof jobSchema>;
const results = z.strictObject({
  id: z.uuid(),
  outcome: z.enum(["succeeded", "login_required", "capture_failed", "local_timeout", "reconciliation_required"]),
  snapshotId: z.string().regex(/^[a-f0-9]{64}$/).optional()
});

// The service has one replica. Serializing the journal transitions prevents
// duplicate claims from concurrent MCP and worker requests.
let tail: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>) {
  const result = tail.then(fn, fn);
  tail = result.catch(() => undefined);
  return result;
}

function journalPath(config: SnapshotConfig) {
  return join(dirname(config.root), "capture-job.json");
}

async function save(config: SnapshotConfig, job: Job) {
  const path = journalPath(config);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = path + "." + randomUUID();
  await writeFile(temporary, JSON.stringify(job), { flag: "wx", mode: 0o600 });
  try { await rename(temporary, path); }
  catch (error) { await unlink(temporary).catch(() => undefined); throw error; }
  return job;
}

async function load(config: SnapshotConfig, now: number) {
  let job: Job;
  try {
    job = jobSchema.parse(JSON.parse(await readFile(journalPath(config), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (job.shop !== config.shop) throw new Error("capture_shop_mismatch");
  if ((job.state === "running" || job.state === "queued") && job.expiresAt <= now)
    return save(config, { ...job, state: "failed", updatedAt: now, reason: "timeout" });
  return job;
}

const samePeriod = (a: SnapshotInput["period"], b: SnapshotInput["period"]) => a.start === b.start && a.end === b.end;

export function requestCapture(config: SnapshotConfig, input: { action: "request" | "status"; purpose: "freshness" | "attribution"; retry: boolean }, now = new Date()) {
  return serial(async () => {
    const time = now.getTime();
    const existing = await load(config, time);
    if (input.action === "status") return { ok: true, job: existing };
    if (existing?.state === "queued" || existing?.state === "running") return { ok: true, job: existing };
    const all = await catalogue(config, now);
    const current = morningPeriods(now).last7Days;
    const prior = morningPeriods(new Date(time - 7 * 86_400_000)).last7Days;
    const period = [current, prior].find(range => {
      const cached = selectSnapshot(all, range);
      if (input.purpose === "attribution") {
        return cached && snapshotMeta(cached, now).attribution.some(report =>
          Object.values(report.windows).some(window => !window.complete && Date.parse(window.completeFrom) <= time));
      }
      return !cached || (samePeriod(range, current) && snapshotMeta(cached, now).freshness === "stale");
    });
    if (!period) return { ok: true, source: "cache", job: existing };
    if (existing?.state === "failed" && samePeriod(existing.period, period) && !input.retry) return { ok: false, job: existing };
    const job = await save(config, { id: randomUUID(), shop: config.shop, period, state: "queued", updatedAt: time,
      expiresAt: time + leaseMs, refreshAttribution: input.purpose === "attribution", reason: null, snapshotId: null });
    return { ok: true, job };
  });
}

export function mountCaptureBridge(app: Express, env = process.env, getConfig = () => snapshotConfig(env)) {
  app.post("/rpp/capture-worker/:action", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const config = getConfig();
    if (!config) { res.sendStatus(503); return; }
    if (!validIngestToken(req.get("authorization"), env.RPP_SNAPSHOT_INGEST_TOKEN)) { res.sendStatus(401); return; }
    try {
      await serial(async () => {
        const now = Date.now();
        const job = await load(config, now);
        if (req.params.action === "poll") {
          if (job?.state !== "queued") { res.sendStatus(204); return; }
          res.json(await save(config, { ...job, state: "running", updatedAt: now, expiresAt: now + leaseMs }));
          return;
        }
        if (req.params.action !== "result") { res.sendStatus(404); return; }
        const result = results.safeParse(req.body);
        if (!result.success || job?.state !== "running" || result.data.id !== job.id) { res.sendStatus(409); return; }
        const outcome = result.data.outcome;
        const snapshot = outcome === "succeeded" && result.data.snapshotId
          ? (await catalogue(config)).find(entry => entry.id === result.data.snapshotId &&
            samePeriod(entry.payload.period, job.period) && Date.parse(entry.payload.acquiredAt) >= job.updatedAt)
          : undefined;
        const state = snapshot ? "succeeded" : "failed";
        const saved = await save(config, { ...job, state, updatedAt: now, snapshotId: snapshot?.id ?? null,
          reason: snapshot ? null : outcome === "succeeded" ? "snapshot_not_verified" : outcome });
        res.json(saved);
      });
    } catch { res.sendStatus(503); }
  });
}
