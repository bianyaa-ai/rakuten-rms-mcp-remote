import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { rehearseReportJob, type ReportFixture } from "../local-tools/rpp-browser/report-job.js";
import { rehearseCsvUpload } from "../local-tools/rpp-browser/upload-fixture.js";
import { changeTarget, type Change } from "../local-tools/rpp-browser/rehearsal.js";
import { cp932, FILES, PERIOD, zipOf } from "./helpers/rpp-fixtures.js";

it("resumes a generated job without submitting it twice and saves validated ZIP contents", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rpp-export-test-"));
  const receipt = { id: "test-job", shop: "iwiss", kind: "item_report" as const, period: PERIOD };
  let complete = false;
  const fixture: ReportFixture = {
    generate: vi.fn(async () => receipt),
    readStatus: async () => complete ? { state: "complete", receipt } : { state: "pending" },
    download: vi.fn(async () => ({ bytes: zipOf("item_report"), suggestedName: "report.zip" }))
  };
  const save = async (_kind: string, text: string) => {
    const path = join(directory, "report.csv");
    await writeFile(path, text);
    return path;
  };
  try {
    expect(await rehearseReportJob({ ...receipt, fixture, save })).toMatchObject({ ok: false, stage: "pending", receipt });
    expect(fixture.download).not.toHaveBeenCalled();
    complete = true;
    expect(await rehearseReportJob({ ...receipt, fixture, save, existingReceipt: receipt })).toMatchObject({
      ok: true, rows: 1, totals: { clicks: 10, cost: 1000 }
    });
    expect(fixture.generate).toHaveBeenCalledTimes(1);
    expect(await readFile(join(directory, "report.csv"), "utf8")).toBe(FILES.item_report);
    expect(await rehearseReportJob({
      ...receipt, fixture, save, existingReceipt: { ...receipt, shop: "wrong" }
    })).toMatchObject({ stage: "wrong_receipt" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("matches a CP932 upload against all previewed insert, update, delete and exclusion actions", async () => {
  const journalDir = await mkdtemp(join(tmpdir(), "rpp-upload-test-"));
  const previewedChanges: Change[] = [
    { kind: "item_cpc", productId: "a", before: null, after: 20 },
    { kind: "item_cpc", productId: "b", before: 21, after: 25 },
    { kind: "item_cpc", productId: "c", before: 22, after: null },
    { kind: "keyword_cpc", productId: "a", keyword: "工具", before: null, after: 40 },
    { kind: "keyword_cpc", productId: "b", keyword: "工具", before: 41, after: 45 },
    { kind: "keyword_cpc", productId: "c", keyword: "工具", before: 42, after: null },
    { kind: "exclusion", productId: "a", before: false, after: true },
    { kind: "exclusion", productId: "b", before: true, after: false }
  ];
  const current = new Map(previewedChanges.map(change => [changeTarget(change), change.before]));
  const uploads = [
    { kind: "itemCpc" as const, bytes: cp932("コントロールカラム,商品管理番号,商品CPC\nn,a,20\nu,b,25\nd,c,22\n") },
    { kind: "keyword" as const, bytes: cp932("コントロールカラム,商品管理番号,キーワード,キーワードCPC\nn,a,工具,40\nu,b,工具,45\nd,c,工具,42\n") },
    { kind: "exclusion" as const, bytes: cp932("コントロールカラム,商品管理番号\nn,a\nd,b\n") }
  ];
  const input = { shop: "iwiss", journalDir, current, previewedChanges, uploads };
  try {
    expect(await rehearseCsvUpload({ ...input, uploads: uploads.slice(0, 2) })).toMatchObject({ status: "invalid_upload" });
    expect(await rehearseCsvUpload(input)).toMatchObject({ status: "verified", simulated: true });
    expect(await rehearseCsvUpload(input)).toMatchObject({ status: "duplicate_or_unresolved" });
  } finally {
    await rm(journalDir, { recursive: true, force: true });
  }
});

it("reuses a matching export and bounds completion polling without reissuing it", async () => {
  const receipt = { id: "existing", shop: "iwiss", kind: "keyword_report" as const, period: PERIOD };
  const generate = vi.fn();
  const readStatus = vi.fn<ReportFixture["readStatus"]>().mockResolvedValue({ state: "pending" });
  const waitForStatus = vi.fn().mockResolvedValue(undefined);
  const download = vi.fn(async () => ({ bytes: zipOf("keyword_report"), suggestedName: "report.zip" }));
  const fixture: ReportFixture = { findExisting: async () => [receipt], generate, readStatus, download };
  const save = vi.fn(async () => "memory");
  const input = { ...receipt, fixture, save, maxStatusReads: 3, waitForStatus };
  expect(await rehearseReportJob(input)).toMatchObject({ stage: "pending", receipt });
  expect(readStatus).toHaveBeenCalledTimes(3);
  expect(waitForStatus).toHaveBeenCalledTimes(2);
  expect(generate).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  readStatus.mockResolvedValue({ state: "complete", receipt });
  expect(await rehearseReportJob(input)).toMatchObject({ ok: true, simulated: true });
  expect(download).toHaveBeenCalledExactlyOnceWith(receipt);
  expect(generate).not.toHaveBeenCalled();
});

it("never generates again on ambiguous reports or an uncertain generation response", async () => {
  const receipt = { id: "existing", shop: "iwiss", kind: "item_report" as const, period: PERIOD };
  const generate = vi.fn().mockRejectedValue(new Error("transport"));
  const fixture: ReportFixture = { findExisting: async () => [receipt, receipt], generate, readStatus: vi.fn(), download: vi.fn() };
  const input = { ...receipt, fixture, save: vi.fn() };
  expect(await rehearseReportJob(input)).toMatchObject({ stage: "ambiguous_existing_job" });
  expect(generate).not.toHaveBeenCalled();
  expect(await rehearseReportJob({ ...input, fixture: { ...fixture, findExisting: undefined } }))
    .toMatchObject({ stage: "generation_outcome_unknown" });
  expect(generate).toHaveBeenCalledTimes(1);
});
