import { spawn } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { RPP_SHOP, uploadToken } from "./upload.js";

const folder = dirname(fileURLToPath(import.meta.url));
const url = "https://rakuten-rms-mcp-remote-production-d136cebe.up.railway.app/rpp/capture-worker";
if (!process.argv[2]) throw new Error("capture_cache_directory_required");
const cacheRoot = resolve(process.argv[2]);
const token = uploadToken();
let stopping = false;
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });

interface Job {
  id: string;
  shop: string;
  period: { start: string; end: string };
  expiresAt: number;
}

async function post(action: "poll" | "result", body: object) {
  return fetch(url + "/" + action, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function acquire(job: Job): Promise<{ outcome: string; snapshotId?: string }> {
  const deadline = Math.min(240000, job.expiresAt - Date.now() - 15000);
  if (deadline <= 0) return Promise.resolve({ outcome: "local_timeout" });
  return new Promise(resolveResult => {
    const loader = pathToFileURL(join(folder, "node_modules/tsx/dist/loader.mjs")).href;
    const child = spawn(process.execPath, ["--import", loader, join(folder, "cli.ts"),
      "--auto-exports", "--upload-snapshot", "--i-confirm-terms-checked", "--confirmed-worker-job",
      "--shop", job.shop, "--period", job.period.start + ":" + job.period.end, "--cache-dir", cacheRoot],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let output = "";
    let diagnostic = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, deadline);
    child.stdout.on("data", chunk => { output = (output + chunk).slice(-4096); });
    child.stderr.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-4096); });
    child.once("error", () => { clearTimeout(timer); resolveResult({ outcome: "capture_failed" }); });
    child.once("close", code => {
      clearTimeout(timer);
      if (timedOut) { resolveResult({ outcome: "local_timeout" }); return; }
      if (code === 0) {
        try {
          const receipt = JSON.parse(output.trim().split(/\r?\n/).at(-1) ?? "");
          if (receipt.ok === true && /^[a-f0-9]{64}$/.test(receipt.id)) {
            resolveResult({ outcome: "succeeded", snapshotId: receipt.id }); return;
          }
        } catch { /* Only a typed receipt may mark the job successful. */ }
      }
      resolveResult({ outcome: /rpp_page_or_login_required|auth_challenge/.test(diagnostic)
        ? "login_required" : /capture_already_pending/.test(diagnostic) ? "reconciliation_required" : "capture_failed" });
    });
  });
}

async function main() {
  while (!stopping) {
    const response = await post("poll", {}).catch(() => null);
    let nextPollMs = response ? 30000 : 60000;
    if (response && response.status !== 204) {
      if (!response.ok) throw new Error("capture_poll_rejected_" + response.status);
      const job = await response.json() as Job;
      const isoDate = /^\d{4}-\d{2}-\d{2}$/;
      if (job.shop !== RPP_SHOP || !/^[a-f0-9-]{36}$/.test(job.id) || !isoDate.test(job.period?.start) ||
          !isoDate.test(job.period?.end) || !Number.isSafeInteger(job.expiresAt)) throw new Error("capture_job_invalid");
      const result = await acquire(job);
      const acknowledgement = await post("result", { id: job.id, ...result });
      if (!acknowledgement.ok) throw new Error("capture_result_not_acknowledged");
      console.log(JSON.stringify({ id: job.id, outcome: result.outcome }));
      nextPollMs = 10000;
    }
    if (!stopping) await delay(nextPollMs);
  }
}

main().catch(error => {
  const reason = error instanceof Error && /^[a-z0-9_]+$/.test(error.message) ? error.message : "capture_worker_stopped";
  console.error(reason);
  process.exitCode = 1;
});
