import {afterEach,describe,it,expect} from 'vitest';
import {buildApp} from '../src/app.js';
import {jobSchema} from '../src/rmail/contracts.js';
import {requestRmail,rmailStatus,issuePairingCode} from '../src/rmail/bridge.js';
describe('R-Mail isolated bridge',()=>{
 afterEach(()=>{delete process.env.RMAIL_ENABLED;delete process.env.RMAIL_BRIDGE_TOKEN;delete process.env.RMAIL_ALLOW_DRAFT;});
 it('rejects reserve, send, extra fields, invalid IDs',()=>{
  for(const action of ['reserve','send','delete'])expect(jobSchema.safeParse({action,id:'123'}).success).toBe(false);
  expect(jobSchema.safeParse({action:'get',id:'../123'}).success).toBe(false);
  expect(jobSchema.safeParse({action:'slots',channel:'pc',reserve:true}).success).toBe(false);
 });
 it('supports draft readback without permitting mutation',()=>{
  expect(jobSchema.safeParse({action:'get',id:'26884168',kind:'draft'}).success).toBe(true);
  expect(jobSchema.safeParse({action:'get',id:'26884168',kind:'reserved'}).success).toBe(false);
 });
 it('rejects duplicate or intro block edits',()=>{
  const base={action:'draft',id:'123',expectedSubject:'old',subject:'【配信禁止・検証用】new',expectedIntro:'old',intro:'【配信禁止】new'};
  const e={index:1,expected:'old',replacement:'new'};
  expect(jobSchema.safeParse({...base,edits:[e]}).success).toBe(true);
  expect(jobSchema.safeParse({...base,edits:[e,e]}).success).toBe(false);
  expect(jobSchema.safeParse({...base,edits:[{...e,index:0}]}).success).toBe(false);
  expect(jobSchema.safeParse({...base,subject:'本番'}).success).toBe(false);
 });
 it('fails closed by default',async()=>expect(await requestRmail({action:'list',kind:'sent'})).toMatchObject({ok:false,status:'blocked'}));
 it('does not admit draft without opt-in',async()=>{
  process.env.RMAIL_ENABLED='1';process.env.RMAIL_BRIDGE_TOKEN='a'.repeat(40);
  expect(await requestRmail({action:'draft',id:'123',expectedSubject:'old',subject:'【配信禁止・検証用】new',expectedIntro:'old',intro:'【配信禁止】new'})).toMatchObject({ok:false});
 });
 it('blocks a test save without a recent worker heartbeat even when writes are enabled',async()=>{
  process.env.RMAIL_ENABLED='1';process.env.RMAIL_BRIDGE_TOKEN='a'.repeat(40);process.env.RMAIL_ALLOW_DRAFT='1';
  expect(rmailStatus().draftEnabled).toBe(false);
  expect(await requestRmail({action:'draft',id:'123',expectedSubject:'old',subject:'【配信禁止・検証用】new',expectedIntro:'old',intro:'【配信禁止】new'})).toMatchObject({ok:false,status:'blocked'});
 });
 it('authenticates worker, claims once, checks matching ID',async()=>{
  process.env.RMAIL_ENABLED='1';process.env.RMAIL_BRIDGE_TOKEN='a'.repeat(40);
  const app=buildApp();
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
  try{
   const addr=server.address();if(!addr||typeof addr==='string')throw Error();
   const post=(path:string,body:unknown,t='a'.repeat(40))=>fetch('http://127.0.0.1:'+addr.port+'/rmail/worker/'+path,{method:'POST',headers:{authorization:'Bearer '+t,'content-type':'application/json'},body:JSON.stringify(body)});
   const pending=requestRmail({action:'slots',channel:'pc'});
   expect(await requestRmail({action:'report'})).toMatchObject({ok:false});
   expect((await post('poll',{},'wrong')).status).toBe(401);
   expect(rmailStatus().workerConnected).toBe(false);
   const claim=await post('poll',{});expect(claim.status).toBe(200);expect(rmailStatus().workerConnected).toBe(true);
   const j=await claim.json() as {id:string;job:unknown};
   expect(j.job).toEqual({action:'slots',channel:'pc'});
   expect((await post('poll',{})).status).toBe(204);
   expect((await post('result',{id:'00000000-0000-4000-8000-000000000000',result:{ok:true,status:'ok'}})).status).toBe(409);
   expect((await post('result',{id:j.id,result:{ok:true,status:'ok',data:{table:[]}}})).status).toBe(204);
   expect(await pending).toMatchObject({ok:true,status:'ok'});
  }finally{server.close();}
 });
 it('pairs once and rotates worker authentication',async()=>{
  process.env.RMAIL_ENABLED='1';process.env.RMAIL_PILOT_ONLY='1';process.env.RMAIL_BRIDGE_TOKEN='a'.repeat(40);
  const server=buildApp().listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
  try{
   const addr=server.address();if(!addr||typeof addr==='string')throw Error();
   const post=(path:string,body:unknown,t='')=>fetch('http://127.0.0.1:'+addr.port+'/rmail/worker/'+path,{method:'POST',headers:{authorization:'Bearer '+t,'content-type':'application/json'},body:JSON.stringify(body)});
   const issued=issuePairingCode();expect(issued.ok).toBe(true);
   expect((await post('pair',{code:'wrong'})).status).toBe(401);
   const paired=await post('pair',{code:issued.code});expect(paired.status).toBe(200);
   const data=await paired.json() as {token:string};
   expect((await post('pair',{code:issued.code})).status).toBe(403);
   expect((await post('poll',{},'a'.repeat(40))).status).toBe(401);
   expect((await post('poll',{},data.token)).status).toBe(204);
  }finally{delete process.env.RMAIL_PILOT_ONLY;server.close();}
 });

});
