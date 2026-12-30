import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { once } from "node:events";
import { FILES, PERIOD } from "./helpers/rpp-fixtures.js";
import { prepareSnapshot, persistSnapshot, readSnapshot, SNAPSHOT_KINDS, type SnapshotInput } from "../src/rpp/snapshot.js";
import { dataStatus, queryMorningSummary, querySettings, querySnapshot, snapshotConfig, queryWeeklyAnalysis } from "../src/rpp/snapshot-access.js";
import { uploadSnapshot } from "../local-tools/rpp-browser/upload.js";
import { ingestSnapshot, mountSnapshotIngest, validIngestToken } from "../src/rpp/snapshot-ingest.js";

const now = new Date("2026-12-03T06:00:00Z");
const shop = "synthetic-store";
function capture(): SnapshotInput {
  return {
    shop, acquiredAt:"2026-11-29T10:00:00+09:00", period:{...PERIOD},
    files:Object.fromEntries(SNAPSHOT_KINDS.map(k=>[k,{
      csvText:FILES[k],sourceExportedAt:"2026-11-29T09:30:00+09:00"
    }])) as SnapshotInput["files"]
  };
}
describe("RPP cloud snapshot (synthetic only)",()=>{
  let root:string;
  beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),"rpp-snapshot-"));});
  afterEach(async()=>{await rm(root,{recursive:true,force:true});});
  const config=()=>({root,shop});
  it("compares only matching JST weeks and preserves missing metrics and immature windows", async () => {
    const checkedAt = new Date("2026-11-29T06:00:00Z");
    await persistSnapshot(root, capture(), shop, checkedAt);
    const saveWeek = async (start: string, end: string) => {
      const input = capture();
      input.period = { start: "2026-11-" + start, end: "2026-11-" + end };
      for (const kind of ["item_report", "keyword_report"] as const) {
        input.files[kind].csvText = input.files[kind].csvText
          .replace("2026-11-01 - 2026-11-28", input.period.start + " - " + input.period.end)
          .replace("11月01日～2026年11月28日", "11月" + start + "日～2026年11月" + end + "日");
      }
      await persistSnapshot(root, input, shop, checkedAt);
    };
    await saveWeek("22", "28");
    expect(await queryWeeklyAnalysis(config(), checkedAt)).toMatchObject({
      previous: { status: "not_acquired", reports: null },
      comparison: [{ delta: null }, { delta: null }]
    });
    await saveWeek("15", "21");
    const result = await queryWeeklyAnalysis(config(), checkedAt);
    expect(result.missingPeriods).toEqual([]);
    expect(result.current.reports?.[0].totals).toMatchObject({
      avgCpc: 100, acosPercent: null, secondaryWindow: { acosPercent: null }
    });
    expect(result.comparison?.[0].delta).toMatchObject({ observedCpc: 0, hours12: null, hours720: null });
  });
  it("validates five files, both attribution windows and deterministic hashes",()=>{
    const input=capture();
    const a=prepareSnapshot(input,shop,now);
    expect(a.id).toMatch(/^[a-f0-9]{64}$/);
    expect(prepareSnapshot(input,shop,now).id).toBe(a.id);
    expect(a.reports).toHaveLength(2);
    expect(a.reports[0]).toMatchObject({kind:"item_report",attributionWindows:{hours12:{complete:false},hours720:{complete:false}},totals:{windowHours:720,secondaryWindow:{windowHours:12},sales:null}});
  });
  it("distinguishes 12-hour matured vs 720-hour provisional at the actual export time",()=>{
    const input=capture();
    input.acquiredAt="2026-11-29T13:00:00+09:00";
    for(const k of ["item_report","keyword_report"] as const){
      input.files[k].csvText=input.files[k].csvText.replace("09:01:14","12:00:00");
      input.files[k].sourceExportedAt="2026-11-29T12:05:00+09:00";
    }
    expect(prepareSnapshot(input,shop,now).reports[0].attributionWindows).toMatchObject({hours12:{complete:true},hours720:{complete:false}});
  });
  it("rejects wrong store, missing files, wrong period and future capture",()=>{
    expect(()=>prepareSnapshot(capture(),"other",now)).toThrow("shop_mismatch");
    const missing=capture(); delete (missing.files as Partial<SnapshotInput["files"]>).keyword_report;
    expect(()=>prepareSnapshot(missing,shop,now)).toThrow("missing_or_unknown_file");
    const period=capture(); period.period.start="2026-11-02";
    expect(()=>prepareSnapshot(period,shop,now)).toThrow("report_type_or_period_mismatch");
    expect(()=>prepareSnapshot(capture(),shop,new Date("2026-11-28T00:00:00Z"))).toThrow("future_acquisition");
  });
  it("preserves history and CSV timestamps when reports finish 4 and 6 seconds later",()=>{
    const input=capture();
    input.files.item_report.sourceExportedAt="2026-11-29T09:01:10+09:00";
    input.files.keyword_report.sourceExportedAt="2026-11-29T09:01:08+09:00";
    const snapshot=prepareSnapshot(input,shop,now);
    expect(snapshot.payload.files.item_report.sourceExportedAt).toBe("2026-11-29T00:01:10.000Z");
    expect(snapshot.payload.files.keyword_report.sourceExportedAt).toBe("2026-11-29T00:01:08.000Z");
    expect(snapshot.reports.map(r=>r.reportExportedAt)).toEqual([
      "2026-11-29T00:01:14.000Z","2026-11-29T00:01:14.000Z"
    ]);
  });
  it("accepts exactly 10 seconds after the history timestamp but rejects larger gaps",()=>{
    const input=capture();
    input.files.item_report.sourceExportedAt="2026-11-29T09:01:04+09:00";
    expect(prepareSnapshot(input,shop,now).reports[0].reportExportedAt).toBe("2026-11-29T00:01:14.000Z");
    input.files.item_report.sourceExportedAt="2026-11-29T09:01:03.999+09:00";
    expect(()=>prepareSnapshot(input,shop,now)).toThrow("report_export_after_history:item_report");
  });
  it("rejects a report after acquisition even within the history tolerance",()=>{
    const input=capture();
    input.acquiredAt="2026-11-29T09:01:13+09:00";
    for(const kind of SNAPSHOT_KINDS) input.files[kind].sourceExportedAt="2026-11-29T09:01:08+09:00";
    expect(()=>prepareSnapshot(input,shop,now)).toThrow("report_export_after_acquisition:item_report");
  });
  it("rejects exports before the full period ends and timestamps after capture",()=>{
    const a=capture(); a.files.item_report.csvText=a.files.item_report.csvText.replace("2026-11-29 09:01:14","2026-11-28 09:01:14");
    expect(()=>prepareSnapshot(a,shop,now)).toThrow("report_export_before_period_end");
    const b=capture(); b.files.item_report.sourceExportedAt="2026-11-29T11:00:00+09:00";
    expect(()=>prepareSnapshot(b,shop,now)).toThrow("export_after_acquisition");
  });
  it("persists immutably and verifies hash; refuses traversal",async()=>{
    const first=await persistSnapshot(root,capture(),shop,now);
    expect(await persistSnapshot(root,capture(),shop,now)).toEqual(first);
    expect(await readdir(root)).toEqual([first.id+".json"]);
    expect((await readSnapshot(root,first.id,shop,now)).id).toBe(first.id);
    await expect(readSnapshot(root,"../test",shop,now)).rejects.toThrow("invalid_snapshot_id");
    const path=join(root,first.id+".json");
    await writeFile(path,(await readFile(path,"utf8"))+" ");
    await expect(readSnapshot(root,first.id,shop,now)).rejects.toThrow("snapshot_hash_mismatch");
  });
  it("returns explicit missing data then exact periods, separate reports, settings and pagination",async()=>{
    expect(await dataStatus(config(),now)).toMatchObject({status:"not_acquired",latest:null,missingKinds:SNAPSHOT_KINDS});
    await ingestSnapshot(config(),capture(),now);
    expect(await dataStatus(config(),now)).toMatchObject({status:"available",snapshotCount:1,latest:{freshness:"stale",missingKinds:[],files:Array.from({length:5},()=>expect.any(Object))}});
    expect(await querySnapshot(config(),{view:"summary",period:PERIOD},now)).toMatchObject({ok:true,reports:[{kind:"item_report"},{kind:"keyword_report"}]});
    expect(await querySnapshot(config(),{view:"summary",period:{start:"2026-11-28",end:"2026-11-28"}},now)).toMatchObject({ok:false,reason:"period_not_available",totals:null});
    expect(await querySnapshot(config(),{view:"item_report",period:PERIOD,offset:0,limit:1},now)).toMatchObject({ok:true,groups:[{key:"a1",flags:[]}],nextOffset:null});
    expect(await querySettings(config(),"items",0,1,now)).toMatchObject({ok:true,rows:[{productId:"a1",itemCpc:{value:22}}]});
    expect(await querySettings(config(),"keywords",0,1,now)).toMatchObject({ok:true,rows:[{productId:"a1",keywordCpc:{value:40}}]});
    expect(await querySettings(config(),"exclusions",0,1,now)).toMatchObject({ok:true,total:0,rows:[]});
  });
  it("deduplicates repeated source capture and rejects changed data with identical source timestamps",async()=>{
    const a=capture();
    expect(await ingestSnapshot(config(),a,now)).toMatchObject({ok:true,duplicate:false});
    a.acquiredAt="2026-11-29T11:00:00+09:00";
    expect(await ingestSnapshot(config(),a,now)).toMatchObject({ok:true,duplicate:true});
    a.files.item_settings.csvText=a.files.item_settings.csvText.replace(",22,No",",23,No");
    expect(await ingestSnapshot(config(),a,now)).toEqual({ok:false,reason:"source_conflict"});
  });
  it("recovers from lost HTTP acknowledgement by resending the same capture without duplicate storage", async () => {
    const store = "IWISS TOOLs " + String.fromCodePoint(0x697d,0x5929,0x5e02,0x5834,0x5e97);
    const token = "a".repeat(64);
    const app = express();
    mountSnapshotIngest(app, { RPP_SNAPSHOT_INGEST_TOKEN: token }, () => ({ root, shop: store }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing_port");
      const send: typeof fetch = (_url, options) => fetch("http://127.0.0.1:" + address.port + "/rpp/snapshots", options);
      const input = { ...capture(), shop: store };
      await expect(uploadSnapshot(input, token, async (...args) => {
        const response = await send(...args);
        expect(response.status).toBe(201);
        await response.arrayBuffer();
        throw new Error("connection_lost_after_write");
      })).rejects.toThrow("connection_lost_after_write");
      expect(await uploadSnapshot(input, token, send)).toMatchObject({ duplicate: true });
      const status = await dataStatus({ root, shop: store }, now);
      expect(status).toMatchObject({ status: "available", snapshotCount: 1, capacity: { count: 1, state: "ok" } });
      const metrics = await querySnapshot({ root, shop: store }, { period: PERIOD, view: "summary" }, now);
      const report = prepareSnapshot(input, store, now).reports[0];
      expect(metrics).toMatchObject({ reports: [{ totals: report.totals }, expect.any(Object)] });
    } finally {
      server.close();
    }
  });
  it("uses exact periods and exposes missing morning targets at the JST month boundary", async () => {
    const boundary = new Date("2026-12-01T00:00:00+09:00");
    const morning = await queryMorningSummary(config(), boundary);
    expect(morning.targets).toMatchObject([
      { name: "yesterday", period: { start: "2026-11-30", end: "2026-11-30" }, state: "not_acquired" },
      { name: "last7Days", period: { start: "2026-11-24", end: "2026-11-30" }, state: "not_acquired" },
      { name: "monthToDate", period: null, state: "no_elapsed_day" }
    ]);
  });
  it("plans one shared capture when yesterday and month to date are the same range", async () => {
    const morning = await queryMorningSummary(config(), new Date("2026-12-02T08:00:00+09:00"));
    expect(morning.collectionPlan).toEqual({
      targetTimeJst: "08:00", exceedsCountLimit: false,
      requestedPeriods: [{ start: "2026-12-01", end: "2026-12-01" }, { start: "2026-11-25", end: "2026-12-01" }]
    });
  });
  it("retains changed attribution data exported later for the same period", async () => {
    const input = capture();
    await ingestSnapshot(config(), input, now);
    input.acquiredAt = "2026-11-29T13:00:00+09:00";
    input.files.item_report.sourceExportedAt = "2026-11-29T12:05:00+09:00";
    input.files.item_report.csvText = input.files.item_report.csvText.replace("09:01:14", "12:00:00");
    input.files.keyword_report.sourceExportedAt = "2026-11-29T12:06:00+09:00";
    input.files.keyword_report.csvText = input.files.keyword_report.csvText.replace("09:01:14", "12:01:00");
    expect(await ingestSnapshot(config(), input, now)).toMatchObject({ duplicate: false });
    const status = await dataStatus(config(), now);
    expect(status).toMatchObject({ snapshotCount: 2,
      latest: { period: PERIOD, attribution: [{ windows: { hours12: { complete: true } } }, expect.any(Object)] }
    });
  });
  it("requires explicit activation and a strong separate upload token",()=>{
    expect(snapshotConfig({})).toBeNull();
    expect(snapshotConfig({RPP_SNAPSHOT_ENABLED:"1",RPP_SNAPSHOT_SHOP:shop})).toEqual({root:"/data/rpp/snapshots",shop});
    const token="a".repeat(64);
    expect(validIngestToken("Bearer "+token,token)).toBe(true);
    expect(validIngestToken("Bearer "+"b".repeat(64),token)).toBe(false);
    expect(validIngestToken("Bearer short","short")).toBe(false);
  });
  it("rejects unauthenticated or malformed HTTP ingestion without storage access",async()=>{
    const token="a".repeat(64);
    const app=express();
    mountSnapshotIngest(app,{RPP_SNAPSHOT_ENABLED:"1",RPP_SNAPSHOT_SHOP:shop,RPP_SNAPSHOT_INGEST_TOKEN:token});
    const server=app.listen(0,"127.0.0.1");
    try{
      await once(server,"listening");
      const address=server.address(); if(!address||typeof address==="string")throw Error("missing address");
      const url="http://127.0.0.1:"+address.port+"/rpp/snapshots";
      expect((await fetch(url,{method:"POST",body:"{}"})).status).toBe(401);
      expect((await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+token},body:"{}"})).status).toBe(415);
      expect((await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/octet-stream"},body:"{}"})).status).toBe(400);
    } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
  });
});

import { captureManifest } from "../local-tools/rpp-browser/capture-manifest.js";
import type { Success } from "../local-tools/rpp-browser/history.js";
it("creates upload metadata from a verified five-file capture, not inventory or partial results",()=>{
  const result:Success={ok:true,mode:"fresh_exports",inventory:[],log:[],files:SNAPSHOT_KINDS.map(kind=>({
    kind,rowTimestamp:"2026-11-29 09:30:00",entry:kind+".csv",rows:1,
    period:kind.endsWith("_report")?PERIOD:null,savedAs:kind+".csv"
  }))};
  const manifest=captureManifest(result,shop,PERIOD,new Date("2026-11-29T01:00:00Z"));
  expect(manifest).toMatchObject({shop,period:PERIOD,acquiredAt:"2026-11-29T01:00:00.000Z",sourceExportedAt:{item_report:"2026-11-29T00:30:00.000Z"}});
  expect(captureManifest({...result,mode:"inventory"},shop,PERIOD,now)).toBeNull();
  expect(captureManifest({...result,files:result.files.slice(0,4)},shop,PERIOD,now)).toBeNull();
});
