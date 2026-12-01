import { createApis } from 'rakuten-rms-mcp';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

type Product = { manageNumber: string; title: string; hideItem?: boolean; unlimitedInventoryFlag?: boolean; features?: { displayNormalCartButton?: boolean }; salesPeriod?: unknown; variants?: Record<string,{hidden?: boolean}> };
type Row = { id: string; before: string; after: string; state: 'pending'|'done'|'failed'|'conflict'|'excluded'|'restored'; reason?: string; attempted?: boolean };
type Job = { id: string; from: string; to: string; expiresAt: string; phase: 'scanning'|'preview'|'running'|'finished'|'interrupted'|'restoring'; rows: Row[]; scanned: number; previewComplete?: boolean; direction?: 'apply'|'restore'; error?: string };
const active = new Set<string>();
let busy = false;
function directory() {
  const path = process.env.BULK_TITLE_DATA_DIR;
  if (!path) throw new Error('BULK_TITLE_DATA_DIR must point to a persistent mounted volume');
  mkdirSync(path,{recursive:true,mode:0o700}); return path;
}
function file(id:string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid job ID');
  return join(directory(),id+'.json');
}
function save(j:Job) { const path=file(j.id); const tmp=path+'.tmp'; writeFileSync(tmp,JSON.stringify(j),{mode:0o600}); renameSync(tmp,path); }
function load(id:string):Job { return JSON.parse(readFileSync(file(id),'utf8')) as Job; }
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
function launch(j:Job, fn:()=>Promise<void>) {
  if (busy) throw new Error('Another bulk title job is active');
  busy=true; active.add(j.id);
  void fn().catch(e=>{j.error=String(e).slice(0,500);j.phase='interrupted';save(j);}).finally(()=>{busy=false;active.delete(j.id);});
}
export function replacement(title:string,from:string,to:string):string|null {
  if (!from || !title.startsWith(from) || from===to) return null;
  const suffix=title.slice(from.length);
  if (/SALE|セール|クーポン|OFF|ポイント|P[0-9０-９]+倍/i.test(suffix.slice(0,40))) return null;
  const next=to+suffix;
  if (Array.from(next).length>127 || /[\r\n\u0000]/.test(next)) return null;
  return next;
}
function saleable(p:Product) {
  // Unknown scheduled sale fields are excluded conservatively.
  return p.hideItem===false && p.features?.displayNormalCartButton===true &&
    !Object.keys(p).some(k=>/sales?period|sales?start|sales?end/i.test(k) && (p as unknown as Record<string,unknown>)[k]!=null);
}
async function inStock(p:Product, api:ReturnType<typeof createApis>) {
  const ids=Object.entries(p.variants??{}).filter(([,v])=>v.hidden===false).map(([k])=>k);
  if (!ids.length) return false;
  if (p.unlimitedInventoryFlag===true) return true;
  for (const id of ids) {
    const v=await api.inventory.getVariant(p.manageNumber,id) as {quantity?:number};
    if (typeof v.quantity!=='number') throw new Error('Inventory unavailable: '+p.manageNumber);
    if (v.quantity>0) return true;
  }
  return false;
}
export function status(id:string) {
  const j=load(id); const counts:Record<string,number>={};
  for(const r of j.rows) counts[r.state]=(counts[r.state]??0)+1;
  return {id:j.id,phase:active.has(id)?j.phase:(['running','scanning','restoring'].includes(j.phase)?'interrupted':j.phase),scanned:j.scanned,counts,expiresAt:j.expiresAt,error:j.error,sample:j.rows.slice(0,10)};
}
export function history() { return readdirSync(directory()).filter(x=>/^[a-f0-9-]{36}\.json$/.test(x)).map(x=>status(x.slice(0,-5))); }
export function preview(from:string,to:string,expiresAt:string) {
  if (busy) throw new Error('Another job is active');
  if (!from || from===to || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt)<=Date.now()) throw new Error('Invalid replacement or expiration');
  const j:Job={id:randomUUID(),from,to,expiresAt,phase:'scanning',rows:[],scanned:0};save(j);
  launch(j,async()=>{
    const api=createApis();const seen=new Set<string>();let expected:number|undefined;
    for(let offset=0;;offset+=10){
      const page=await api.item.search({offset}) as {numFound?:number;results?:Array<{item?:Product}>};
      if (!Number.isInteger(page.numFound)||!Array.isArray(page.results)) throw new Error('Invalid search response');
      if(expected===undefined) expected=page.numFound;
      if(expected!==page.numFound || expected! > 2000) throw new Error('Catalog count changed or exceeds limit');
      for(const entry of page.results){
        const p=entry.item;
        if(!p?.manageNumber || typeof p.title!=='string'||seen.has(p.manageNumber)) throw new Error('Incomplete or duplicate catalog');
        seen.add(p.manageNumber);j.scanned++;
        if(!p.title.startsWith(from)) continue;
        const detail=await api.item.get(p.manageNumber) as Product;
        if(detail.manageNumber!==p.manageNumber||typeof detail.title!=='string') throw new Error('Invalid item detail');
        const after=replacement(detail.title,from,to);
        let eligible=false; let reason='protected title or not saleable';
        if(after && saleable(detail)){eligible=await inStock(detail,api);reason='no available stock';}
        j.rows.push({id:p.manageNumber,before:detail.title,after:after??detail.title,state:eligible?'pending':'excluded',reason:eligible?undefined:reason});
        save(j);await sleep(250);
      }
      save(j);if(seen.size===expected) break;
      if(page.results.length!==10 || seen.size > expected!) throw new Error('Incomplete catalog');
      await sleep(1000);
    }
    j.previewComplete=true;j.phase='preview';save(j);
  });return status(j.id);
}
export function execute(id:string,restore=false) {
  if(busy) throw new Error('Another job is active');
  const j=load(id);
  if(!['preview','finished','running','interrupted','restoring'].includes(j.phase)) throw new Error('Preview not complete');
  if(!j.previewComplete) throw new Error('Incomplete preview; create new preview');
  if(!restore && j.direction==='restore') throw new Error('Rollback has started; create a new preview to apply again');
  if(restore && !j.direction) throw new Error('No application has been started');
  if(!restore && Date.parse(j.expiresAt)<=Date.now()) throw new Error('Promotion expired');
  j.direction=restore?'restore':'apply';j.phase=restore?'restoring':'running';j.error=undefined;save(j);
  launch(j,async()=>{
    const api=createApis();
    for(const row of j.rows){
      if(restore ? (!row.attempted || !['done','failed'].includes(row.state)) : !['pending','failed'].includes(row.state)) continue;
      if(!restore && Date.parse(j.expiresAt)<=Date.now()) throw new Error('Promotion expired');
      const before=restore?row.after:row.before, after=restore?row.before:row.after;
      try {
        const p=await api.item.get(row.id) as Product;
        if(p.manageNumber!==row.id) throw new Error('Unexpected item');
        if(p.title===after){
          if(!restore && !row.attempted){row.state='conflict';row.reason='Title already changed outside this job';}
          else {row.state=restore?'restored':'done';row.reason=undefined;}
          save(j);continue;
        }
        if(p.title!==before){row.state='conflict';row.reason='Title changed externally';save(j);continue;}
        if(!restore && (!saleable(p)||!await inStock(p,api))){row.state='excluded';row.reason='No longer saleable';save(j);continue;}
        if(!restore && Date.parse(j.expiresAt)<=Date.now()) throw new Error('Promotion expired before write');
        const latest=await api.item.get(row.id) as Product;
        if(latest.manageNumber!==row.id||latest.title!==before||(!restore&&!saleable(latest))){row.state='conflict';row.reason='Changed during preflight';save(j);continue;}
        // Record intent before PATCH; never blindly retry ambiguous writes.
        row.attempted=true;row.state='failed';row.reason='Write pending verification';save(j);
        await api.item.patch(row.id,{title:after});
        const check=await api.item.get(row.id) as Product;
        if(check.manageNumber!==row.id||check.title!==after) throw new Error('Readback mismatch');
        row.state=restore?'restored':'done';row.reason=undefined;
      } catch(e){row.state='failed';row.reason=String(e).slice(0,500);}
      save(j);await sleep(350);
    }
    j.phase='finished';save(j);
  });return status(id);
}
