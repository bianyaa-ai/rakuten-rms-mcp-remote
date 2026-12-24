import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { expect, it } from "vitest";
import { mountRppDashboard } from "../src/rpp/dashboard.js";

it("serves only an authenticated saved-data GET and never treats missing spend as zero", async () => {
  const root = await mkdtemp(join(tmpdir(), "rpp-dashboard-"));
  const key = "rppd1_" + "a".repeat(43);
  const env = {
    DASHBOARD_RPP_ENABLED: "1",
    DASHBOARD_RPP_TOKEN_SHA256: createHash("sha256").update(key).digest("hex"),
    RMS_MCP_API_KEY: "another-key"
  };
  const app = express();
  mountRppDashboard(app, env, () => ({ root, shop: "test-store" }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing_port");
    const get = (path: string, token: string, method = "GET") => fetch("http://127.0.0.1:" + address.port + path,
      { method, headers: { authorization: "Bearer " + token } });
    expect((await get("/dashboard/rpp", env.RMS_MCP_API_KEY)).status).toBe(401);
    expect((await get("/dashboard/rpp", key, "POST")).status).toBe(405);
    expect((await get("/dashboard/sales", key)).status).toBe(404);
    const response = await get("/dashboard/rpp", key);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ ok: true, shop: "test-store", budget: null, budgetUsedPercent: null,
      targets: Array.from({ length: 3 }, () => expect.objectContaining({ cost: null, avgCpc: null, windows: null })) });
    env.RMS_MCP_API_KEY = key;
    expect((await get("/dashboard/rpp", key)).status).toBe(401);
    env.DASHBOARD_RPP_ENABLED = "0";
    expect((await get("/dashboard/rpp", key)).status).toBe(503);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
