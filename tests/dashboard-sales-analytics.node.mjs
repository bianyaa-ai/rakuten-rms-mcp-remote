import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { closedDates, readClosedAnalyticsSnapshot, validateClosedSnapshot, CLOSED_DEFINITION } from '../dist/dashboard-sales-analytics.js';
import { createDashboardSalesHandler, publishDashboardSalesAggregate } from '../dist/dashboard-sales.js';
const now = Date.parse('2026-12-03T10:00:00+09:00');
async function fixture(fn, change = () => {}) {
  const dir = await mkdtemp(join(tmpdir(), 'closed-sales-'));
  const path = join(dir, 'rakuten.sqlite');
  try {
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA user_version=1; CREATE TABLE shop_day(day TEXT PRIMARY KEY,orders INTEGER,total INTEGER,searched INTEGER,excluded INTEGER,source_at TEXT); CREATE TABLE sync_log(day TEXT,kind TEXT,status TEXT,at TEXT); CREATE TABLE other(secret TEXT); INSERT INTO other VALUES('fixture-only'); INSERT INTO shop_day VALUES('2026-12-01',2,1200,3,1,'2026-12-02T01:00:00.000Z'),('2026-12-02',0,0,1,1,'2026-12-03T00:00:00.000Z'); INSERT INTO sync_log VALUES('2026-12-01','sales','complete','2026-12-02T01:00:01.000Z'),('2026-12-02','sales','complete','2026-12-03T00:00:01.000Z');");
      change(db);
    } finally { db.close(); }
    await fn(path, dir);
  } finally { await rm(dir, {recursive:true,force:true}); }
}
test('JST closed days and month boundary',()=>{assert.deepEqual(closedDates(now),['2026-12-01','2026-12-02']);assert.deepEqual(closedDates(Date.parse('2027-01-01T00:00:00+09:00')),['2026-12-31']);});
test('actual sqlite read-only; zero explicit, last collection timestamp unchanged',()=>fixture(async p=>{const before=await readFile(p);const x=await readClosedAnalyticsSnapshot(p,now);assert.deepEqual(x.rows,[{date:'2026-12-01',orders:2,revenue:1200,sourceAt:'2026-12-02T01:00:00.000Z'},{date:'2026-12-02',orders:0,revenue:0,sourceAt:'2026-12-03T00:00:00.000Z'}]);assert.equal(x.fetchedAt,'2026-12-03T00:00:00.000Z');assert.deepEqual(await readFile(p),before);assert.equal(JSON.stringify(x).includes('fixture-only'),false);}));
for(const [name,sql] of [
 ['invalid log timestamp',"UPDATE sync_log SET at='invalid'"],
 ['future log timestamp',"UPDATE sync_log SET at='2027-01-01T00:00:00.000Z'"],
 ['failed resync',"INSERT INTO sync_log VALUES('2026-12-02','sales','failed','2026-12-03T00:01:00.000Z')"],
 ['missing day',"DELETE FROM shop_day WHERE day='2026-12-02'"],['incomplete order count',"UPDATE shop_day SET searched=4 WHERE day='2026-12-01'"],['missing complete log',"DELETE FROM sync_log WHERE day='2026-12-02'"],['old complete log',"UPDATE sync_log SET at='2026-12-02T00:00:00.000Z' WHERE day='2026-12-02'"],['negative sales',"UPDATE shop_day SET total=-1"],['zero orders with nonzero sales',"UPDATE shop_day SET total=1 WHERE day='2026-12-02'"],['unclosed day timestamp',"UPDATE shop_day SET source_at='2026-12-02T01:00:00.000Z' WHERE day='2026-12-02'"],['future timestamp',"UPDATE shop_day SET source_at='2026-12-03T23:00:00.000Z'; UPDATE sync_log SET at='2026-12-04T00:00:00.000Z'"],['schema version',"PRAGMA user_version=2"],['missing table',"DROP TABLE sync_log"]
]) test(name,()=>fixture(p=>assert.rejects(readClosedAnalyticsSnapshot(p,now)),db=>db.exec(sql)));
test('symlink path refused',()=>fixture(async(p,d)=>{const alias=join(d,'alias');await symlink(d,alias,process.platform==='win32'?'junction':'dir');await assert.rejects(readClosedAnalyticsSnapshot(join(alias,'rakuten.sqlite'),now));}));
test('in-progress dashboard sync is never served as a current snapshot',()=>fixture(async p=>{await assert.rejects(readClosedAnalyticsSnapshot(p,now),/incomplete collection/);},db=>db.exec("INSERT INTO sync_log VALUES('2026-12-02','dashboard_sales_job','started','2026-12-03T00:00:02.000Z');")));
test('failed dashboard sync is never served as a current snapshot',()=>fixture(async p=>{await assert.rejects(readClosedAnalyticsSnapshot(p,now),/incomplete collection/);},db=>db.exec("INSERT INTO sync_log VALUES('2026-12-02','dashboard_sales_job','failed','2026-12-03T00:00:02.000Z');")));
test('completed dashboard sync remains readable',()=>fixture(async p=>{const x=await readClosedAnalyticsSnapshot(p,now);assert.equal(x.rows.length,2);},db=>db.exec("INSERT INTO sync_log VALUES('2026-12-02','dashboard_sales_job','started','2026-12-03T00:00:02.000Z'); INSERT INTO sync_log VALUES('2026-12-02','dashboard_sales_job','complete','2026-12-03T00:00:03.000Z');")));
test('closed snapshot cannot be supplied by generic publisher',()=>fixture(async p=>{const x=await readClosedAnalyticsSnapshot(p,now);await assert.rejects(publishDashboardSalesAggregate(x,p,CLOSED_DEFINITION,now));}));
test('only yesterday collection required to be on or after JST midnight; no fake 60-minute timestamp',()=>fixture(async p=>{const x=await readClosedAnalyticsSnapshot(p,now);assert.deepEqual(validateClosedSnapshot(x,now),{source:x.source,shop:x.shop,timezone:x.timezone,definitionId:x.definitionId,fetchedAt:x.fetchedAt,rows:x.rows});await assert.rejects(async()=>validateClosedSnapshot({...x,fetchedAt:new Date(now).toISOString()},now));}));
test('month first returns last previous-month day only',()=>fixture(async p=>{const t=Date.parse('2026-12-01T10:00:00+09:00');const x=await readClosedAnalyticsSnapshot(p,t);assert.equal(x.rows.length,1);assert.equal(x.rows[0].date,'2026-11-30');},db=>db.exec("DELETE FROM shop_day; DELETE FROM sync_log; INSERT INTO shop_day VALUES('2026-11-30',2,500,2,0,'2026-12-01T00:00:00.000Z'); INSERT INTO sync_log VALUES('2026-11-30','sales','complete','2026-12-01T00:01:00.000Z');")));
test('same authorized API selects analytics mode explicitly; never uses generic loader',()=>fixture(async p=>{const token='nds1_'+randomBytes(32).toString('base64url');const env={DASHBOARD_SALES_ENABLED:'true',DASHBOARD_SALES_TOKEN_SHA256:createHash('sha256').update(token).digest('hex'),DASHBOARD_SALES_DEFINITION_ID:CLOSED_DEFINITION,DASHBOARD_SALES_ANALYTICS_DB_PATH:p};let loads=0;const h=createDashboardSalesHandler(env,async()=>{loads++;throw Error('must not use')},()=>now);async function call(auth){let code,body;const res={setHeader(){},status(n){code=n;return res},json(x){body=x}};await h({method:'GET',originalUrl:'/dashboard/sales',headers:{authorization:auth}},res);return {code,body};}assert.equal((await call('Bearer '+token)).code,503);env.DASHBOARD_SALES_ANALYTICS_SHOP='IWISS TOOLS';assert.equal((await call('Bearer wrong')).code,401);const ok=await call('Bearer '+token);assert.equal(ok.code,200);assert.equal(ok.body.rows.length,2);assert.equal(ok.body.definitionId,CLOSED_DEFINITION);assert.equal(loads,0);}));
