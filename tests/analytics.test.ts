import {test,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectDay,collectSnapshot,shift,type ReadClient} from '../src/analytics/adapter.js';
import {Store} from '../src/analytics/store.js';
import {createUnifiedServer} from '../src/server.js';
import {registerAnalyticsTools} from '../src/analytics/index.js';
const d='2026-01-01';
const item={itemDetailId:1,manageNumber:'p',SkuModelList:[{variantId:'v'}],units:2,priceTaxIncl:500};
const order={orderNumber:'fake',orderDatetime:d+'T10:00:00+0900',orderProgress:500,totalPrice:1000,couponShopPrice:100,PackageModelList:[{ItemModelList:[item]}]};
function client(o=[order],missing=false):ReadClient{return {async post<T>(path:string,{body}: {body:unknown}):Promise<T>{const b=body as {orderProgressList:number[],orderNumberList:string[]};if(path.includes('searchOrder')){const ids=o.filter(x=>b.orderProgressList.includes(x.orderProgress)).map(x=>x.orderNumber);return {PaginationResponseModel:{totalPages:1,totalRecordsAmount:ids.length},orderNumberList:ids} as T}if(path.includes('getOrder'))return {OrderModelList:missing?[]:o.filter(x=>b.orderNumberList.includes(x.orderNumber))} as T;if(path.includes('inventories'))return {inventories:missing?[]:[{manageNumber:'p',variantId:'v',quantity:0}]} as T;throw Error('unexpected call')},async get<T>():Promise<T>{return {numFound:1,results:[{item:{manageNumber:'p',title:'test',variants:{v:{standardPrice:'1000'}}}}]} as T}}}
const coupon=()=>[{id:'1',code:'c',amount:100}];
async function fixture(fn:(s:Store)=>Promise<void>){const dir=mkdtempSync(join(tmpdir(),'analytics-test-'));const s=new Store(dir,350000000,0);try{await fn(s)}finally{s.close();rmSync(dir,{recursive:true,force:true})}}
test('exact SKU, duplicate line and coupon',async()=>{const x=await collectDay(client([{...order,PackageModelList:[{ItemModelList:[item,item]}]}]),d,coupon);expect(x.skus).toEqual([{manage:'p',variant:'v',qty:2,gross:1000}]);expect(x.coupons[0].orders).toBe(1)});
test('unknown coupon attribution remains incomplete',async()=>{const x=await collectDay(client(),d);expect(x.couponComplete).toBe(false);expect(x.coupons).toEqual([])});
test('coupon mismatch fails closed',async()=>{await expect(collectDay(client(),d,()=>[])).rejects.toThrow('COUPON_MISMATCH')});
test('800 and 900 excluded',async()=>{for(const status of [800,900]){const x=await collectDay(client([{...order,orderProgress:status}]),d);expect(x.orders).toBe(0);expect(x.excluded).toBe(1)}});
test('missing order fails closed',async()=>{await expect(collectDay(client([order],true),d)).rejects.toThrow('MISSING_ORDER')});
test('conflicting duplicate line fails closed',async()=>{await expect(collectDay(client([{...order,PackageModelList:[{ItemModelList:[item,{...item,units:3}]}]}]),d)).rejects.toThrow('CONFLICTING_LINE')});
test('idempotent save and cancellation',()=>fixture(async s=>{const x=await collectDay(client(),d,coupon);s.saveSales(x);s.saveSales(x);expect(s.skuSales(d,d).rows[0].qty).toBe(2);s.saveSales(await collectDay(client([{...order,orderProgress:900}]),d));expect(s.sales(d,d).rows[0].total).toBe(0);expect(s.skuSales(d,d).rows).toHaveLength(0)}));
test('failed fetch preserves previous day',()=>fixture(async s=>{s.saveSales(await collectDay(client(),d,coupon));await expect(collectDay(client([order],true),d)).rejects.toThrow();expect(s.sales(d,d).rows[0].total).toBe(1000)}));
test('snapshot exact SKU and missing inventory',async()=>{expect((await collectSnapshot(client(),async()=>{})).rows[0].stock).toBe(0);await expect(collectSnapshot(client([],true),async()=>{})).rejects.toThrow('INVENTORY_INCOMPLETE')});
test('missing coverage does not imply zero',()=>fixture(async s=>{const snap=await collectSnapshot(client(),async()=>{});s.saveSnapshot(snap);expect(s.alerts(snap.day,d).rows[0].priority).toBe('UNKNOWN')}));
test('complete 7 days S alert',()=>fixture(async s=>{const x=await collectDay(client(),d,coupon);for(let i=0;i<7;i++)s.saveSales({...x,day:shift(d,-i)});const snap=await collectSnapshot(client(),async()=>{});s.saveSnapshot(snap);expect(s.alerts(snap.day,d).rows[0].priority).toBe('S')}));
test('backup verified',()=>fixture(async s=>{s.saveSales(await collectDay(client(),d,coupon));expect((await s.backup()).bytes).toBeGreaterThan(0)}));
test('analytics disabled by default and SDK registers ten tools when enabled',()=>{const prior=process.env.RMS_ANALYTICS_ENABLE;try{delete process.env.RMS_ANALYTICS_ENABLE;const base=createUnifiedServer();const names:string[]=[];const capture={registerTool(name:string){names.push(name)}} as unknown as typeof base;registerAnalyticsTools(capture);expect(names).toHaveLength(0);process.env.RMS_ANALYTICS_ENABLE='true';registerAnalyticsTools(capture);expect(new Set(names).size).toBe(10);expect(()=>createUnifiedServer()).not.toThrow()}finally{if(prior===undefined)delete process.env.RMS_ANALYTICS_ENABLE;else process.env.RMS_ANALYTICS_ENABLE=prior}});
