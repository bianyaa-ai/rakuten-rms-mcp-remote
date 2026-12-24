import {afterEach, describe,it,expect} from 'vitest';
import express from 'express';
import {budgetWorkerStatus,mountBudgetBridge,requestBudgetWorker} from '../src/rpp/budget-bridge.js';
describe('budget worker bridge',()=>{
 afterEach(()=>{delete process.env.RPP_BUDGET_BRIDGE_TOKEN;});
 it('fails closed without a token',async()=>{expect(await requestBudgetWorker()).toMatchObject({ok:false});});
 it('authenticates, claims only once, accepts matching result',async()=>{
  const token='a'.repeat(40);process.env.RPP_BUDGET_BRIDGE_TOKEN=token;
  const app=express();app.use(express.json());mountBudgetBridge(app);
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(r=>server.once('listening',r));
  try{
   const addr=server.address();if(!addr||typeof addr==='string')throw Error();
   const base='http://127.0.0.1:'+addr.port+'/rpp/budget-worker/';
   const post=(path:string,body:unknown,auth=token)=>fetch(base+path,{method:'POST',headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)});
   const pending=requestBudgetWorker();
   expect((await post('poll',{session:'rms_login_required'},'wrong')).status).toBe(401);
   expect(budgetWorkerStatus()).toMatchObject({state:'unknown',lastPollAt:null,session:null});
   const claim=await post('poll',{session:'campaign_page_open'});expect(claim.status).toBe(200);
   expect(budgetWorkerStatus()).toMatchObject({state:'recent_poll',session:'campaign_page_open'});
   expect(budgetWorkerStatus(Date.now()+21000)).toMatchObject({state:'stale'});
   const job=await claim.json() as {id:string};
   expect((await post('poll',{session:'rms_login_required'})).status).toBe(204);
   expect(budgetWorkerStatus().session).toBe('rms_login_required');
   expect((await post('result',{id:'00000000-0000-4000-8000-000000000000',result:{ok:true,budget:60000}})).status).toBe(409);
   expect((await post('result',{id:job.id,result:{ok:true,budget:60000}})).status).toBe(204);
   expect(await pending).toMatchObject({ok:true,budget:60000});
  } finally {server.close();}
 });
});
