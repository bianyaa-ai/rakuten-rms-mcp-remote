import {randomUUID,timingSafeEqual,randomBytes,createHash} from 'node:crypto';
import type {Express,Request} from 'express';
import * as z from 'zod/v4';
import {jobSchema,resultSchema,blocked,isWriteJob,type Job,type Result} from './contracts.js';
let pending:{id:string;job:Job;expiresAt:number;claimed:boolean;resolve:(r:Result)=>void}|undefined;
let uncertainWrite=false;
let lastPoll:number|undefined;
let pairing:{hash:Buffer;expiresAt:number}|undefined;
let sessionToken:string|undefined;
export function issuePairingCode(){
 if(process.env.RMAIL_PILOT_ONLY!=='1'||process.env.RMAIL_ENABLED!=='1'||pending) return {ok:false,message:'読み取り専用環境でのみ発行可能（実行中は不可）'};
 const code=randomBytes(16).toString('hex');
 pairing={hash:createHash('sha256').update(code).digest(),expiresAt:Date.now()+10*60_000};
 return {ok:true,code,expiresAt:new Date(pairing.expiresAt).toISOString()};
}

export function rmailStatus(){
 const enabled=process.env.RMAIL_ENABLED==='1'&&(token()?.length??0)>=32;
 return {enabled,workerConnected:enabled&&lastPoll!==undefined&&Date.now()-lastPoll<15000,lastPollAt:enabled&&lastPoll!==undefined?new Date(lastPoll).toISOString():null,busy:!!pending,htmlDraftEnabled:enabled&&lastPoll!==undefined&&Date.now()-lastPoll<15000&&!pending&&process.env.RMAIL_ALLOW_HTML_DRAFT==='1'&&!uncertainWrite,draftEnabled:enabled&&lastPoll!==undefined&&Date.now()-lastPoll<15000&&!pending&&process.env.RMAIL_PILOT_ONLY!=='1'&&process.env.RMAIL_ALLOW_DRAFT==='1'&&!uncertainWrite};
}
const token=()=>process.env.RMAIL_BRIDGE_TOKEN;
export async function requestRmail(job:Job):Promise<Result>{
 if(process.env.RMAIL_ENABLED!=='1'||(token()?.length??0)<32||pending) return blocked('R-Mail未設定または実行中');
 if(!jobSchema.safeParse(job).success) return blocked('入力不正');
 if(job.action==='html_draft'&&(lastPoll===undefined||Date.now()-lastPoll>=15000||uncertainWrite||process.env.RMAIL_ALLOW_HTML_DRAFT!=='1'))return blocked('HTML下書き保存無効またはWindowsワーカー未接続');
 if(job.action==='draft'&&(lastPoll===undefined||Date.now()-lastPoll>=15000||uncertainWrite||process.env.RMAIL_PILOT_ONLY==='1'||process.env.RMAIL_ALLOW_DRAFT!=='1')) return blocked('下書き保存無効');
 return new Promise(resolve=>{
   const id=randomUUID();
   const timer=setTimeout(()=>{if(pending?.id===id){const uncertain=pending.claimed&&isWriteJob(job);pending=undefined;if(uncertain)uncertainWrite=true;resolve(uncertain?{ok:false,status:'verification_required',message:'保存結果不明。再実行せず送信一覧を確認'}:blocked('Windowsワーカー応答なし'));}},90000);
   pending={id,job,expiresAt:Date.now()+90000,claimed:false,resolve:r=>{clearTimeout(timer);resolve(r);}};
 });
}
function authorized(req:Request){
 const t=token();if(process.env.RMAIL_ENABLED!=='1'||!t||t.length<32)return false;
 const a=Buffer.from('Bearer '+(sessionToken??t)),b=Buffer.from(req.get('authorization')||'');
 return a.length===b.length&&timingSafeEqual(a,b);
}
export function mountRmailBridge(app:Express){
 app.post('/rmail/worker/pair',(req,res)=>{
  res.set('Cache-Control','no-store');
  if(process.env.RMAIL_PILOT_ONLY!=='1'||process.env.RMAIL_ENABLED!=='1'||!pairing||Date.now()>=pairing.expiresAt||pending){res.sendStatus(403);return;}
  const code=req.body?.code;
  if(typeof code!=='string'||! /^[a-f0-9]{32}$/.test(code)||!timingSafeEqual(createHash('sha256').update(code).digest(),pairing.hash)){res.sendStatus(401);return;}
  pairing=undefined;
  sessionToken=randomBytes(32).toString('hex');lastPoll=undefined;
  res.json({token:sessionToken});
 });
 app.post('/rmail/worker/poll',(req,res)=>{
  if(!authorized(req)){res.sendStatus(401);return;}
  lastPoll=Date.now();
  if(!pending||pending.claimed){res.sendStatus(204);return;}
  pending.claimed=true;res.json({id:pending.id,job:pending.job,expiresAt:pending.expiresAt});
 });
 app.post('/rmail/worker/result',(req,res)=>{
  if(!authorized(req)){res.sendStatus(401);return;}
  const parsed=z.strictObject({id:z.string().uuid(),result:resultSchema}).safeParse(req.body);
  if(!parsed.success||!pending?.claimed||pending.id!==parsed.data.id){res.sendStatus(409);return;}
  const p=pending;pending=undefined;if(isWriteJob(p.job)&&parsed.data.result.status==='verification_required')uncertainWrite=true;p.resolve(parsed.data.result);res.sendStatus(204);
 });
}
