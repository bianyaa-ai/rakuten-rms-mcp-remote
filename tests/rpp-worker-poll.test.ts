import { expect, it, vi } from "vitest";
import { pollBudgetBridge } from "../src/rpp/worker-poll.js";

it("reconnects after a lost connection and a temporary HTTP failure", async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const pause = vi.fn().mockResolvedValue(undefined);
  const report = vi.fn();
  expect((await pollBudgetBridge(request, report, pause)).status).toBe(204);
  expect(pause.mock.calls).toEqual([[1000], [2000]]);
  expect(report.mock.calls).toEqual([["network"], ["503"]]);
});

it("does not repeat rejected credentials and bounds repeated outages", async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }));
  const pause = vi.fn().mockResolvedValue(undefined);
  await expect(pollBudgetBridge(request, vi.fn(), pause)).rejects.toThrow("401");
  expect(request).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
  request.mockReset().mockRejectedValue(new Error("offline"));
  await expect(pollBudgetBridge(request, vi.fn(), pause)).rejects.toThrow("retry limit");
  expect(request).toHaveBeenCalledTimes(6);
});
