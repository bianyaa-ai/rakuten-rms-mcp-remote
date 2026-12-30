import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import express from "express";
import { expect, it } from "vitest";
import { mountCaptureBridge, requestCapture } from "../src/rpp/capture-bridge.js";

const input = { action: "request", purpose: "freshness", retry: false } as const;

it("persists a single queue entry, requires worker authentication and claims it only once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rpp-capture-bridge-"));
  const config = { root: join(directory, "snapshots"), shop: "synthetic-shop" };
  const token = "a".repeat(64);
  const app = express().use(express.json());
  mountCaptureBridge(app, { RPP_SNAPSHOT_INGEST_TOKEN: token }, () => config);
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing address");
    const post = (action: string, body: object, auth = token) => fetch(
      `http://127.0.0.1:${address.port}/rpp/capture-worker/${action}`, {
        method: "POST", headers: { authorization: "Bearer " + auth, "content-type": "application/json" },
        body: JSON.stringify(body)
      }
    );
    const [first, repeated] = await Promise.all([requestCapture(config, input), requestCapture(config, input)]);
    expect(first.job?.id).toBe(repeated.job?.id);
    expect((await post("poll", {}, "b".repeat(64))).status).toBe(401);
    const taken = await post("poll", {});
    expect(await taken.json()).toMatchObject({ id: first.job?.id, state: "running" });
    expect((await post("poll", {})).status).toBe(204);
    const result = await post("result", { id: first.job?.id, outcome: "login_required" });
    expect(await result.json()).toMatchObject({ state: "failed", reason: "login_required" });
    expect(await requestCapture(config, input)).toMatchObject({ ok: false, job: { id: first.job?.id, state: "failed" } });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

it("expires old jobs without issuing another request automatically", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rpp-capture-timeout-"));
  const config = { root: join(directory, "snapshots"), shop: "synthetic-shop" };
  try {
    const first = await requestCapture(config, input, new Date("2026-12-30T04:00:00Z"));
    const later = new Date("2026-12-30T04:06:00Z");
    expect(await requestCapture(config, input, later))
      .toMatchObject({ ok: false, job: { id: first.job?.id, state: "failed", reason: "timeout" } });
    const retry = await requestCapture(config, { ...input, retry: true }, later);
    expect(retry.job?.id).not.toBe(first.job?.id);
    expect(retry.job?.state).toBe("queued");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
