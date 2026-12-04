import {randomUUID,timingSafeEqual} from 'node:crypto';
import type {Express,Request} from 'express';
import * as z from 'zod/v4';
import {jobSchema,resultSchema,blocked,type Job,type Result} from './contracts.js';
let pending:{id:string;job:Job;expiresAt:number;claimed:boolean;resolve:(r:Result)=>void}|undefined;
let uncertainWrite=false;
let lastPoll:number|undefined;
export function rmailStatus(){
 const enabled=process.env.RMAIL_ENABLED==='1'&&(token()?.length??0)>=32;
 return {enabled,workerConnected:enabled&&lastPoll!==undefined&&Date.now()-lastPoll<15000,lastPollAt:enabled&&lastPoll!==undefined?new Date(lastPoll).toISOString():null,busy:!!pending,draftEnabled:enabled&&process.env.RMAIL_PILOT_ONLY!=='1'&&process.env.RMAIL_ALLOW_DRAFT==='1'&&!uncertainWrite};
}
const token=()=>process.env.RMAIL_BRIDGE_TOKEN;
export async function requestRmail(job:Job):Promise<Result>{
 if(process.env.RMAIL_ENABLED!=='1'||(token()?.length??0)<32||pending) return blocked('R-Mail未設定または実行中');
 if(!jobSchema.safeParse(job).success) return blocked('入力不正');
 if(job.action==='draft'&&(uncertainWrite||process.env.RMAIL_PILOT_ONLY==='1'||process.env.RMAIL_ALLOW_DRAFT!=='1')) return blocked('下書き保存無効');
 return new Promise(resolve=>{
   const id=randomUUID();
   const timer=setTimeout(()=>{if(pending?.id===id){const uncertain=pending.claimed&&job.action==='draft';pending=undefined;if(uncertain)uncertainWrite=true;resolve(uncertain?{ok:false,status:'verification_required',message:'保存結果不明。再実行せず送信一覧を確認'}:blocked('Windowsワーカー応答なし'));}},90000);
   pending={id,job,expiresAt:Date.now()+90000,claimed:false,resolve:r=>{clearTimeout(timer);resolve(r);}};
 });
}
function authorized(req:Request){
 const t=token();if(process.env.RMAIL_ENABLED!=='1'||!t||t.length<32)return false;
 const a=Buffer.from('Bearer '+t),b=Buffer.from(req.get('authorization')||'');
 return a.length===b.length&&timingSafeEqual(a,b);
}
export function mountRmailBridge(app:Express){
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
  const p=pending;pending=undefined;if(p.job.action==='draft'&&parsed.data.result.status==='verification_required')uncertainWrite=true;p.resolve(parsed.data.result);res.sendStatus(204);
 });
}
