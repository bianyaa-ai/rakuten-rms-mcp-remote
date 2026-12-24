import { chromium } from 'playwright-core';
import { createInterface } from 'node:readline/promises';
import { campaignBudgetSession } from './campaign-budget.js';
import { pollBudgetBridge } from './worker-poll.js';
import { operateBudget } from './budget.js';
const base=process.env.RPP_BRIDGE_URL;
const token=process.env.RPP_BUDGET_BRIDGE_TOKEN;
const shop=process.env.RPP_BUDGET_SHOP;
const id=process.env.RPP_BUDGET_CAMPAIGN_ID;
const ceiling=Number(process.env.RPP_BUDGET_MAX_YEN);
if(!base || !token || token.length<32 || !shop || !id || !Number.isSafeInteger(ceiling) || ceiling<=0 || !base.startsWith('https://')) throw new Error('Required configuration missing');
const unattended = process.argv.includes('--wait-for-rms');
const browser=await chromium.launch({channel:'chrome',headless:false});
let stopping = false;
const stop = () => { stopping = true; };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
 const context=await browser.newContext();
 const page=await context.newPage();
 await page.goto('https://glogin.rms.rakuten.co.jp/');
 const campaignPages = () => context.pages().filter(p=>p.url()==='https://ad.rms.rakuten.co.jp/rpp/campaigns');
 if (!unattended) {
   const rl=createInterface({input:process.stdin,output:process.stdout});
   try { await rl.question('RMSにログインしRPPキャンペーン画面を開いてEnter: '); }
   finally { rl.close(); }
   const pages = campaignPages();
   if (pages.length !== 1) throw new Error('RPP page not unique');
   const initial = await operateBudget(campaignBudgetSession(pages[0],shop,id),shop);
   if (!initial.ok) throw new Error('Initial budget verification failed');
   console.log(JSON.stringify(initial));
 }
 let lastSession: string | undefined;
 const post=(path:string,body:unknown)=>fetch(base+'/rpp/budget-worker/'+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
 while(!stopping && browser.isConnected()){
   const pages = campaignPages();
   const session = pages.length === 1 ? 'campaign_page_open' :
     context.pages().some(tab => {
       const host = new URL(tab.url()).hostname;
       return host === 'glogin.rms.rakuten.co.jp' || host.endsWith('.id.rakuten.co.jp');
     }) ? 'rms_login_required' : 'campaign_page_required';
   if (lastSession !== session) {
     console.log(new Date().toISOString(), session);
     lastSession = session;
   }
   const poll=await pollBudgetBridge(() => post('poll',{session}), status => console.log(new Date().toISOString(), 'budget_poll_unavailable', status));
   if(poll.status===204){await new Promise(r=>setTimeout(r,1500));continue;}
   if(!poll.ok) throw new Error('Worker connection failed '+poll.status);
   const job=await poll.json() as {id:string;expiresAt:number;change?:{expectedBudget:number;targetBudget:number;ceiling:number}};
   const current = campaignPages();
   const result=stopping || Date.now()+20000>job.expiresAt ? {ok:false,message:'停止要求または命令期限不足'} :
     current.length!==1 ? {ok:false,message:'RMSにログインし、対象キャンペーン画面を1枚開いてください'} :
     job.change && (unattended || process.env.RPP_BUDGET_ALLOW_WRITE!=='1' || job.change.targetBudget>ceiling)
       ? {ok:false,message:'Windows側で書き込み無効または上限超過'} :
       await operateBudget(campaignBudgetSession(current[0],shop,id),shop,
         job.change ? {...job.change,ceiling:Math.min(ceiling,job.change.ceiling)}:undefined);
   const sent=await post('result',{id:job.id,result});
   if(!sent.ok) throw new Error('Result not acknowledged; stop');
 }
} finally {
 process.off('SIGINT', stop);
 process.off('SIGTERM', stop);
 await browser.close();
}
