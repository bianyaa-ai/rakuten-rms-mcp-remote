import type {McpServer} from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {validatePlan,checkPlanBatch,compareDetail} from './model.js';
import {auditPointSnapshot} from './audit.js';
import {pointHealth,requestPointRead} from './bridge.js';
const reply=(v:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(v)}]});
const planSchema=z.strictObject({name:z.string(),multiplier:z.number(),startAt:z.string(),endAt:z.string()});
const readOnly={readOnlyHint:true,openWorldHint:true};
export function registerPointTools(server:McpServer){
 const observation=z.strictObject({id:z.string().regex(/^\d+$/),name:z.string().max(300),statusClass:z.string().max(100),detail:z.strictObject({multiplier:z.number().int().min(2).max(20),startMonthDayHour:z.string().regex(/^\d{2}-\d{2}T\d{2}$/),endMonthDayHour:z.string().regex(/^\d{2}-\d{2}T\d{2}$/).nullable()}).optional(),confirmed:z.strictObject({startAt:z.string(),endAt:z.string(),state:z.enum(['registered','cancelled']),evidence:z.string().min(1).max(500)}).optional()});
 server.registerTool('rms_point_audit_snapshot',{description:'取得済みまたは手動確認した自店舗独自キャンペーンのスナップショットをオフライン診断。RMSへアクセスしない。年・登録状態・全件範囲が未確定なら現在倍率・未設定を断定しない。confirmedは明示的なRMS証拠がある場合のみ指定。商品名は店舗ポイントの明示的な冒頭倍率のみ比較。',inputSchema:z.strictObject({shop:z.string().min(1).max(100),observedAt:z.string(),completeOwnCampaigns:z.boolean(),campaigns:z.array(observation).max(300),plans:z.array(planSchema).max(50),titles:z.array(z.strictObject({item:z.string().max(150),title:z.string().max(500)})).max(300)}),annotations:{readOnlyHint:true,openWorldHint:false}},async a=>{try{return reply(auditPointSnapshot(a));}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正',writeEnabled:false});}});
 server.registerTool('rms_point_health',{description:'店舗ポイント読み取りWorkerの接続状況。書込み未実装。',inputSchema:z.strictObject({}),annotations:readOnly},async()=>reply(pointHealth()));
 server.registerTool('rms_point_list_reservations',{description:'RMSの店舗別ポイントキャンペーン一覧を読み取り。表示された全ページのID・名称・状態クラス。公式未申込案件も含む。倍率・期間は詳細参照。',inputSchema:z.strictObject({}),annotations:readOnly},async()=>reply(await requestPointRead({kind:'list'})));
 server.registerTool('rms_point_get_detail',{description:'RMSキャンペーン一覧の指定IDの独自キャンペーン詳細を読み取り。画面に年がないため年月日確定不可、現在倍率を推定しない。公式キャンペーン詳細は非対応。',inputSchema:z.strictObject({id:z.string().regex(/^\d+$/)}),annotations:readOnly},async a=>reply(await requestPointRead({kind:'detail',id:a.id})));
 server.registerTool('rms_point_preview',{description:'JST・倍率・時刻形式のみ事前検証。RMS設定や予約は行わない。重複確認未実装、書込み不可。',inputSchema:planSchema,annotations:readOnly},async a=>{try{return reply(validatePlan(a));}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正'});}});
 server.registerTool('rms_point_preview_batch',{description:'複数の計画をJST時刻・倍率で検証し、入力された計画同士の重複を検出。RMSの実予約と照合したものではない。',inputSchema:z.strictObject({plans:z.array(planSchema).min(1).max(50)}),annotations:readOnly},async a=>{try{return reply(checkPlanBatch(a.plans));}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正'});}});
 server.registerTool('rms_point_verify',{description:'指定IDの独自キャンペーンを読み取り、名称・倍率・月日時を照合する。年が未確定なので完全照合や復帰確認は不可。',inputSchema:z.strictObject({id:z.string().regex(/^\d+$/),plan:planSchema}),annotations:readOnly},async a=>{try{validatePlan(a.plan,0);}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正'});}const r=await requestPointRead({kind:'detail',id:a.id});if(!r.ok||r.kind!=='detail')return reply(r);return reply({...compareDetail(a.plan,r.detail),id:a.id,shop:r.shop});});
}
