import { createHash, timingSafeEqual } from "node:crypto";
import express, { type Request, type Response, type NextFunction, type Express } from "express";
import { catalogue, snapshotCapacity, snapshotConfig, type SnapshotConfig } from "./snapshot-access.js";
import { prepareSnapshot, persistSnapshot, SNAPSHOT_KINDS, type PreparedSnapshot, type SnapshotInput } from "./snapshot.js";

const MAX_BODY = 32 * 1024 * 1024;
const digest = (s:string) => createHash("sha256").update(s).digest();
export function validIngestToken(auth:string|undefined, token:string|undefined):boolean {
  if (!token || !/^[a-f0-9]{64}$/.test(token) || !auth || !/^Bearer [a-f0-9]{64}$/.test(auth)) return false;
  return timingSafeEqual(digest(auth.slice(7)),digest(token));
}
// Only one writer per process. Deployment is limited to one replica.
// Never mount this endpoint on a multi-replica deployment without a shared lock.
let writing=false;
export async function ingestSnapshot(config:SnapshotConfig,input:SnapshotInput,now=new Date(), mayPersist: () => boolean = () => true) {
  if(writing) return {ok:false as const,reason:"busy"};
  writing=true;
  try {
    const prepared=prepareSnapshot(input,config.shop,now);
    const { decision } = await snapshotAdmission(config, prepared, now);
    if (decision) return decision;
    // The OAuth preview or grant can expire while the catalogue is read.
    if (!mayPersist()) return {ok:false as const,reason:"approval_expired"};
    const saved=await persistSnapshot(config.root,input,config.shop,now);
    return {ok:true as const,id:saved.id,duplicate:false};
  } finally {writing=false;}
}
export async function snapshotAdmission(config: SnapshotConfig, prepared: PreparedSnapshot, now: Date) {
  const existing = await catalogue(config, now);
  const capacity = snapshotCapacity(existing);
  const same = existing.find(s => s.id === prepared.id);
  if (same) return { capacity, decision: { ok: true as const, id: same.id, duplicate: true } };
  const previous = existing.find(s => SNAPSHOT_KINDS.every(k =>
    s.payload.files[k].sourceExportedAt === prepared.payload.files[k].sourceExportedAt));
  if (previous) {
    if (SNAPSHOT_KINDS.some(k => previous.payload.files[k].sha256 !== prepared.payload.files[k].sha256))
      return { capacity, decision: { ok: false as const, reason: "source_conflict" } };
    return { capacity, decision: { ok: true as const, id: previous.id, duplicate: true } };
  }
  if (capacity.count >= capacity.maxCount || capacity.bytes + Buffer.byteLength(prepared.serialized) > capacity.maxBytes)
    return { capacity, decision: { ok: false as const, reason: "capacity_limit" } };
  return { capacity, decision: null };
}
// Separate upload-only token, not the RMS license, OAuth passcode or MCP token.
// The octet-stream body prevents the generic MCP JSON parser from consuming it.
export function mountSnapshotIngest(app:Express, env:NodeJS.ProcessEnv=process.env,
  getConfig: () => SnapshotConfig | null = () => snapshotConfig(env)) {
  const authorize=(req:Request,res:Response,next:NextFunction)=>{
    res.setHeader("Cache-Control","no-store");
    if(!getConfig()||!env.RPP_SNAPSHOT_INGEST_TOKEN||
       !/^[a-f0-9]{64}$/.test(env.RPP_SNAPSHOT_INGEST_TOKEN)) {res.status(503).json({ok:false,reason:"disabled"});return;}
    if(!validIngestToken(req.get("authorization"),env.RPP_SNAPSHOT_INGEST_TOKEN)){
      res.status(401).json({ok:false,reason:"unauthorized"});return;
    }
    if(!req.is("application/octet-stream")||req.get("content-encoding")&&!/^identity$/i.test(req.get("content-encoding")!)){
      res.status(415).json({ok:false,reason:"unsupported_body"});return;
    }
    next();
  };
  app.post("/rpp/snapshots",authorize,express.raw({type:"application/octet-stream",limit:MAX_BODY,inflate:false}),
    async(req:Request,res:Response)=>{
      const config=getConfig();
      if(!config){res.status(503).json({ok:false,reason:"disabled"});return;}
      let input:SnapshotInput;
      try {
        if(!Buffer.isBuffer(req.body)) throw new Error();
        input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(req.body));
        // Validation errors are deliberately generic: no raw CSV in HTTP responses/logs.
        prepareSnapshot(input,config.shop);
      } catch {res.status(400).json({ok:false,reason:"invalid_snapshot"});return;}
      try{
        const result=await ingestSnapshot(config,input);
        res.status(result.ok?(result.duplicate?200:201):409).json(result);
      }catch{res.status(503).json({ok:false,reason:"storage_unavailable"});}
    },
    (err:unknown,_req:Request,res:Response,_next:NextFunction)=>{
      const status=(err as {status?:number})?.status;
      res.status(status===413?413:400).json({ok:false,reason:status===413?"body_too_large":"invalid_body"});
    });
}
