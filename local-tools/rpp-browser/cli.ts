/**
 * LOCAL-ONLY, read-only RPP helper. Run it on the operator's own PC.
 * NOT part of the Railway image (the Dockerfile copies src/ only).
 *
 * Two modes:
 *  --manifest <file>   OFFLINE: verify + convert files you already downloaded by hand. No browser.
 *  (default)           BROWSER: read the download-history page and download the matching rows.
 *
 * STATUS: the Playwright adapter has NOT been run against the live RMS screens.
 * The matching rules use text the operator observed; the clickable element
 * type and DOM are unverified. Anything unclear stops WITHOUT clicking.
 *
 * Safety: operator logs in by hand in a dedicated local profile; no credentials / cookies / storage
 * are read, printed or exported; no remote-debugging port; MFA / captcha are never bypassed;
 * downloads of existing files only; one attempt per download, no automatic retry.
 *
 * Batch (one browser, one confirmation, files one after another; exact history timestamps, JST as displayed):
 *   npx tsx cli.ts --config .\batch.json --i-confirm-terms-checked
 *   npx tsx cli.ts --shop "<store>" --period 2026-11-01:2026-11-28 --navigation manual --analyze --out rpp-new `
 *     --at "item_report=2026-11-29 20:48:36" --at "exclusion_list=2026-11-29 21:41:05" --i-confirm-terms-checked
 *   (flags override the config; --kinds defaults to the kinds that have --at; the terms flag is never read from a file)
 *
 * Offline:  npx tsx cli.ts --manifest ./manifest.json --out ./rpp-downloads
 * Browser:  npx tsx cli.ts --shop "<store name as shown>" --period 2026-11-01:2026-11-28 \
 *             --max-age-minutes 120 [--not-before 2026-11-29T09:00:00+09:00] \
 *             [--kinds item_report,...] [--inventory-only] --out ./rpp-downloads --i-confirm-terms-checked
 */
import { analyzeRppCsv } from "../../src/rpp/analyze.js";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { buildPlan, type BatchInput } from "./batch.js";
import { classifyUrl } from "./guards.js";
import { runHistoryDownload, type HistoryAdapter, type PageSnapshot } from "./history.js";
import { ingestManifest } from "./manifest.js";
import { resolveJs, SNAPSHOT_JS } from "./snapshot-script.js";
import { KINDS, type Kind } from "./verify.js";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);
const argAll = (name: string): string[] => process.argv.flatMap((v, i) => (v === `--${name}` && process.argv[i + 1] !== undefined ? [process.argv[i + 1]] : []));

async function playwrightAdapter(profileDir: string): Promise<{ adapter: HistoryAdapter; close: () => Promise<void> }> {
  const modName = "playwright-core"; // optional local dependency, resolved at runtime only
  let pw: any;
  try {
    pw = await import(modName);
  } catch {
    throw new Error("playwright-core が見つかりません。このディレクトリで `npm install` と `npx playwright-core install chromium` を実行してください。");
  }
  // Persistent profile dedicated to this tool; headed so the operator can log in; no CDP port.
  const ctx = await pw.chromium.launchPersistentContext(profileDir, { headless: false, acceptDownloads: true });
  let page = ctx.pages()[0] ?? (await ctx.newPage());
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const adapter: HistoryAdapter = {
    goto: async (url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
    },
    snapshot: async () => {
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined); // best effort, single wait
      return (await page.evaluate(SNAPSHOT_JS)) as PageSnapshot;
    },
    clickRowAction: async (ref, timeoutMs) => {
      const handle = (await page.evaluateHandle(resolveJs(ref))).asElement();
      if (!handle) throw new Error("row_changed: 行の内容がスナップショットと一致しないためクリックしません");
      const [dl] = await Promise.all([page.waitForEvent("download", { timeout: timeoutMs }), handle.click({ timeout: timeoutMs })]);
      const chunks: Buffer[] = [];
      for await (const c of await dl.createReadStream()) chunks.push(Buffer.from(c));
      return { suggestedName: dl.suggestedFilename(), bytes: Buffer.concat(chunks) };
    },
    askOperator: async (msg) => (await rl.question(`${msg} [y/N] `)).trim().toLowerCase() === "y",
    // manual navigation: the unique open tab already showing /rpp/download in THIS browser context; no navigation
    selectHistoryPage: async () => {
      const tabs = (ctx.pages() as any[]).filter((p) => {
        const v = classifyUrl(p.url());
        return v.ok && v.page === "download";
      });
      if (tabs.length === 0) return { ok: false, reason: "history_tab_not_found", detail: "/rpp/download を表示しているタブがありません" };
      if (tabs.length > 1) return { ok: false, reason: "history_tab_ambiguous", detail: `/rpp/download のタブが ${tabs.length} 個あります。1つにしてください` };
      page = tabs[0];
      return { ok: true };
    }
  };
  return { adapter, close: async () => { rl.close(); await ctx.close(); } };
}

const saver = (out: string) => async (kind: Kind, text: string) => {
  await mkdir(out, { recursive: true });
  const path = join(out, `${kind}.csv`); // fixed names: untrusted file names never reach the path
  await writeFile(path, text, { encoding: "utf8", mode: 0o600, flag: "wx" }); // never overwrite older data
  return path;
};

async function showResult(result: { ok: boolean; files?: { kind: Kind; savedAs: string }[] }, analyze: boolean) {
  const reports = [];
  if (result.ok && analyze) {
    for (const file of result.files ?? []) {
      if (file.kind !== "item_report" && file.kind !== "keyword_report") continue;
      const analysis = analyzeRppCsv({
        csvText: await readFile(file.savedAs, "utf8"),
        format: "rpp_native",
        groupBy: file.kind === "item_report" ? "item" : "item_keyword",
        attributionWindow: "both",
        limit: 1
      });
      reports.push({
        kind: file.kind, ok: analysis.ok, period: analysis.report?.preamblePeriod ?? null,
        executedAt: analysis.report?.executedAt ?? null, rows: analysis.rowCount,
        totals: analysis.totals, errors: analysis.errors, warnings: analysis.warnings
      });
    }
  }
  console.log(JSON.stringify(analyze ? { ...result, analysis: reports } : result, null, 2));
  process.exitCode = result.ok && reports.every((report) => report.ok) ? 0 : 2;
}

async function main() {
  const configPath = arg("config");
  let cfg: BatchInput | null = null;
  if (configPath) cfg = JSON.parse(await readFile(configPath, "utf8")) as BatchInput;
  const plan = buildPlan(
    cfg,
    { shop: arg("shop"), period: arg("period"), out: arg("out"), navigation: arg("navigation"), kinds: arg("kinds"), at: argAll("at"), maxAgeMinutes: arg("max-age-minutes"), notBefore: arg("not-before"), notAfter: arg("not-after") },
    flag("analyze")
  );
  if ("error" in plan) throw new Error(plan.error);
  const out = resolve(plan.out ?? "./rpp-downloads");
  const manifestPath = arg("manifest");
  if (manifestPath) {
    const base = dirname(resolve(manifestPath));
    const r = await ingestManifest(JSON.parse(await readFile(manifestPath, "utf8")), (p) => readFile(join(base, p)), saver(out));
    await showResult(r, plan.analyze);
    return;
  }
  // use a NEW output directory per run so old downloads are never mixed with new ones
  for (const kind of plan.kinds) {
    const exists = await access(join(out, `${kind}.csv`)).then(() => true, () => false);
    if (exists) throw new Error(`出力先に ${kind}.csv が既にあります。古いデータと混ざらないよう、新しい --out ディレクトリを指定してください: ${out}`);
  }
  // ONE browser, ONE operator confirmation, files downloaded one after another, closed once in `finally`
  const { adapter, close } = await playwrightAdapter(resolve(arg("profile") ?? join(homedir(), ".rpp-local-browser-profile")));
  try {
    const result = await runHistoryDownload(adapter, {
      expectedShop: plan.shop,
      kinds: plan.kinds,
      reportPeriod: plan.reportPeriod,
      exactTimestamps: plan.exactTimestamps,
      navigation: plan.navigation,
      window: plan.window,
      termsConfirmed: flag("i-confirm-terms-checked"),
      inventoryOnly: flag("inventory-only"),
      save: saver(out)
    });
    await showResult(result, plan.analyze);
  } finally {
    await close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "error");
  process.exitCode = 1;
});
