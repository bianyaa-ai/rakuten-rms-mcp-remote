import { setTimeout as delay } from "node:timers/promises";

/** Retry only polls. A lost response can leave a claim outstanding, but never replays a result or an RMS operation. */
export async function pollBudgetBridge(request: () => Promise<Response>,
  report: (code: string) => void, wait: (ms: number) => Promise<unknown> = delay) {
  for (const backoff of [1000, 2000, 4000, 8000, 16000, null]) {
    const response = await request().catch(() => null);
    if (response?.ok) return response;
    const status = response?.status;
    if (status !== undefined && status !== 429 && status < 500)
      throw new Error("Worker poll rejected: " + status);
    report(status === undefined ? "network" : String(status));
    if (backoff === null) throw new Error("Worker poll retry limit reached");
    await wait(backoff);
  }
  throw new Error("Worker poll retry limit reached");
}
