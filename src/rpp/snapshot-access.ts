/**
 * Phase 1 cloud snapshot catalogue. All paths come from trusted server config.
 * Bounded scan of immutable snapshots; no Rakuten requests or setting changes.
 * Fail closed if the catalogue needs maintenance or contains a corrupt file.
 */
import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { MAX_ROWS, analyzeRppCsv } from "./analyze.js";
import { loadCurrentSettings } from "./settings.js";
import { SNAPSHOT_KINDS, readSnapshot, snapshotSummary,
  type PreparedSnapshot, type SnapshotInput } from "./snapshot.js";

import { morningPeriods, MORNING_COLLECTION_TIME } from "./morning-periods.js";
import { candidateDefaults, classifyCandidate } from "./snapshot-candidates.js";

export interface SnapshotConfig { root: string; shop: string }
export const MAX_SNAPSHOTS = 32;
export const MAX_CATALOGUE_BYTES = 64 * 1024 * 1024;
export function snapshotConfig(env: NodeJS.ProcessEnv = process.env): SnapshotConfig | null {
  const shop = env.RPP_SNAPSHOT_SHOP?.trim();
  if (env.RPP_SNAPSHOT_ENABLED !== "1" || !shop) return null;
  return { root: "/data/rpp/snapshots", shop };
}
export async function catalogue(config: SnapshotConfig, now = new Date()) {
  let entries;
  try { entries = await readdir(config.root, { withFileTypes: true }); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const files = entries.filter(e => /^[a-f0-9]{64}\.json$/.test(e.name));
  if (files.length > MAX_SNAPSHOTS) throw new Error("catalogue_limit");
  let bytes = 0;
  for (const file of files) {
    if (!file.isFile()) throw new Error("invalid_snapshot_file");
    const info = await lstat(join(config.root, file.name));
    bytes += info.size;
    if (!info.isFile() || bytes > MAX_CATALOGUE_BYTES) throw new Error("catalogue_limit");
  }
  const snapshots: PreparedSnapshot[] = [];
  for (const file of files) snapshots.push(await readSnapshot(config.root, file.name.slice(0,-5), config.shop, now));
  // Prefer the newest reporting end date, then actual report export time,
  // then acquisition time. Upload time is not reporting freshness.
  const source = (s: PreparedSnapshot) => Math.min(...s.reports.map(r => Date.parse(r.reportExportedAt)));
  return snapshots.sort((a,b) => b.payload.period.end.localeCompare(a.payload.period.end) ||
    source(b)-source(a) || Date.parse(b.payload.acquiredAt)-Date.parse(a.payload.acquiredAt) || a.id.localeCompare(b.id));
}
export function snapshotMeta(s: PreparedSnapshot, now = new Date()) {
  const yesterday = new Date(now.getTime()+9*3600000-86400000).toISOString().slice(0,10);
  const files = SNAPSHOT_KINDS.map(kind => {
    const f = s.payload.files[kind];
    const report = s.reports.find(r => r.kind === kind);
    const source = Date.parse(report?.reportExportedAt ?? f.sourceExportedAt);
    return { kind, sha256: f.sha256, bytes: f.bytes, sourceExportedAt: f.sourceExportedAt,
      reportExportedAt: report?.reportExportedAt ?? null,
      rows: report?.rows ?? s.settings.files[kind === "item_settings" ? "itemSettings" :
        kind === "keyword_settings" ? "keywordSettings" : "exclusionList"].dataRows,
      stale: now.getTime()-source > 24*3600000 };
  });
  const freshness = s.payload.period.end < yesterday || files.some(f=>f.stale) ? "stale" : "recent";
  return { snapshotId:s.id, shop:s.payload.shop, acquiredAt:s.payload.acquiredAt,
    period:s.payload.period, granularity:s.payload.granularity, freshness, expectedThrough:yesterday,
    files, missingKinds:[], missingMetrics:s.reports.map(r=>({kind:r.kind,
      primary:r.totals.partialMetrics, secondary:r.totals.secondaryWindow?.partialMetrics ?? [],
      missingPrimary:["sales","orders"].filter(k=>r.totals[k as "sales"|"orders"]===null),
      missingSecondary:["sales","orders"].filter(k=>r.totals.secondaryWindow?.[k as "sales"|"orders"]==null)})),
    attribution:s.reports.map(r=>({kind:r.kind,complete:r.attributionComplete,completeFromJst:r.attributionCompleteFromJst,windows:r.attributionWindows})),
    settingsIssueCount:s.settings.issues.length,
    settingsIssueCodes:[...new Set(s.settings.issues.map(i=>i.code))] };
}
export function selectSnapshot(list: PreparedSnapshot[], period?: SnapshotInput["period"]) {
  return period ? list.find(s=>s.payload.period.start===period.start && s.payload.period.end===period.end) : list[0];
}
export function snapshotCapacity(all: PreparedSnapshot[]) {
  const bytes = all.reduce((total, snapshot) => total + Buffer.byteLength(snapshot.serialized, "utf8"), 0);
  const utilization = Math.max(all.length / MAX_SNAPSHOTS, bytes / MAX_CATALOGUE_BYTES);
  return { count: all.length, maxCount: MAX_SNAPSHOTS, bytes, maxBytes: MAX_CATALOGUE_BYTES,
    state: utilization >= 1 ? "full" : utilization >= 0.75 ? "near_limit" : "ok" };
}

export async function queryMorningSummary(config: SnapshotConfig, now = new Date()) {
  const all = await catalogue(config, now);
  const periods = morningPeriods(now);
  const targets = Object.entries(periods).map(([name, period]) => {
    if (!period) return { name, period, state: "no_elapsed_day", snapshot: null, itemReport: null };
    const selected = selectSnapshot(all, period);
    if (!selected) return { name, period, state: "not_acquired", snapshot: null, itemReport: null };
    const meta = snapshotMeta(selected, now);
    return { name, period, state: meta.freshness, snapshot: {
      id: meta.snapshotId, acquiredAt: meta.acquiredAt, files: meta.files,
      missingMetrics: meta.missingMetrics
    }, itemReport: selected.reports.find(report => report.kind === "item_report") };
  });
  const missing = targets.flatMap(target => target.period && target.state !== "recent" ? [target.period] : []);
  const uniqueRanges = [...new Map(missing.map(period => [period.start + ":" + period.end, period])).values()];
  const capacity = snapshotCapacity(all);
  return { ok: true, readOnly: true, shop: config.shop, checkedAt: now.toISOString(), targets, capacity,
    collectionPlan: { targetTimeJst: MORNING_COLLECTION_TIME, requestedPeriods: uniqueRanges,
      exceedsCountLimit: capacity.count + uniqueRanges.length > capacity.maxCount } };

}
export async function dataStatus(config: SnapshotConfig, now = new Date()) {
  const all = await catalogue(config,now);
  return { ok:true, readOnly:true, status:all.length?"available":"not_acquired",
    latest:all[0]?snapshotMeta(all[0],now):null, snapshotCount:all.length, capacity:snapshotCapacity(all),
    availablePeriods:all.map(s=>({snapshotId:s.id,...s.payload.period,acquiredAt:s.payload.acquiredAt})),
    missingKinds:all.length?[]:[...SNAPSHOT_KINDS], note:"保存済みデータのみ。RMSからの再取得はしません。" };
}
export async function querySnapshot(config: SnapshotConfig, query: {
  period:SnapshotInput["period"]; view:"summary"|"item_report"|"keyword_report"; offset?:number; limit?:number
}, now = new Date()) {
  const list=await catalogue(config,now);
  const selected=selectSnapshot(list,query.period);
  if(!selected) return {ok:false,reason:"period_not_available",requestedPeriod:query.period,
    availablePeriods:list.map(s=>s.payload.period),totals:null};
  if(query.view==="summary") return {...snapshotSummary(selected,query.period),metadata:snapshotMeta(selected,now)};
  const offset=query.offset??0, limit=query.limit??50;
  if(!Number.isInteger(offset)||offset<0||offset>MAX_ROWS||!Number.isInteger(limit)||limit<1||limit>100) throw new Error("invalid_pagination");
  const result=analyzeRppCsv({csvText:selected.payload.files[query.view].csvText,
    groupBy:query.view==="item_report"?"item":"item_keyword",format:"rpp_native",attributionWindow:"both",limit:MAX_ROWS});
  const complete=selected.reports.find(r=>r.kind===query.view)?.attributionComplete===true;
  return {...result,groups:result.groups.slice(offset,offset+limit).map(g=>({...g,flags:complete?g.flags:[]})),
    offset,limit,nextOffset:offset+limit<result.groups.length?offset+limit:null,
    metadata:snapshotMeta(selected,now),attributionComplete:complete};
}
export async function querySettings(config: SnapshotConfig, view:"items"|"keywords"|"exclusions", offset=0, limit=50, now=new Date()) {
  if(!Number.isInteger(offset)||offset<0||offset>20000||!Number.isInteger(limit)||limit<1||limit>100) throw new Error("invalid_pagination");
  const all=await catalogue(config,now);
  // Settings refer to latest observed settings, not necessarily latest report period.
  const settingTime=(s:PreparedSnapshot)=>Math.min(...(["item_settings","keyword_settings","exclusion_list"] as const)
    .map(k=>Date.parse(s.payload.files[k].sourceExportedAt)));
  const s=[...all].sort((a,b)=>settingTime(b)-settingTime(a)||Date.parse(b.payload.acquiredAt)-Date.parse(a.payload.acquiredAt))[0];
  if(!s) return {ok:false,reason:"not_acquired",rows:null};
  const settings=loadCurrentSettings({itemSettingsCsv:s.payload.files.item_settings.csvText,
    keywordSettingsCsv:s.payload.files.keyword_settings.csvText,exclusionListCsv:s.payload.files.exclusion_list.csvText});
  if(!settings.ok) throw new Error("invalid_settings");
  const rows=view==="items"?[...settings.data.items.values()]:view==="keywords"?[...settings.data.keywords.values()]:
    [...settings.data.exclusionList.keys()].map(productId=>({productId}));
  return {ok:true,readOnly:true,view,metadata:snapshotMeta(s,now),total:rows.length,offset,limit,
    rows:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
}

export async function queryCandidates(config: SnapshotConfig, query: {
  period: SnapshotInput["period"]; view: "item_report" | "keyword_report";
  offset: number; limit: number; rules?: typeof candidateDefaults
}, now = new Date()) {
  const result = await querySnapshot(config, query, now);
  if (!("groups" in result) || !result.groups) return result;
  const rules = query.rules ?? candidateDefaults;
  return {
    ok: result.ok, view: query.view, metadata: result.metadata, nextOffset: result.nextOffset,
    attributionComplete: result.attributionComplete, rules,
    candidates: result.groups.map(group => ({
      productId: group.itemKey ?? null, keyword: group.keyword ?? null, cost: group.cost,
      clicks: group.clicks, orders720h: group.orders, sales720h: group.sales, roas720h: group.roasPercent,
      observedCpc: group.avgCpc, configuredCpc: null,
      availableUnits: null, marginPercent: null, priorityProduct: null, newProduct: null,
      recommendation: classifyCandidate(group, result.attributionComplete === true, rules)
    }))
  };
}
