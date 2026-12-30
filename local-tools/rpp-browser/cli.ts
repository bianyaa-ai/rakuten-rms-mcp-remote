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
 * Fresh exports (opt-in; you request each export by hand in RMS, the tool finds the ONE new row per kind, no timestamps typed):
 *   npx tsx cli.ts --fresh-exports --shop "<store>" --period 2026-11-01:2026-11-29 --analyze --out rpp-new --i-confirm-terms-checked
 * Read-only form inspection (sanitized static labels only, no clicks):
 *   npx tsx cli.ts --inspect-report-form [--inspect-pages reports,items,exclude] --shop "<store>" --out rpp-form --i-confirm-terms-checked
 *
 * In manual / fresh / inspect runs the official R-Login page is opened once at launch (after the terms flag and validation);
 * --no-open-login keeps the blank start page. It is never reopened and never filled in.
 *
 * Offline:  npx tsx cli.ts --manifest ./manifest.json --out ./rpp-downloads
 * Browser:  npx tsx cli.ts --shop "<store name as shown>" --period 2026-11-01:2026-11-28 \
 *             --max-age-minutes 120 [--not-before 2026-11-29T09:00:00+09:00] \
 *             [--kinds item_report,...] [--inventory-only] --out ./rpp-downloads --i-confirm-terms-checked
 */
import { analyzeRppCsv } from "../../src/rpp/analyze.js";
import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { buildPlan, freshModeError, type BatchInput } from "./batch.js";
import { freshPreflight, runFreshExports } from "./fresh.js";
import { R_LOGIN_URL, shouldOpenLogin } from "./login.js";
import { INSPECT_PAGES, inspectPreflight, runFormInspection, type FormInspectAdapter, type InspectPage, type RawForm } from "./inspect.js";
import { classifyUrl, pageUrl, type PageName } from "./guards.js";
import { checkStore, preflight, runHistoryDownload, type HistoryAdapter, type PageSnapshot } from "./history.js";
import { captureManifest } from "./capture-manifest.js";
import { ingestManifest } from "./manifest.js";
import { INSPECT_JS, resolveJs, SNAPSHOT_JS } from "./snapshot-script.js";
import { jstReportPeriod, snapshotFromCapture, SNAPSHOT_UPLOAD_LIMIT, uploadSnapshot, uploadToken } from "./upload.js";
import { KINDS, type Kind } from "./verify.js";
import { setTimeout as delay } from "node:timers/promises";
import type { FreshOptions } from "./fresh.js";
import { cacheDecision } from "./capture-cache.js";
import { persistSnapshot } from "../../src/rpp/snapshot.js";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);
const argAll = (name: string): string[] => process.argv.flatMap((v, i) => (v === `--${name}` && process.argv[i + 1] !== undefined ? [process.argv[i + 1]] : []));

async function playwrightAdapter(profileDir: string, openLogin: boolean) {
  const modName = "playwright-core"; // optional local dependency, resolved at runtime only
  let pw: any;
  try {
    pw = await import(modName);
  } catch {
    throw new Error("playwright-core が見つかりません。このディレクトリで `npm install` と `npx playwright-core install chromium` を実行してください。");
  }
  // Persistent profile dedicated to this tool; headed so the operator can log in; no CDP port.
  const ctx = await pw.chromium.launchPersistentContext(profileDir, { headless: false, acceptDownloads: true, timeout: 20000 });
  let page = ctx.pages()[0] ?? (await ctx.newPage());
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  if (openLogin) {
    // once, at launch only: the official R-Login page. No autofill, no RPP entry, never reopened after the operator confirms.
    await page.goto(R_LOGIN_URL, { waitUntil: "domcontentloaded" });
    console.log("R-Loginを開きました。ご自身でログインしてください（このツールはID・パスワードを入力しません）。");
  }
  // the ONE open tab on exactly /rpp/<name> in this browser context; no navigation
  const selectTab = async (name: PageName) => {
    const tabs = (ctx.pages() as any[]).filter((p) => {
      const v = classifyUrl(p.url());
      return v.ok && v.page === name;
    });
    if (tabs.length === 0) return { ok: false as const, reason: "history_tab_not_found", detail: `/rpp/${name} を表示しているタブがありません` };
    if (tabs.length > 1) return { ok: false as const, reason: "history_tab_ambiguous", detail: `/rpp/${name} のタブが ${tabs.length} 個あります。1つにしてください` };
    page = tabs[0];
    return { ok: true as const };
  };
  const adapter: HistoryAdapter & FormInspectAdapter = {
    selectPage: selectTab,
    inspectForm: async () => {
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
      return (await page.evaluate(INSPECT_JS)) as RawForm;
    },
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
      const controller = new AbortController();
      const end = setTimeout(() => controller.abort(), timeoutMs);
      const cancel = () => { void dl.cancel().catch(() => undefined); };
      controller.signal.addEventListener("abort", cancel, { once: true });
      try {
        const stream: Readable = await dl.createReadStream();
        if (controller.signal.aborted) {
          stream.destroy();
          throw new Error("download_body_timeout");
        }
        const abortStream = () => stream.destroy(new Error("download_body_timeout"));
        controller.signal.addEventListener("abort", abortStream, { once: true });
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of stream) {
          const bytes = Buffer.from(chunk);
          size += bytes.length;
          if (size > SNAPSHOT_UPLOAD_LIMIT) throw new Error("download_body_too_large");
          chunks.push(bytes);
        }
        return { suggestedName: dl.suggestedFilename(), bytes: Buffer.concat(chunks, size) };
      } finally {
        clearTimeout(end);
        cancel();
      }
    },
    askOperator: async (msg) => (await rl.question(`${msg} [y/N] `)).trim().toLowerCase() === "y",
    selectHistoryPage: () => selectTab("download")
  };
  const autoExport = async (shop: string, period: NonNullable<FreshOptions["reportPeriod"]>, kinds: Kind[]) => {
    const verify = (name: PageName) => async () => {
      const snapshot = await adapter.snapshot();
      const where = classifyUrl(snapshot.url);
      if (!where.ok || where.page !== name) throw new Error("rpp_page_or_login_required");
      const store = checkStore(snapshot.controls, shop);
      if (!store.ok) throw new Error(store.reason);
    };
    const open = async (name: PageName) => {
      await page.goto(pageUrl(name), { waitUntil: "domcontentloaded", timeout: 15000 });
      await verify(name)();
    };
    const click = (label: string) => page.getByRole("button", { name: label, exact: true }).click({ timeout: 10000 });
    await open("download");
    return {
      request: async () => {
        for (const kind of kinds) {
          if (kind === "item_report" || kind === "keyword_report") {
            await open("reports");
            const item = kind === "item_report";
            await page.locator(item ? "#rdReportTypeItem" : "#rdReportTypeKeyword").check();
            await page.locator("#rdPeriodAll").check();
            const dates = page.locator("#dpReportDateSelection input");
            if (await dates.count() !== 2) throw new Error("report_dates_unrecognized");
            for (const [index, date] of [period.start, period.end].entries()) {
              await dates.nth(index).fill(date);
              await dates.nth(index).press("Tab");
            }
            if (await dates.nth(0).inputValue() !== period.start || await dates.nth(1).inputValue() !== period.end ||
                !(await page.locator("#cb12H").isChecked()) || !(await page.locator("#cb720H").isChecked()))
              throw new Error("report_period_or_attribution_mismatch");
            await click(item ? "全商品レポートダウンロード" : "全キーワードレポートダウンロード");
          } else if (kind === "exclusion_list") {
            await open("exclude");
            await click("除外済み商品全件ダウンロード");
          } else {
            await open("items");
            await click("全件ダウンロード");
            await page.getByText(kind === "item_settings" ? "登録済み商品全件ダウンロード" :
              "手動登録済みキーワード全件ダウンロード", { exact: true }).click({ timeout: 10000 });
          }
        }
        await open("download");
      },
      refreshHistory: async () => { await verify("download")(); await click("更新"); },
      wait: async () => { await delay(5000); }
    };
  };
  return {
    adapter, autoExport,
    waitForBrowserClose: async () => { await new Promise<void>(resolve => ctx.once("close", resolve)); },
    close: async () => { rl.close(); await ctx.close(); }
  };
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
  const send = flag("upload-snapshot");
  const preset = arg("period-preset");
  if (preset && (arg("period") || cfg?.period)) throw new Error("期間とプリセットは同時に指定できません");
  const range = preset ? jstReportPeriod(preset) : undefined;
  const plan = buildPlan(
    cfg,
    { shop: arg("shop"), period: range ? `${range.start}:${range.end}` : arg("period"), out: arg("out"), navigation: arg("navigation"), kinds: arg("kinds"), at: argAll("at"), maxAgeMinutes: arg("max-age-minutes"), notBefore: arg("not-before"), notAfter: arg("not-after") },
    flag("analyze")
  );
  if ("error" in plan) throw new Error(plan.error);
  if (send && (!flag("i-confirm-terms-checked") || flag("manifest") || flag("inspect-report-form") ||
      flag("inventory-only") || plan.analyze || !plan.reportPeriod || plan.kinds.length !== KINDS.length))
    throw new Error("--upload-snapshot requires terms confirmation, five kinds and a report period");
  const token = send ? uploadToken() : undefined;
  const captured = new Map<Kind, string>();
  let captureBytes = 0;
  const out = resolve(plan.out ?? "./rpp-downloads");
  const manifestPath = arg("manifest");
  if (manifestPath) {
    const base = dirname(resolve(manifestPath));
    const r = await ingestManifest(JSON.parse(await readFile(manifestPath, "utf8")), (p) => readFile(join(base, p)), saver(out));
    await showResult(r, plan.analyze);
    return;
  }
  const profileDir = resolve(arg("profile") ?? join(homedir(), ".rpp-local-browser-profile"));
  if (flag("prepare-session")) {
    if (!flag("i-confirm-terms-checked") || send) throw new Error("session_preflight_failed");
    const browser = await playwrightAdapter(profileDir, true);
    try { await browser.waitForBrowserClose(); }
    finally { await browser.close(); }
    return;
  }
  if (flag("inspect-report-form")) {
    // read-only, sanitized static labels of the exact RPP screens; no clicks, manual navigation
    const pages = (arg("inspect-pages") ?? "reports").split(",").map((x) => x.trim()) as InspectPage[];
    if (pages.some((x) => !(INSPECT_PAGES as readonly string[]).includes(x))) throw new Error(`--inspect-pages は ${INSPECT_PAGES.join(", ")} から選んでください`);
    for (const pg of pages) if (await access(join(out, `form-${pg}.json`)).then(() => true, () => false)) throw new Error(`出力先に form-${pg}.json が既にあります。新しい --out ディレクトリを指定してください: ${out}`);
    const termsOk = flag("i-confirm-terms-checked");
    const { adapter, close } = await playwrightAdapter(profileDir, shouldOpenLogin({
      mode: "inspect", navigation: "manual", inventoryOnly: false, termsConfirmed: termsOk, optOut: flag("no-open-login"),
      valid: inspectPreflight({ expectedShop: plan.shop, pages, termsConfirmed: termsOk }) === null
    }));
    try {
      const r = await runFormInspection(adapter, {
        expectedShop: plan.shop, pages, termsConfirmed: flag("i-confirm-terms-checked"),
        save: async (pg, json) => { await mkdir(out, { recursive: true }); const path = join(out, `form-${pg}.json`); await writeFile(path, json, { encoding: "utf8", mode: 0o600, flag: "wx" }); return path; }
      });
      console.log(JSON.stringify(r.ok ? { ok: true, pages: r.pages.map((x) => ({ page: x.page, itemCount: x.itemCount, savedAs: x.savedAs })), log: r.log } : r, null, 2));
      if (r.ok) console.log(`保存しました: ${r.pages.map((x) => x.savedAs).join(" / ")}\n共有する前にファイルを開き、個人情報や店舗の機密がないか確認してください。`);
      process.exitCode = r.ok ? 0 : 2;
    } finally {
      await close();
    }
    return;
  }
  const automatic = flag("auto-exports");
  const fresh = automatic || flag("fresh-exports");
  if (fresh) {
    const err = freshModeError(plan, { inventoryOnly: flag("inventory-only"), navigationFlag: arg("navigation") ?? cfg?.navigation });
    if (err) throw new Error(err);
  }
  const save = send ? async (kind: Kind, text: string) => {
    captureBytes += Buffer.byteLength(text);
    if (captureBytes > SNAPSHOT_UPLOAD_LIMIT || captured.has(kind)) throw new Error("invalid_capture");
    captured.set(kind, text);
    return kind;
  } : saver(out);
  // use a NEW output directory per run so old downloads are never mixed with new ones
  for (const kind of send ? [] : plan.kinds) {
    const exists = await access(join(out, `${kind}.csv`)).then(() => true, () => false);
    if (exists) throw new Error(`出力先に ${kind}.csv が既にあります。古いデータと混ざらないよう、新しい --out ディレクトリを指定してください: ${out}`);
  }
  // ONE browser, ONE operator confirmation, files downloaded one after another, closed once in `finally`
  const maxRun = arg("max-run-minutes");
  const termsOk = flag("i-confirm-terms-checked");
  const valid = fresh
    ? freshPreflight({ expectedShop: plan.shop, kinds: plan.kinds, reportPeriod: plan.reportPeriod, termsConfirmed: termsOk, maxRunMinutes: maxRun ? Number(maxRun) : undefined }) === null
    : preflight({ expectedShop: plan.shop, kinds: plan.kinds, reportPeriod: plan.reportPeriod, exactTimestamps: plan.exactTimestamps, navigation: plan.navigation, window: plan.window, termsConfirmed: termsOk, inventoryOnly: flag("inventory-only"), save: async () => "" }) === null;
  const cacheRoot = arg("cache-dir") ? resolve(arg("cache-dir")!) : undefined;
  if (automatic) {
    if (!valid || !plan.reportPeriod || !send || !cacheRoot || plan.kinds.length !== KINDS.length)
      throw new Error("auto_exports_preflight_failed");
    const decision = await cacheDecision({ manifest: arg("cache-manifest"), cacheRoot, shop: plan.shop,
      period: plan.reportPeriod, refreshAttribution: flag("refresh-attribution") });
    if (!flag("confirmed-worker-job") && !decision.acquire) {
      console.log(JSON.stringify({ ok: true, source: "cache", reason: decision.reason }));
      return;
    }
  }
  const { adapter, autoExport, close } = await playwrightAdapter(profileDir, !automatic && shouldOpenLogin({
    mode: fresh ? "fresh" : "history", navigation: fresh ? "manual" : plan.navigation, inventoryOnly: flag("inventory-only"),
    termsConfirmed: termsOk, optOut: flag("no-open-login"), valid
  }));
  try {
    const automation = automatic ? await autoExport(plan.shop, plan.reportPeriod!, plan.kinds) : undefined;
    const pending = automation && cacheRoot
      ? join(cacheRoot, `pending-${plan.reportPeriod!.start}-${plan.reportPeriod!.end}`) : undefined;
    const result = fresh
      ? await runFreshExports(adapter, {
          expectedShop: plan.shop, kinds: plan.kinds, reportPeriod: plan.reportPeriod, termsConfirmed: flag("i-confirm-terms-checked"),
          maxRunMinutes: maxRun ? Number(maxRun) : undefined, save,
          autoExport: automation && pending && cacheRoot ? {
            ...automation, request: async () => {
              await mkdir(cacheRoot, { recursive: true });
              try { await writeFile(pending, "", { flag: "wx", mode: 0o600 }); }
              catch (error) {
                if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("capture_already_pending");
                throw error;
              }
              await automation.request();
            }
          } : undefined
        })
      : await runHistoryDownload(adapter, {
      expectedShop: plan.shop,
      kinds: plan.kinds,
      reportPeriod: plan.reportPeriod,
      exactTimestamps: plan.exactTimestamps,
      navigation: plan.navigation,
      window: plan.window,
      termsConfirmed: flag("i-confirm-terms-checked"),
      inventoryOnly: flag("inventory-only"),
      save
    });
    if (token) {
      if (!result.ok) {
        console.error(JSON.stringify({ ok: false, stage: result.stage, reason: result.reason }));
        process.exitCode = 2;
        return;
      }
      const input = snapshotFromCapture(result, plan.shop, plan.reportPeriod, captured, new Date());
      const receipt = await uploadSnapshot(input, token);
      if (pending && cacheRoot) {
        await persistSnapshot(cacheRoot, input, plan.shop);
        await unlink(pending);
      }
      console.log(JSON.stringify(receipt));
      return;
    }
    if (result.ok) {
      const capture = captureManifest(result, plan.shop, plan.reportPeriod, new Date());
      if (capture) await writeFile(join(out,"capture-manifest.json"), JSON.stringify(capture,null,2), {encoding:"utf8",mode:0o600,flag:"wx"});
    }
    await showResult(result, plan.analyze);
  } finally {
    await close();
  }
}

main().catch((e) => {
  const reason = e instanceof Error ? e.message : "error";
  console.error(flag("auto-exports") && !/^[a-z0-9_:]+$/.test(reason)
    ? "auto_exports_browser_or_storage_failure" : reason);
  process.exitCode = 1;
});
