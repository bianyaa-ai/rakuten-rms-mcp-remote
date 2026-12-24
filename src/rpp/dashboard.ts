import { createHash, timingSafeEqual } from "node:crypto";
import type { Express } from "express";
import { observedMonthlyBudget } from "./budget.js";
import { budgetWorkerStatus } from "./budget-bridge.js";
import { queryMorningSummary, snapshotConfig, type SnapshotConfig } from "./snapshot-access.js";

const digest = (value: string) => createHash("sha256").update(value).digest();
const keyPattern = /^rppd1_[A-Za-z0-9_-]{43}$/;

export function mountRppDashboard(app: Express, env = process.env, getConfig = () => snapshotConfig(env)) {
  app.all("/dashboard/rpp", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "GET") {
      res.set("Allow", "GET").sendStatus(405);
      return;
    }
    const config = getConfig();
    const configured = env.DASHBOARD_RPP_TOKEN_SHA256;
    if (env.DASHBOARD_RPP_ENABLED !== "1" || !config || !configured || !/^[a-f0-9]{64}$/.test(configured)) {
      res.status(503).json({ ok: false, reason: "disabled" });
      return;
    }
    const authorization = req.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const knownOther = [env.RMS_MCP_API_KEY, env.RMS_MCP_OAUTH_PASSCODE, env.RPP_BUDGET_BRIDGE_TOKEN,
      env.RPP_SNAPSHOT_INGEST_TOKEN, env.POINT_BRIDGE_TOKEN];
    const tokenHash = digest(token);
    if (!keyPattern.test(token) || knownOther.some(other => !!other?.trim() && timingSafeEqual(digest(other.trim()), tokenHash)) ||
        env.DASHBOARD_SALES_TOKEN_SHA256 === configured || !timingSafeEqual(Buffer.from(configured, "hex"), tokenHash)) {
      res.status(401).json({ ok: false, reason: "unauthorized" });
      return;
    }
    try {
      res.json(await rppDashboardSummary(config));
    } catch {
      res.status(503).json({ ok: false, reason: "snapshot_unavailable" });
    }
  });
}

export async function rppDashboardSummary(config: SnapshotConfig, now = new Date()) {
  const result = await queryMorningSummary(config, now);
  const budget = observedMonthlyBudget(config.shop, now);
  const targets = result.targets.map(target => {
    const report = target.itemReport;
    return {
      name: target.name, period: target.period, state: target.state,
      acquiredAt: target.snapshot?.acquiredAt ?? null, exportedAt: report?.reportExportedAt ?? null,
      cost: report?.totals.cost ?? null, avgCpc: report?.totals.avgCpc ?? null,
      windows: report ? {
        hours12: { complete: report.attributionWindows.hours12.complete,
          sales: report.totals.secondaryWindow?.sales ?? null, roasPercent: report.totals.secondaryWindow?.roasPercent ?? null },
        hours720: { complete: report.attributionWindows.hours720.complete,
          sales: report.totals.sales, roasPercent: report.totals.roasPercent }
      } : null
    };
  });
  const monthCost = targets.find(target => target.name === "monthToDate")?.cost ?? null;
  return { ok: true, shop: result.shop, checkedAt: result.checkedAt, budget, targets,
    budgetUsedPercent: budget && monthCost !== null ? Number((100 * monthCost / budget.yen).toFixed(2)) : null,
    worker: budgetWorkerStatus(now.getTime()), capacity: result.capacity };
}
