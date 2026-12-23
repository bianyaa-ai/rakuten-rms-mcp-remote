import { randomUUID,timingSafeEqual } from 'node:crypto';
import { mkdirSync,writeFileSync,renameSync } from 'node:fs';
import type { Express,Request } from 'express';
import * as z from 'zod/v4';
export type Query={kind:'list'}|{kind:'detail';id:string};
const row=z.strictObject({id:z.string().regex(/^\d+$/),name:z.string().max(300),statusClass:z.string().max(100)});
const detail=z.strictObject({id:z.string().regex(/^\d+$/),name:z.string().max(300),multiplier:z.number().int().min(2).max(20),startMonthDayHour:z.string().regex(/^\d{2}-\d{2}T\d{2}$/),endMonthDayHour:z.string().regex(/^\d{2}-\d{2}T\d{2}$/).nullable(),yearVerified:z.literal(false)});
const resultSchema=z.discriminatedUnion('ok',[z.strictObject({ok:z.literal(false),message:z.string().max(200)}),z.strictObject({ok:z.literal(true),shop:z.string().max(100),kind:z.literal('list'),total:z.number().int().min(0).max(300),rows:z.array(row).max(300)}),z.strictObject({ok:z.literal(true),shop:z.string().max(100),kind:z.literal('detail'),detail})]);
type Result=z.infer<typeof resultSchema>;
type Job={id:string;query:Query;claimed:boolean;expiresAt:number;resolve:(r:Result)=>void};
let job:Job|undefined, lastPoll:number|undefined, lastResult:number|undefined;
const fail=(message:string):Result=>({ok:false,message});
const enabled=()=>process.env.POINT_READ_APPROVED==='1' && process.env.POINT_READ_ENABLED==='1' && (process.env.POINT_BRIDGE_TOKEN?.length??0)>=32 && Boolean(process.env.POINT_SHOP);
export function pointHealth(){return {enabled:enabled(),approvalConfigured:process.env.POINT_READ_APPROVED==='1',readFlag:process.env.POINT_READ_ENABLED==='1',bridgeTokenConfigured:(process.env.POINT_BRIDGE_TOKEN?.length??0)>=32,shopConfigured:Boolean(process.env.POINT_SHOP),rmsSessionVerified:false,writeEnabled:false,workerLastPollAt:lastPoll?new Date(lastPoll).toISOString():null,workerOnline:enabled()&&!!lastPoll&&Date.now()-lastPoll<30000,lastResultAt:lastResult?new Date(lastResult).toISOString():null,busy:!!job};}
export async function requestPointRead(query:Query):Promise<Result>{
 if(!enabled()||job) return fail('ポイント参照未有効化または実行中');
 if(!lastPoll||Date.now()-lastPoll>=30000) return fail('ポイント専用Worker未接続。既存RPPとは独立しています。');
 return new Promise(resolve=>{
  const id=randomUUID();
  const timer=setTimeout(()=>{if(job?.id===id){job=undefined;resolve(fail('ポイントWorker未応答。PC・認証・通信を確認してください。'));}},110000);
  job={id,query,claimed:false,expiresAt:Date.now()+110000,resolve:r=>{clearTimeout(timer);resolve(r);}};
 });
}
function authorized(req:Request){
 const token=process.env.POINT_BRIDGE_TOKEN;
 if(!enabled()||!token)return false;
 const a=Buffer.from('Bearer '+token),b=Buffer.from(req.get('authorization')||'');
 return a.length===b.length&&timingSafeEqual(a,b);
}
export function mountPointBridge(app:Express){
 app.post('/store-point/worker/poll',(req,res)=>{
  if(!authorized(req)){res.sendStatus(401);return;}
  lastPoll=Date.now();
  if(!job||job.claimed){res.sendStatus(204);return;}
  job.claimed=true;res.json({id:job.id,query:job.query,expiresAt:job.expiresAt});
 });
 app.post('/store-point/worker/result',(req,res)=>{
  if(!authorized(req)){res.sendStatus(401);return;}
  const p=z.strictObject({id:z.string().uuid(),result:resultSchema}).safeParse(req.body);
  if(!p.success||!job?.claimed||p.data.id!==job.id){res.sendStatus(409);return;}
  const r=p.data.result;
  if(r.ok&&(r.shop!==process.env.POINT_SHOP||r.kind!==job.query.kind||
   (r.kind==='detail'&&(job.query.kind!=='detail'||r.detail.id!==job.query.id))||
   (r.kind==='list'&&(r.rows.length!==r.total||new Set(r.rows.map(x=>x.id)).size!==r.total)))){res.sendStatus(409);return;}
  const current=job;job=undefined;
  lastResult=Date.now();
  // Persist only sanitized read outcomes on existing volume, no credentials or HTML.
  try{
   const dir=process.env.POINT_DATA_DIR||'/data/store-point';
   mkdirSync(dir,{recursive:true,mode:0o700});
   const tmp=dir+'/last-read.tmp';writeFileSync(tmp,JSON.stringify({at:new Date(lastResult).toISOString(),result:r}),{mode:0o600});renameSync(tmp,dir+'/last-read.json');
  }catch{current.resolve(fail('読み取り結果の永続保存に失敗。管理者がストレージ確認してください。'));res.sendStatus(204);return;}
  current.resolve(r);res.sendStatus(204);
 });
}
