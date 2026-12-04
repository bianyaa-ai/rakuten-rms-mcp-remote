import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { once } from "node:events";
import { FILES, PERIOD } from "./helpers/rpp-fixtures.js";
import { prepareSnapshot, persistSnapshot, readSnapshot, SNAPSHOT_KINDS, type SnapshotInput } from "../src/rpp/snapshot.js";
import { dataStatus, querySettings, querySnapshot, snapshotConfig } from "../src/rpp/snapshot-access.js";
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
