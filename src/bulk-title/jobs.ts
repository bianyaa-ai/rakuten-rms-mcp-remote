import { createApis } from 'rakuten-rms-mcp';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { join } from 'node:path';

type Product = { manageNumber:string; title:string; hideItem?:boolean; unlimitedInventoryFlag?:boolean; features?:{displayNormalCartButton?:boolean}; variants?:Record<string,{hidden?:boolean}> };
type Row = { id:string; before:string; after:string; state:'pending'|'done'|'failed'|'conflict'|'excluded'|'restored'; reason?:string; attempted?:boolean; owned?:boolean };
type Job = { id:string; from:string; to:string; expiresAt:string; phase:'scanning'|'preview'|'queued'|'running'|'finished'|'interrupted'|'restoring'|'cancelled'|'expired'; rows:Row[]; scanned:number; previewComplete?:boolean; direction?:'apply'|'restore'; error?:string; runAt?:string; autoRestore?:boolean; promotionEvidence:string; cleanup:boolean; preserveSuffixPromo:boolean; createdAt:string; updatedAt:string };
const active = new Set<string>();
let busy = false;
let timer:ReturnType<typeof setInterval>|undefined;
const now=()=>new Date().toISOString();
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
function directory(){
  const path=process.env.BULK_TITLE_DATA_DIR;
  if(!path) throw new Error('BULK_TITLE_DATA_DIR must point to a persistent mounted volume');
  mkdirSync(path,{recursive:true,mode:0o700});return path;
}
function enabled(){return process.env.BULK_TITLE_ENABLED==='true';}
function requireEnabled(){if(!enabled()) throw new Error('BULK_TITLE_ENABLED is not true; writes disabled');}
function file(id:string){
  if(!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid job ID');
  return join(directory(),id+'.json');
}
function save(j:Job){
  j.updatedAt=now();const path=file(j.id),tmp=path+'.tmp';
  const fd=openSync(tmp,'w',0o600);
  try{writeFileSync(fd,JSON.stringify(j));fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(tmp,path);
  const dir=openSync(directory(),'r');try{fsyncSync(dir);}finally{closeSync(dir);}
}
function load(id:string):Job{return JSON.parse(readFileSync(file(id),'utf8')) as Job;}
function ids(){return readdirSync(directory()).filter(x=>/^[a-f0-9-]{36}\.json$/.test(x)).map(x=>x.slice(0,-5));}
function assureIdle(){if(busy)throw new Error('Another bulk title job is active');}
function launch(j:Job,fn:()=>Promise<void>){
  assureIdle();busy=true;active.add(j.id);
  void fn().catch(e=>{
    j.error=String(e).slice(0,500);j.phase='interrupted';
    try{save(j);}catch(err){console.error('Bulk title journal save failed',j.id,String(err));}
  }).finally(()=>{busy=false;active.delete(j.id);});
}
export function replacement(title:string,from:string,to:string,preserveSuffixPromo=false):string|null{
  if(!from||!to||!title.startsWith(from)||from===to)return null;
  const suffix=title.slice(from.length);
  if(!preserveSuffixPromo&&/SALE|セール|クーポン|OFF|ポイント|P[0-9０-９]+倍/i.test(suffix.slice(0,40)))return null;
  const next=to+suffix;
  // Conservative RMS 254-byte equivalent: ASCII and half-width kana 1, BMP 2.
  let width=0;for(const ch of next){const cp=ch.codePointAt(0)!;if(cp<32||cp===127||cp>0xffff||(cp>=0xd800&&cp<=0xdfff))return null;width+=cp<128||(cp>=0xff61&&cp<=0xff9f)?1:2;}
  return width<=254?next:null;
}
function saleable(p:Product){
  return p.hideItem===false&&p.features?.displayNormalCartButton===true&&
    !Object.keys(p).some(k=>/sales?period|sales?start|sales?end/i.test(k)&&(p as unknown as Record<string,unknown>)[k]!=null);
}
async function inStock(p:Product,api:ReturnType<typeof createApis>){
  const skus=Object.entries(p.variants??{}).filter(([,v])=>v.hidden===false).map(([k])=>k);
  if(!skus.length)return false;if(p.unlimitedInventoryFlag===true)return true;
  for(const id of skus){const v=await api.inventory.getVariant(p.manageNumber,id) as {quantity?:number};if(typeof v.quantity!=='number')throw new Error('Inventory unavailable: '+p.manageNumber);if(v.quantity>0)return true;}
  return false;
}
function validTime(s:string){return /(?:Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s));}
export function status(id:string,offset=0,limit=10){
  const j=load(id),counts:Record<string,number>={};for(const r of j.rows)counts[r.state]=(counts[r.state]??0)+1;
  return {id:j.id,phase:active.has(id)?j.phase:(['running','scanning','restoring'].includes(j.phase)?'interrupted':j.phase),direction:j.direction,scanned:j.scanned,counts,rowsTotal:j.rows.length,expiresAt:j.expiresAt,runAt:j.runAt,autoRestore:j.autoRestore,createdAt:j.createdAt,updatedAt:j.updatedAt,error:j.error,rows:j.rows.slice(offset,offset+limit)};
}
export function history(offset=0,limit=30){
  const sorted=ids().map(id=>status(id,0,0)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));return {total:sorted.length,jobs:sorted.slice(offset,offset+limit)};
}
export type PreviewOptions={promotionEvidence:string;cleanup?:boolean;preserveSuffixPromo?:boolean;manageNumbers?:string[]};
export function preview(from:string,to:string,expiresAt:string,options:PreviewOptions){
  assureIdle();
  if(!from||!to||from===to||!validTime(expiresAt)||Date.parse(expiresAt)<=Date.now()||!options.promotionEvidence.trim())throw new Error('Invalid replacement, evidence or expiration');
  if(options.cleanup&&to!=='[公式]')throw new Error('Cleanup requires explicit [公式] replacement');
  const j:Job={id:randomUUID(),from,to,expiresAt,phase:'scanning',rows:[],scanned:0,promotionEvidence:options.promotionEvidence,cleanup:options.cleanup===true,preserveSuffixPromo:options.preserveSuffixPromo===true,createdAt:now(),updatedAt:now()};save(j);
  launch(j,async()=>{
    const api=createApis();const seen=new Set<string>();
    async function candidate(id:string){
      const p=await api.item.get(id) as Product;
      if(p.manageNumber!==id||typeof p.title!=='string')throw new Error('Invalid item detail');
      const after=replacement(p.title,from,to,j.preserveSuffixPromo);
      let eligible=false;let reason='Prefix mismatch, protected suffix or invalid title length';
      if(after){eligible=j.cleanup||(saleable(p)&&await inStock(p,api));reason='Not saleable or no available stock';}
      j.rows.push({id,before:p.title,after:after??p.title,state:eligible?'pending':'excluded',reason:eligible?undefined:reason});save(j);await sleep(250);
    }
    if(options.manageNumbers?.length){
      for(const id of new Set(options.manageNumbers)){j.scanned++;await candidate(id);}
    }else{
      let expected:number|undefined;
      for(let offset=0;;offset+=10){
        const page=await api.item.search({offset}) as {numFound?:number;results?:Array<{item?:Product}>};
        if(!Number.isInteger(page.numFound)||!Array.isArray(page.results))throw new Error('Invalid search response');
        if(expected===undefined)expected=page.numFound;
        if(expected!==page.numFound||expected!>2000)throw new Error('Catalog count changed or exceeds limit');
        for(const entry of page.results){
          const p=entry.item;if(!p?.manageNumber||typeof p.title!=='string'||seen.has(p.manageNumber))throw new Error('Incomplete or duplicate catalog');
          seen.add(p.manageNumber);j.scanned++;if(p.title.startsWith(from))await candidate(p.manageNumber);
        }
        save(j);if(seen.size===expected)break;if(page.results.length!==10||seen.size>expected!)throw new Error('Incomplete catalog');await sleep(1000);
      }
    }
    j.previewComplete=true;j.phase='preview';save(j);
  });return status(j.id);
}
export function reserve(id:string,runAt:string,autoRestore:boolean){
  requireEnabled();assureIdle();const j=load(id);
  if(!j.previewComplete||j.phase!=='preview'||j.direction)throw new Error('Completed unused preview required');
  if(!validTime(runAt)||Date.parse(runAt)<=Date.now()||Date.parse(runAt)>=Date.parse(j.expiresAt))throw new Error('Run time must precede expiration');
  if(j.cleanup&&autoRestore)throw new Error('Cleanup cannot automatically reapply expired promotion');
  if(!j.rows.some(r=>r.state==='pending'))throw new Error('No eligible products');
  j.runAt=runAt;j.autoRestore=autoRestore;j.phase='queued';save(j);return status(id);
}
export function cancel(id:string){assureIdle();const j=load(id);if(j.phase!=='queued'||j.direction)throw new Error('Only unstarted reservations can be cancelled');j.phase='cancelled';save(j);return status(id);}
export function execute(id:string,restore=false,autoRestore=false,scheduled=false){
  requireEnabled();assureIdle();const j=load(id);
  if(!j.previewComplete||!['preview','queued','finished','running','interrupted','restoring'].includes(j.phase))throw new Error('Preview not complete or reservation not active');
  if(j.phase==='queued'&&!scheduled)throw new Error('Queued reservation cannot be run early');
  if(!restore&&j.direction==='restore')throw new Error('Rollback started; create a new preview');
  if(restore&&!j.direction)throw new Error('No application started');
  if(!restore&&Date.parse(j.expiresAt)<=Date.now())throw new Error('Promotion expired');
  if(autoRestore&&j.cleanup)throw new Error('Cleanup cannot be auto-restored');
  if(autoRestore)j.autoRestore=true;
  j.direction=restore?'restore':'apply';j.phase=restore?'restoring':'running';j.error=undefined;save(j);
  launch(j,async()=>{
    const api=createApis();
    for(const row of j.rows){
      if(restore?(!row.owned||!['done','failed'].includes(row.state)):!['pending','failed'].includes(row.state))continue;
      if(!restore&&Date.parse(j.expiresAt)<=Date.now())throw new Error('Promotion expired');
      requireEnabled();const before=restore?row.after:row.before,after=restore?row.before:row.after;
      try{
        const p=await api.item.get(row.id) as Product;if(p.manageNumber!==row.id||typeof p.title!=='string')throw new Error('Unexpected product');
        if(p.title===after){
          if(restore&&row.owned){row.state='restored';row.reason=undefined;}
          else{row.state='conflict';row.reason='Already changed; ownership cannot be proven';}
          save(j);continue;
        }
        if(p.title!==before){row.state='conflict';row.reason='Title changed externally';save(j);continue;}
        if(!restore&&!j.cleanup&&(!saleable(p)||!await inStock(p,api))){row.state='excluded';row.reason='No longer saleable';save(j);continue;}
        const latest=await api.item.get(row.id) as Product;
        if(latest.manageNumber!==row.id||latest.title!==before||(!restore&&!j.cleanup&&!saleable(latest))){row.state='conflict';row.reason='Changed during preflight';save(j);continue;}
        if(!restore&&Date.parse(j.expiresAt)<=Date.now())throw new Error('Promotion expired before write');
        requireEnabled();
        row.attempted=true;row.state='failed';row.reason='Write pending verification';save(j);
        await api.item.patch(row.id,{title:after});
        const check=await api.item.get(row.id) as Product;
        if(check.manageNumber!==row.id||check.title!==after)throw new Error('Readback mismatch');
        row.state=restore?'restored':'done';if(!restore)row.owned=true;row.reason=undefined;save(j);
      }catch(e){row.state='failed';row.reason=String(e).slice(0,500);save(j);throw new Error('Stopped at '+row.id+': '+row.reason);}
      await sleep(350);
    }
    j.phase='finished';save(j);
  });return status(id);
}
// Pure decision used by scheduler and tests. Restore takes precedence over applying an expired label.
// A crashed running/restoring job is resumed once; a recorded interruption requires explicit retry.
export function dueAction(j:Pick<Job,'phase'|'runAt'|'expiresAt'|'autoRestore'|'direction'>,t:number):'apply'|'restore'|'expire'|null{
  if(j.autoRestore&&j.direction==='apply'&&t>=Date.parse(j.expiresAt))return 'restore';
  if(j.phase==='restoring'&&j.direction==='restore'&&j.autoRestore)return 'restore';
  if(j.phase==='queued'&&j.runAt&&t>=Date.parse(j.runAt)){
    if(t>=Date.parse(j.expiresAt)||t-Date.parse(j.runAt)>10*60_000)return 'expire';
    return 'apply';
  }
  if(j.phase==='running'&&j.direction==='apply'&&j.runAt&&t<Date.parse(j.expiresAt))return 'apply';
  return null;
}
export function tick(){
  if(busy||!enabled())return;
  const due=ids().map(id=>{const j=load(id);return {j,action:dueAction(j,Date.now())};}).filter(x=>x.action);
  due.sort((a,b)=>Number(b.action==='restore')-Number(a.action==='restore')||a.j.createdAt.localeCompare(b.j.createdAt));
  for(const {j,action} of due){
    if(action==='expire'){j.phase='expired';j.error='Missed apply window; no writes';save(j);continue;}
    execute(j.id,action==='restore',false,true);break;
  }
}
export function startBulkTitleScheduler(){
  if(timer||!enabled())return;
  directory();
  const cycle=()=>{try{tick();}catch(e){console.error('Bulk title scheduler:',String(e));}};
  timer=setInterval(cycle,15_000);timer.unref();cycle();
}
