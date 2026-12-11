import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createHash } from 'node:crypto';
import { IMAGE } from './coupon-full.js';

export const ITEM_CAPTION='対象商品に使える割引クーポンです／お一人様1回限り／ご注文内でご返品があった場合、こちらのクーポンは無効になります／他クーポンと併用不可';
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/).refine(v=>Number.isFinite(Date.parse(v)));
const id=z.string().trim().regex(/^[a-zA-Z0-9_-]{1,32}$/);
export const itemCouponSchema=z.object({
 name:z.string().trim().min(1).max(100),start:date,end:date,
 percent:z.number().int().min(1).max(90),count:z.number().int().min(1).max(10000),
 manageNumbers:z.array(id).min(1).max(3000),
 excludeManageNumbers:z.array(id).max(3000).default([])
}).strict().refine(v=>Date.parse(v.end)>Date.parse(v.start),'Invalid period');
type Input=z.infer<typeof itemCouponSchema>;
const esc=(v:string|number)=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const tag=(k:string,v:string|number)=>'<'+k+'>'+esc(v)+'</'+k+'>';
export function previewItemCoupon(raw:Input){
 const v=itemCouponSchema.parse(raw);
 const unique=[...new Set(v.manageNumbers)];
 const excluded=new Set(v.excludeManageNumbers);
 const ids=unique.filter(x=>!excluded.has(x)).sort();
 if(!ids.length)throw new Error('No target items after exclusions');
 const fields={couponName:v.name,couponCaption:ITEM_CAPTION,couponStartDate:v.start,couponEndDate:v.end,issueCount:v.count,itemType:3,discountType:2,discountFactor:v.percent,memberAvailMaxCount:1,combineFlag:0,displayFlag:1,couponImage:IMAGE};
 const xml='<?xml version="1.0" encoding="UTF-8"?><couponIssueRequest><coupon>'+Object.entries(fields).map(([k,val])=>tag(k,val)).join('')+'<items>'+ids.map(x=>'<item>'+tag('itemUrl',x)+'</item>').join('')+'</items></coupon></couponIssueRequest>';
 return {preview:true,liveIssueSupported:false,fields,manageNumbers:ids,inputCount:v.manageNumbers.length,targetCount:ids.length,duplicateCount:v.manageNumbers.length-unique.length,excludedCount:unique.length-ids.length,unmatchedExclusions:[...excluded].filter(x=>!unique.includes(x)),sha256:createHash('sha256').update(xml).digest('hex'),xml,warning:'Candidate XML based on public client models; current RMS request contract, item eligibility, stock and margin must be verified before enabling issuance.'};
}
type Node=Record<string,unknown>;
function obj(v:unknown):Node{return v&&typeof v==='object'&&!Array.isArray(v)?v as Node:{};}
export function compareItemCoupon(raw:Input,readback:Node){
 const p=previewItemCoupon(raw);
 const mismatch=Object.entries(p.fields).filter(([k,v])=>String(readback[k])!==String(v)).map(([k])=>k);
 if(String(readback.shopId)!=='372464')mismatch.push('shopId');
 let items:unknown=readback.items;
 if(typeof items==='string'){try{items=JSON.parse(items);}catch{items=null;}}
 const node=obj(items).item;
 const rows=node==null?[]:Array.isArray(node)?node:[node];
 const actual=rows.map(x=>String(obj(x).itemUrl??''));
 const expected=new Set(p.manageNumbers),got=new Set(actual);
 const missing=p.manageNumbers.filter(x=>!got.has(x)),unexpected=[...got].filter(x=>!expected.has(x));
 if(actual.length!==got.size)mismatch.push('duplicate items');
 if(missing.length||unexpected.length||actual.length!==p.targetCount)mismatch.push('items');
 return {verified:mismatch.length===0,mismatch,missing,unexpected,expectedCount:p.targetCount,actualCount:actual.length};
}

export const stockEvidenceSchema=z.object({
 manageNumber:id,variantList:z.array(z.string().min(1)).min(1).max(1000),
 inventories:z.array(z.object({variantId:z.string().min(1),quantity:z.number().int().nonnegative()}).strict()).max(1000)
}).strict();
type StockEvidence=z.infer<typeof stockEvidenceSchema>;
export function previewStockFiltered(raw:Input,evidence:StockEvidence[]){
 const initial=previewItemCoupon(raw);
 const byId=new Map<string,StockEvidence[]>();
 for(const row of evidence){const list=byId.get(row.manageNumber)??[];list.push(row);byId.set(row.manageNumber,list);}
 const outOfStock:string[]=[],unknown:string[]=[],eligible:string[]=[];
 for(const number of initial.manageNumbers){
  const rows=byId.get(number);
  if(!rows||rows.length!==1){unknown.push(number);continue;}
  const row=rows[0]!;
  const expected=new Set(row.variantList),actual=new Map(row.inventories.map(x=>[x.variantId,x.quantity]));
  if(expected.size!==row.variantList.length||actual.size!==row.inventories.length||actual.size!==expected.size||[...expected].some(x=>!actual.has(x))||[...actual.values()].some(q=>!Number.isSafeInteger(q)||q<0)){unknown.push(number);continue;}
  if([...actual.values()].some(q=>q>0))eligible.push(number);else outOfStock.push(number);
 }
 const preview=eligible.length?previewItemCoupon({...raw,manageNumbers:eligible,excludeManageNumbers:[]}):null;
 return {preview,eligible,outOfStock,unknown,complete:unknown.length===0,liveIssueSupported:false,warning:'Caller-supplied RMS stock evidence; refresh before approval. Unknown products are excluded, not treated as zero.'};
}

export function registerItemCouponTools(server:McpServer){
 server.registerTool('rms_preview_item_coupon',{description:'商品管理番号リストから商品限定％OFFクーポンの候補XMLを生成。重複・明示除外を処理。既存クーポンの対象番号を再利用可能。楽天への書き込みなし。在庫・価格・利益率は別途照合。',inputSchema:itemCouponSchema,annotations:{readOnlyHint:true,openWorldHint:false}},async input=>{
 try{return {content:[{type:'text' as const,text:JSON.stringify(previewItemCoupon(input))}]};}
 catch(e){return {isError:true,content:[{type:'text' as const,text:e instanceof Error?e.message:String(e)}]};}
 });
 server.registerTool('rms_preview_stock_filtered_item_coupon',{description:'取得済みRMS SKU一覧と在庫応答を照合し全SKU欠品・取得不明を自動除外。読み取り専用。証跡は呼出側から入力し、発行前に再取得が必要。',inputSchema:z.object({expected:itemCouponSchema,evidence:z.array(stockEvidenceSchema).max(3000)}),annotations:{readOnlyHint:true,openWorldHint:false}},async input=>{
 try{return {content:[{type:'text' as const,text:JSON.stringify(previewStockFiltered(input.expected,input.evidence))}]};}
 catch(e){return {isError:true,content:[{type:'text' as const,text:e instanceof Error?e.message:String(e)}]};}
 });
 server.registerTool('rms_compare_item_coupon',{description:'発行予定の条件と取得済みクーポン詳細JSONを照合。対象商品の過不足、重複、金額・期間・画像・併用条件を検証。書き込みなし。',inputSchema:z.object({expected:itemCouponSchema,readback:z.record(z.string(),z.unknown())}),annotations:{readOnlyHint:true,openWorldHint:false}},async input=>{
 try{return {content:[{type:'text' as const,text:JSON.stringify(compareItemCoupon(input.expected,input.readback))}]};}
 catch(e){return {isError:true,content:[{type:'text' as const,text:e instanceof Error?e.message:String(e)}]};}
 });
}
