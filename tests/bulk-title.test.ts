import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const {api}=vi.hoisted(()=>({api:{item:{get:vi.fn(),patch:vi.fn(),search:vi.fn()},inventory:{getVariant:vi.fn()}}}));
vi.mock('rakuten-rms-mcp',()=>({createApis:()=>api}));
import { publishJournal } from '../src/bulk-title/journal.js';
import {replacement,dueAction,preview,status,reserve,cancel,execute,tick} from '../src/bulk-title/jobs.js';
let dir:string,title:string;
const product=()=>({manageNumber:'one',title,hideItem:false,unlimitedInventoryFlag:true,features:{displayNormalCartButton:true},variants:{sku:{hidden:false}}});
const evidence={promotionEvidence:'operator-confirmed test promotion',manageNumbers:['one']};
const future=()=>new Date(Date.now()+60000).toISOString();
async function wait(id:string,phase:string){await vi.waitFor(()=>expect(status(id).phase).toBe(phase),{timeout:15000});}
beforeEach(()=>{
  vi.clearAllMocks();dir=mkdtempSync(join(tmpdir(),'title-test-'));vi.stubEnv('BULK_TITLE_DATA_DIR',dir);vi.stubEnv('BULK_TITLE_ENABLED','true');
  title='[公式] IWISS 工具';api.item.get.mockImplementation(async()=>product());api.item.patch.mockImplementation(async(_id,data)=>{title=data.title;return {};});
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});});
describe('exact replacement',()=>{
  it('only replaces the leading prefix and preserves suffix',()=>{expect(replacement('[公式] IWISS [公式]','[公式]','【本日P5倍】')).toBe('【本日P5倍】 IWISS [公式]');expect(replacement('IWISS [公式]','[公式]','【本日P5倍】')).toBeNull();});
  it('protects existing promotion unless explicitly selected',()=>{expect(replacement('[公式] SALE 工具','[公式]','P3倍')).toBeNull();expect(replacement('[公式] SALE 工具','[公式]','P3倍',true)).toBe('P3倍 SALE 工具');});
  it('rejects oversized and control-character titles',()=>{expect(replacement('[公式]'+'あ'.repeat(127),'[公式]','【本日P5倍】')).toBeNull();expect(replacement('[公式]\n','[公式]','P')).toBeNull();});
});
describe('scheduler decisions',()=>{
  const expiresAt='2026-12-16T00:00:00+09:00',runAt='2026-12-15T12:00:00+09:00';
  const due=Date.parse(runAt),end=Date.parse(expiresAt);
  it('does not start early and expires missed apply windows',()=>{const job={phase:'queued' as const,expiresAt,runAt,autoRestore:true};expect(dueAction(job,due-1)).toBeNull();expect(dueAction(job,due)).toBe('apply');expect(dueAction(job,due+10*60_000+1)).toBe('expire');expect(dueAction(job,end)).toBe('expire');});
  it('restores an applied/interrupted job after the cutoff and resumes a crashed restoration',()=>{expect(dueAction({phase:'interrupted',direction:'apply',autoRestore:true,expiresAt},end)).toBe('restore');expect(dueAction({phase:'restoring',direction:'restore',autoRestore:true,expiresAt},end)).toBe('restore');expect(dueAction({phase:'interrupted',direction:'restore',autoRestore:true,expiresAt},end)).toBeNull();});
});
describe('durable jobs using mock RMS only', { timeout: 30000 }, ()=>{
  it('keeps the last published journal when the replacement file is missing', async () => {
    const job = preview('[公式]', 'P3倍', future(), evidence);
    await wait(job.id, 'preview');
    const path = join(dir, job.id + '.json');
    const previous = readFileSync(path, 'utf8');
    expect(() => publishJournal(join(dir, 'missing.tmp'), path, dir)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(previous);
    expect(api.item.patch).not.toHaveBeenCalled();
  });
  it('preview, reserve, cancel without writes',async()=>{const j=preview('[公式]','P3倍',future(),evidence);await wait(j.id,'preview');const reserved=reserve(j.id,new Date(Date.now()+15000).toISOString(),true);expect(reserved.phase).toBe('queued');tick();expect(api.item.patch).not.toHaveBeenCalled();expect(cancel(j.id).phase).toBe('cancelled');});
  it('runs persisted due reservation and restores at expiry without a client request',async()=>{
    const j=preview('[公式]','P3倍',future(),evidence);await wait(j.id,'preview');
    const runAt=new Date(Date.now()+10000).toISOString();reserve(j.id,runAt,true);
    const clock=vi.spyOn(Date,'now').mockReturnValue(Date.parse(runAt));
    tick();await wait(j.id,'finished');expect(status(j.id).counts.done).toBe(1);
    clock.mockReturnValue(Date.parse(status(j.id).expiresAt));
    tick();await wait(j.id,'finished');expect(status(j.id).counts.restored).toBe(1);
    tick();expect(api.item.patch).toHaveBeenCalledTimes(2);expect(title).toBe('[公式] IWISS 工具');
  });
  it('title-only patch and readback followed by exact restore',async()=>{const j=preview('[公式]','P3倍',future(),evidence);await wait(j.id,'preview');execute(j.id,false,true);await wait(j.id,'finished');expect(status(j.id).counts.done).toBe(1);expect(api.item.patch).toHaveBeenCalledWith('one',{title:'P3倍 IWISS 工具'});execute(j.id,true);await wait(j.id,'finished');expect(status(j.id).counts.restored).toBe(1);expect(title).toBe('[公式] IWISS 工具');});
  it('refuses externally changed titles',async()=>{const j=preview('[公式]','P3倍',future(),evidence);await wait(j.id,'preview');title='new title';execute(j.id);await wait(j.id,'finished');expect(status(j.id).counts.conflict).toBe(1);expect(api.item.patch).not.toHaveBeenCalled();});
  it('stops on ambiguous write and does not claim ownership on retry',async()=>{const j=preview('[公式]','P3倍',future(),evidence);await wait(j.id,'preview');api.item.patch.mockImplementationOnce(async(_id,data)=>{title=data.title;throw new Error('timeout');});execute(j.id);await wait(j.id,'interrupted');execute(j.id);await wait(j.id,'finished');expect(status(j.id).counts.conflict).toBe(1);expect(api.item.patch).toHaveBeenCalledTimes(1);execute(j.id,true);await wait(j.id,'finished');expect(api.item.patch).toHaveBeenCalledTimes(1);});
  it('requires explicit enable for write',async()=>{const j=preview('[公式]','P3倍',future(),evidence);await wait(j.id,'preview');vi.stubEnv('BULK_TITLE_ENABLED','false');expect(()=>execute(j.id)).toThrow('writes disabled');expect(api.item.patch).not.toHaveBeenCalled();});
});
