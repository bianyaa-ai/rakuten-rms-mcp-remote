import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createApis } from 'rakuten-rms-mcp';
import {collectDay,collectSnapshot,day,mapRmsShopCoupons} from './adapter.js';
import type {Store} from './store.js';
import {existsSync,realpathSync} from 'node:fs';
import {resolve,dirname,relative,isAbsolute} from 'node:path';
const dataDir='/data/analytics';
function assertStorageIsolation(){const root=realpathSync('/data');if(root!=='/data')throw Error('UNSAFE_DATA_ROOT');const auth=process.env.RMS_MCP_OAUTH_STORE_PATH?.trim();if(!auth)throw Error('OAUTH_PATH_UNVERIFIED');const p=resolve(auth);const rel=relative(dataDir,p);if(!rel||(!rel.startsWith('..')&&!isAbsolute(rel)))throw Error('OAUTH_PATH_CONFLICT');if(existsSync(p)){const actual=relative(dataDir,realpathSync(p));if(!actual||(!actual.startsWith('..')&&!isAbsolute(actual)))throw Error('OAUTH_PATH_CONFLICT');}else if(existsSync(dirname(p))){const parent=relative(dataDir,realpathSync(dirname(p)));if(!parent||(!parent.startsWith('..')&&!isAbsolute(parent)))throw Error('OAUTH_PATH_CONFLICT');}}
const read={readOnlyHint:true,destructiveHint:false,openWorldHint:false};
const write={readOnlyHint:false,destructiveHint:false,openWorldHint:true};
const reply=(x:unknown,isError=false)=>({...isError&&{isError:true as const},content:[{type:'text' as const,text:JSON.stringify(x)}]});
let running=false;
const withStore=async<T>(readOnly:boolean,fn:(s:Store)=>T|Promise<T>)=>{assertStorageIsolation();const {Store}=await import('./store.js');const s=new Store(dataDir,350_000_000,100_000_000,readOnly);try{return await fn(s)}finally{s.close()}};
const safe=async(fn:()=>unknown|Promise<unknown>)=>{try{if(process.env.RMS_ANALYTICS_ENABLE!=='true')throw Error('ANALYTICS_DISABLED');return reply(await fn())}catch(e){const m=e instanceof Error?e.message:'';return reply({ok:false,error:/^[A-Z_]+$/.test(m)?m:'ANALYTICS_FAILED',rakutenWrites:false},true)}};
const sync=async(fn:()=>Promise<unknown>)=>{if(process.env.RMS_ANALYTICS_ENABLE_SYNC!=='true')throw Error('SYNC_DISABLED');assertStorageIsolation();if(running)throw Error('SYNC_BUSY');running=true;try{return await fn()}finally{running=false}};
export function registerAnalyticsTools(server:McpServer):void{
 if(process.env.RMS_ANALYTICS_ENABLE!=='true')return;
 const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/),range=z.object({from:date,to:date,limit:z.number().int().min(1).max(500).default(100)});
 server.registerTool('analytics_health',{description:'分析DB状態。楽天変更なし。',inputSchema:z.object({}),annotations:read},async()=>safe(()=>existsSync('/data/analytics/rakuten.sqlite')?withStore(true,s=>({initialized:true,...s.health()})):{initialized:false,node:process.version}));
 server.registerTool('analytics_sync_daily',{description:'楽天読み取り・分析DB保存。明示確認必須。',inputSchema:z.object({date,confirm:z.literal(true)}),annotations:write},async a=>safe(()=>sync(async()=>{if(a.confirm!==true)throw Error('CONFIRM_REQUIRED');day(a.date);const x=await collectDay(createApis().client,a.date,mapRmsShopCoupons);return withStore(false,s=>s.saveSales(x))})));
 server.registerTool('analytics_sync_snapshot',{description:'現在の商品・在庫・価格を読み取り分析DB保存。',inputSchema:z.object({confirm:z.literal(true)}),annotations:write},async a=>safe(()=>sync(async()=>{if(a.confirm!==true)throw Error('CONFIRM_REQUIRED');const x=await collectSnapshot(createApis().client);return withStore(false,s=>s.saveSnapshot(x))})));
 server.registerTool('analytics_get_daily_sales',{description:'日次売上・欠損日。',inputSchema:range,annotations:read},async a=>safe(()=>withStore(true,s=>s.sales(a.from,a.to))));
 server.registerTool('analytics_get_sku_sales',{description:'SKU別集計。',inputSchema:range,annotations:read},async a=>safe(()=>withStore(true,s=>s.skuSales(a.from,a.to,a.limit))));
 server.registerTool('analytics_get_coupon_performance',{description:'クーポン実績。未確定は欠損。',inputSchema:range,annotations:read},async a=>safe(()=>withStore(true,s=>s.couponSales(a.from,a.to,a.limit))));
 server.registerTool('analytics_get_price_changes',{description:'価格・商品名差分。',inputSchema:range,annotations:read},async a=>safe(()=>withStore(true,s=>s.priceChanges(a.from,a.to,a.limit))));
 server.registerTool('analytics_get_stock_alerts',{description:'在庫と7/14日実績。',inputSchema:z.object({snapshotDate:date,salesEnd:date,limit:z.number().int().min(1).max(500).default(100)}),annotations:read},async a=>safe(()=>withStore(true,s=>s.alerts(a.snapshotDate,a.salesEnd,a.limit))));
 server.registerTool('analytics_sync_status',{description:'保存成功履歴。',inputSchema:z.object({}),annotations:read},async()=>safe(()=>withStore(true,s=>s.status())));
 server.registerTool('analytics_backup',{description:'分析DBバックアップ。',inputSchema:z.object({confirm:z.literal(true)}),annotations:{...write,openWorldHint:false}},async a=>safe(()=>{if(a.confirm!==true)throw Error('CONFIRM_REQUIRED');return sync(()=>withStore(true,s=>s.backup()))}));
}
