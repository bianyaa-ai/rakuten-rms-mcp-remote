import type {McpServer} from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {validatePlan,checkPlanBatch,compareDetail} from './model.js';
import {pointHealth,requestPointRead} from './bridge.js';
const reply=(v:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(v)}]});
const planSchema=z.strictObject({name:z.string(),multiplier:z.number(),startAt:z.string(),endAt:z.string()});
const readOnly={readOnlyHint:true,openWorldHint:true};
export function registerPointTools(server:McpServer){
 server.registerTool('rms_point_health',{description:'店舗ポイント読み取りWorkerの接続状況。書込み未実装。',inputSchema:z.strictObject({}),annotations:readOnly},async()=>reply(pointHealth()));
 server.registerTool('rms_point_list_reservations',{description:'RMSの店舗別ポイントキャンペーン一覧を読み取り。表示された全ページのID・名称・状態クラス。公式未申込案件も含む。倍率・期間は詳細参照。',inputSchema:z.strictObject({}),annotations:readOnly},async()=>reply(await requestPointRead({kind:'list'})));
 server.registerTool('rms_point_get_detail',{description:'RMSキャンペーン一覧の指定IDの独自キャンペーン詳細を読み取り。画面に年がないため年月日確定不可、現在倍率を推定しない。公式キャンペーン詳細は非対応。',inputSchema:z.strictObject({id:z.string().regex(/^\d+$/)}),annotations:readOnly},async a=>reply(await requestPointRead({kind:'detail',id:a.id})));
 server.registerTool('rms_point_preview',{description:'JST・倍率・時刻形式のみ事前検証。RMS設定や予約は行わない。重複確認未実装、書込み不可。',inputSchema:planSchema,annotations:readOnly},async a=>{try{return reply(validatePlan(a));}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正'});}});
 server.registerTool('rms_point_preview_batch',{description:'複数の計画をJST時刻・倍率で検証し、入力された計画同士の重複を検出。RMSの実予約と照合したものではない。',inputSchema:z.strictObject({plans:z.array(planSchema).min(1).max(50)}),annotations:readOnly},async a=>{try{return reply(checkPlanBatch(a.plans));}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正'});}});
 server.registerTool('rms_point_verify',{description:'指定IDの独自キャンペーンを読み取り、名称・倍率・月日時を照合する。年が未確定なので完全照合や復帰確認は不可。',inputSchema:z.strictObject({id:z.string().regex(/^\d+$/),plan:planSchema}),annotations:readOnly},async a=>{try{validatePlan(a.plan,0);}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正'});}const r=await requestPointRead({kind:'detail',id:a.id});if(!r.ok||r.kind!=='detail')return reply(r);return reply({...compareDetail(a.plan,r.detail),id:a.id,shop:r.shop});});
}
