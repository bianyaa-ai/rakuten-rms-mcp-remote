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
const browser=await chromium.launch({channel:'chrome',headless:false});
try {
 const context=await browser.newContext();
 const page=await context.newPage();
 await page.goto('https://glogin.rms.rakuten.co.jp/');
 const rl=createInterface({input:process.stdin,output:process.stdout});
 await rl.question('RMSにログインしRPPキャンペーン画面を開いてEnter: ');
 rl.close();
 const pages=context.pages().filter(p=>p.url()==='https://ad.rms.rakuten.co.jp/rpp/campaigns');
 if(pages.length!==1) throw new Error('RPP page not unique');
 const current=pages[0];
 const session=()=>campaignBudgetSession(current,shop,id);
 const initial=await operateBudget(session(),shop);
 if(!initial.ok) throw new Error('Initial budget verification failed');
 console.log(JSON.stringify(initial));
 const post=(path:string,body:unknown)=>fetch(base+'/rpp/budget-worker/'+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
 while(true){
   const poll=await pollBudgetBridge(() => post('poll',{}), status => console.error('Budget poll unavailable:', status));
   if(poll.status===204){await new Promise(r=>setTimeout(r,1500));continue;}
   if(!poll.ok) throw new Error('Worker connection failed '+poll.status);
   const job=await poll.json() as {id:string;expiresAt:number;change?:{expectedBudget:number;targetBudget:number;ceiling:number}};
   const result=Date.now()+20000>job.expiresAt ? {ok:false,message:'命令期限不足'} : job.change && (process.env.RPP_BUDGET_ALLOW_WRITE!=='1' || job.change.targetBudget>ceiling)
    ? {ok:false,message:'Windows側で書き込み無効または上限超過'} : await operateBudget(session(),shop,job.change ? {...job.change,ceiling:Math.min(ceiling,job.change.ceiling)}:undefined);
   const sent=await post('result',{id:job.id,result});
   if(!sent.ok) throw new Error('Result not acknowledged; stop');
 }
} finally {await browser.close();}
