import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Express, Request } from 'express';
import * as z from 'zod/v4';
const amount = z.number().int().positive().max(100_000_000);
const changeSchema = z.strictObject({expectedBudget:amount,targetBudget:amount,ceiling:amount});
const resultSchema = z.strictObject({ok:z.boolean(),shop:z.string().optional(),budget:amount.optional(),before:amount.optional(),after:amount.optional(),changed:z.boolean().optional(),status:z.string().optional(),message:z.string().optional()});
type Change = z.infer<typeof changeSchema>;
type Result = z.infer<typeof resultSchema>;
type Job = {id:string;change?:Change;claimed:boolean;expiresAt:number;resolve:(r:Result)=>void};
let job: Job | undefined;
const sessionSchema = z.enum(["campaign_page_open", "rms_login_required", "campaign_page_required"]);
let lastPollAt: number | null = null;
let lastSession: z.infer<typeof sessionSchema> | null = null;
export function budgetWorkerStatus(now = Date.now()) {
  return {
    state: lastPollAt === null ? "unknown" : now - lastPollAt <= 20_000 ? "recent_poll" : "stale",
    lastPollAt: lastPollAt === null ? null : new Date(lastPollAt).toISOString(),
    session: lastSession
  };
}
const fail = (message:string):Result => ({ok:false,message});
export async function requestBudgetWorker(change?:Change):Promise<Result> {
  if (!process.env.RPP_BUDGET_BRIDGE_TOKEN || job) return fail('Windows連携未設定または実行中');
  return new Promise(resolve=>{
    const id = randomUUID();
    const timer = setTimeout(()=>{
      if(job?.id === id) { const claimed=job.claimed; job=undefined; resolve(fail(claimed?'反映不明。再試行せず画面確認':'Windows未接続')); }
    },45000);
    job={id,change,claimed:false,expiresAt:Date.now()+45000,resolve:r=>{clearTimeout(timer);resolve(r);}};
  });
}
function authorized(req:Request) {
  const token=process.env.RPP_BUDGET_BRIDGE_TOKEN;
  const got=req.get('authorization')||'';
  if(!token || token.length<32) return false;
  const a=Buffer.from('Bearer '+token),b=Buffer.from(got);
  return a.length===b.length && timingSafeEqual(a,b);
}
export function mountBudgetBridge(app:Express) {
  app.post('/rpp/budget-worker/poll',(req,res)=>{
    if(!authorized(req)) {res.sendStatus(401);return;}
    lastPollAt=Date.now();
    lastSession=sessionSchema.safeParse(req.body?.session).data ?? null;
    if(!job || job.claimed) {res.sendStatus(204);return;}
    job.claimed=true;
    res.json({id:job.id,change:job.change,expiresAt:job.expiresAt});
  });
  app.post('/rpp/budget-worker/result',(req,res)=>{
    if(!authorized(req)) {res.sendStatus(401);return;}
    const parsed=z.strictObject({id:z.string().uuid(),result:resultSchema}).safeParse(req.body);
    if(!parsed.success || !job?.claimed || parsed.data.id!==job.id) {res.sendStatus(409);return;}
    const current=job;job=undefined;current.resolve(parsed.data.result);res.sendStatus(204);
  });
}
