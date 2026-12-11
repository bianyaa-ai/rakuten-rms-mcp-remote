import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const coreRequire = createRequire(require.resolve('rakuten-rms-mcp/package.json'));
const { XMLParser } = coreRequire('fast-xml-parser') as {XMLParser:new (options:Record<string,unknown>)=>{parse(text:string):unknown}};
const parser = new XMLParser({parseTagValue:false,ignoreAttributes:false,trimValues:true});
export const CAPTION='店内全品に使える割引クーポンです／お一人様1回限り／ご注文内でご返品があった場合、こちらのクーポンは無効になります／他クーポンと併用不可';
export const IMAGE='https://image.rakuten.co.jp/iwiss/cabinet/outdoor/category/kupon.jpg';
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/).refine(v=>Number.isFinite(Date.parse(v)));
export const schema=z.object({
 name:z.string().min(1).max(100),start:date,end:date,
 minimum:z.number().int().min(1).max(999999999),discount:z.number().int().positive(),
 count:z.number().int().min(1).max(10000),confirmIssue:z.boolean().default(false),visibility:z.enum(['public','limited']).default('public')
}).strict().refine(v=>v.discount<v.minimum,'Discount must be below minimum').refine(v=>Date.parse(v.end)>Date.parse(v.start),'Invalid period');
type Input=z.input<typeof schema>;
const esc=(s:string|number)=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const tag=(k:string,v:string|number)=>'<'+k+'>'+esc(v)+'</'+k+'>';
export function fields(input:Input){const v=schema.parse(input);return {couponName:v.name,couponCaption:CAPTION,couponStartDate:v.start,couponEndDate:v.end,couponImage:IMAGE,issueCount:v.count,itemType:4,discountType:1,discountFactor:v.discount,memberAvailMaxCount:1,combineFlag:0,displayFlag:v.visibility==='limited'?0:1};}
export function xml(input:Input){const v=schema.parse(input);return '<?xml version="1.0" encoding="UTF-8"?><request><couponIssueRequest><coupon>'+Object.entries(fields(v)).map(([k,val])=>(k==='combineFlag'?'<purchaseHistoryCond><type>0</type></purchaseHistoryCond><multiRankCond><rankCond>0</rankCond></multiRankCond><genderCond>NONE</genderCond><ageRangeCond><lowerBound>0</lowerBound><upperBound>0</upperBound></ageRangeCond><birthmonthCond>0</birthmonthCond><multiPrefectureCond><prefectureCond>NONE</prefectureCond></multiPrefectureCond>':'')+tag(k,val)).join('')+'<otherConditions><otherCondition>'+tag('conditionTypeCode','RS003')+tag('startValue',v.minimum)+'</otherCondition></otherConditions></coupon></couponIssueRequest></request>';}
type Node=Record<string,unknown>;
function obj(v:unknown):Node{return v&&typeof v==='object'&&!Array.isArray(v)?v as Node:{};}
function arr(v:unknown):unknown[]{return v==null?[]:Array.isArray(v)?v:[v];}
export function verify(input:Input,c:Node){const expected=fields(input);const mismatch=Object.entries(expected).filter(([k,v])=>String(c[k])!==String(v)).map(([k])=>k);const cond=arr(obj(c.otherConditions).otherCondition).map(obj);const amounts=cond.filter(x=>x.conditionTypeCode==='RS003');if(amounts.length!==1||String(amounts[0]?.startValue)!==String(input.minimum))mismatch.push('minimum');if(cond.some(x=>!['RS001','RS002','RS003'].includes(String(x.conditionTypeCode))))mismatch.push('unexpected conditions');if(String(c.shopId)!=='372464')mismatch.push('shopId');return mismatch;}
const pending=new Set<string>();
const uncertain=new Set<string>();
export async function issue(raw:Input,request:typeof fetch=fetch){
 const v=schema.parse(raw);const body=xml(v);
 if(!v.confirmIssue)return {preview:true,fields:fields(v),minimum:v.minimum,xml:body};
 if(Date.parse(v.start)<=Date.now())throw new Error('Start must be in the future');
 if(process.env.RMS_COUPON_FULL_ISSUE_ENABLED!=='true')throw new Error('Live issuance disabled until API contract validated');
 const s=process.env.RMS_SERVICE_SECRET?.trim(),k=process.env.RMS_LICENSE_KEY?.trim();if(!s||!k)throw new Error('RMS credentials missing');
 const key=v.name+'|'+v.start+'|'+v.end;
 if(v.count*v.discount>60000)throw new Error('Pilot maximum total discount is 60000 yen');
 if(pending.has(key)||uncertain.has(key))throw new Error('Duplicate or uncertain issuance; reconcile in RMS first');
 pending.add(key);
 const headers={Authorization:'ESA '+Buffer.from(s+':'+k).toString('base64'),Accept:'application/xml','Content-Type':'application/xml; charset=utf-8'};
 const call=async(path:string,method='GET',payload?:string)=>{const r=await request('https://api.rms.rakuten.co.jp/es/1.0/coupon/'+path,{method,headers,body:payload,redirect:'error',signal:AbortSignal.timeout(30000)});const response=await r.text();if(!r.ok){const safe=response.replaceAll(s,'[REDACTED]').replaceAll(k,'[REDACTED]').replace(/<couponCaption>[\s\S]*?<\/couponCaption>/g,'[REDACTED]').slice(0,3000);throw new Error('RMS '+method+' '+path.split('?')[0]+' HTTP '+r.status+': '+safe);}return obj(parser.parse(response));};
 try{
 const search=obj((await call('search?hits=100&page=1&couponName='+encodeURIComponent(v.name))).result);
 if(!/^\d+$/.test(String(search.allCount)))throw new Error('Unverified search response');
 if(Number(search.allCount)>100)throw new Error('Duplicate check incomplete');
 const existing=arr(obj(search.coupons).coupon??search.coupon).map(obj);
 if(existing.length!==Number(search.allCount))throw new Error('Incomplete search');
 if(existing.some(c=>c.couponName===v.name))throw new Error('Same name exists; no duplicate issuance');
 uncertain.add(key);
 const result=obj((await call('issue','POST',body)).result);
 const c=obj(result.coupon);const code=String(c.couponCode??'');
 if(!/^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){3}$/.test(code))throw new Error('Issue outcome unknown; reconcile in RMS, do not retry');
 const read=obj((await call('get?couponCode='+encodeURIComponent(code))).result);
 const verified=obj(read.coupon);const mismatches=verify(v,verified);
 if(verified.couponCode!==code)mismatches.push('couponCode');
 const url=String(verified.pcGetUrl??'');if(!url.startsWith('https://coupon.rakuten.co.jp/getCoupon?'))mismatches.push('pcGetUrl');
 return {couponCode:code,verified:mismatches.length===0,mismatches,pcGetUrl:mismatches.length?null:url,doNotRetry:true};
 }finally{pending.delete(key);}
}
export function registerCouponFullTools(server:McpServer){server.registerTool('rms_issue_coupon_full',{description:'店内全品・金額条件付き円引クーポン。既定はプレビュー。実発行は明示承認とサーバー側有効化が必要。商品限定は対象外。公開範囲はvisibility=limitedで限定公開、publicで全ユーザー公開。発行後照合。',inputSchema:schema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}},async input=>{try{return {content:[{type:'text' as const,text:JSON.stringify(await issue(input))}]};}catch(e){return {isError:true,content:[{type:'text' as const,text:e instanceof Error?e.message:String(e)}]};}});}
