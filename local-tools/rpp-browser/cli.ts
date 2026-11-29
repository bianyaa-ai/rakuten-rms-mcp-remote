/**
 * LOCAL-ONLY, read-only RPP download helper. Run it on the operator's own PC.
 * NOT part of the Railway image (the Dockerfile copies src/ only).
 *
 * STATUS: the Playwright adapter below has NOT been run against the live RMS
 * screens. The workflow is covered only by mock-adapter tests.
 *
 * Safety:
 *  - the operator logs in by hand in a dedicated local browser profile;
 *  - no credentials / cookies / storage are read, printed or exported;
 *  - no remote-debugging port is opened;
 *  - MFA / captcha are never bypassed (the run stops and hands back);
 *  - only downloads of existing files; no ad setting is changed;
 *  - one attempt per download, no automatic retry.
 *
 * Usage (after `npm install` in this directory and `npx playwright-core install chromium`):
 *   npx tsx cli.ts --shop "<store name as shown in RMS>" \
 *     --kinds item_report,keyword_report,item_settings,keyword_settings,exclusion_list \
 *     --period 2026-11-01:2026-11-28 --selectors ./selectors.json --out ./rpp-downloads \
 *     --i-confirm-terms-checked
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { KINDS, type Kind } from "./verify.js";
import { runDownloadWorkflow, type BrowserAdapter, type Selectors } from "./workflow.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function loadSelectors(path: string | undefined): Promise<Selectors> {
  const file = path ?? new URL("./selectors.template.json", import.meta.url).pathname;
  const j = JSON.parse(await readFile(file, "utf8")) as Selectors;
  return { shopName: j.shopName ?? null, downloadHistoryRows: j.downloadHistoryRows ?? null, download: { ...Object.fromEntries(KINDS.map((k) => [k, null])), ...j.download } as Selectors["download"], pages: j.pages };
}

async function playwrightAdapter(profileDir: string): Promise<{ adapter: BrowserAdapter; close: () => Promise<void> }> {
  const modName = "playwright-core"; // optional local dependency, resolved at runtime only
  let pw: any;
  try {
    pw = await import(modName);
  } catch {
    throw new Error("playwright-core が見つかりません。このディレクトリで `npm install` と `npx playwright-core install chromium` を実行してください。");
  }
  // Persistent profile dedicated to this tool; headed so the operator can log in; no CDP port.
  const ctx = await pw.chromium.launchPersistentContext(profileDir, { headless: false, acceptDownloads: true });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const adapter: BrowserAdapter = {
    currentUrl: async () => page.url(),
    goto: async (url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
    },
    textOf: async (sel) => {
      const el = await page.$(sel);
      return el ? ((await el.textContent()) ?? "") : null;
    },
    textsOf: async (sel) => (await page.$$eval(sel, (els: any[]) => els.map((e) => e.textContent ?? ""))) as string[],
    download: async (sel, timeoutMs) => {
      const [dl] = await Promise.all([page.waitForEvent("download", { timeout: timeoutMs }), page.click(sel, { timeout: timeoutMs })]);
      const chunks: Buffer[] = [];
      for await (const c of await dl.createReadStream()) chunks.push(Buffer.from(c));
      return { suggestedName: dl.suggestedFilename(), bytes: Buffer.concat(chunks) };
    },
    askOperator: async (msg) => (await rl.question(`${msg} [y/N] `)).trim().toLowerCase() === "y"
  };
  return { adapter, close: async () => { rl.close(); await ctx.close(); } };
}

async function main() {
  const shop = arg("shop") ?? "";
  const kinds = (arg("kinds") ?? KINDS.join(",")).split(",").map((s) => s.trim()) as Kind[];
  if (kinds.some((k) => !(KINDS as readonly string[]).includes(k))) throw new Error(`--kinds は ${KINDS.join(", ")} から選んでください`);
  const [start, end] = (arg("period") ?? "").split(":");
  const period = start && end ? { start, end } : undefined;
  const out = resolve(arg("out") ?? "./rpp-downloads");
  const profile = resolve(arg("profile") ?? join(homedir(), ".rpp-local-browser-profile"));
  const selectors = await loadSelectors(arg("selectors"));
  const expectations = Object.fromEntries(kinds.map((k) => [k, k.endsWith("_report") ? { period } : {}]));

  const { adapter, close } = await playwrightAdapter(profile);
  try {
    await mkdir(out, { recursive: true });
    const result = await runDownloadWorkflow(adapter, {
      expectedShop: shop,
      kinds,
      expectations,
      selectors,
      termsConfirmed: flag("i-confirm-terms-checked"),
      save: async (kind, text) => {
        const path = join(out, `${kind}.csv`); // fixed names: untrusted file names never reach the path
        await writeFile(path, text, { encoding: "utf8", mode: 0o600 });
        return path;
      }
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 2;
  } finally {
    await close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "error");
  process.exitCode = 1;
});
