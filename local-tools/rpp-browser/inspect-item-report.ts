import { lstat, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { ingestDownload } from "./ingest.js";
import { evaluatePeriod } from "../../src/rpp/compare.js";

const [file, start, end] = process.argv.slice(2);
if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(start ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(end ?? "")) {
  console.error("Usage: inspect-item-report.ts <RMS ZIP or CSV> <start> <end>");
  process.exitCode = 2;
} else {
  try {
    const stats = await lstat(file);
    if (!stats.isFile() || stats.size > 20_000_000) throw new Error("invalid_file");
    const result = ingestDownload("item_report", await readFile(file), basename(file), { period: { start, end } });
    if (!result.ok) {
      console.log(JSON.stringify({ ok: false, reason: result.reason }));
      process.exitCode = 2;
    } else {
      const evaluation = evaluatePeriod({ csvText: result.text, format: "rpp_native", groupBy: "item",
        attributionWindow: "both", limit: 1 });
      if ("error" in evaluation) throw new Error("invalid_period_report");
      console.log(JSON.stringify({ ok: true, rows: result.rows, period: result.period,
        exportedAt: evaluation.exportedAt, complete720h: evaluation.attributionComplete,
        cost: evaluation.totals.cost, clicks: evaluation.totals.clicks, avgCpc: evaluation.totals.avgCpc,
        attribution720h: { sales: evaluation.totals.sales, orders: evaluation.totals.orders,
          roasPercent: evaluation.totals.roasPercent, cvr: evaluation.totals.cvr },
        attribution12h: evaluation.totals.secondaryWindow ?? null }));
    }
  } catch {
    console.error("Item report inspection failed.");
    process.exitCode = 2;
  }
}
