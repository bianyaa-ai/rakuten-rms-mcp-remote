import type {McpServer} from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {validatePlan} from './model.js';
import {pointHealth,requestPointRead} from './bridge.js';
const reply=(v:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(v)}]});
const readOnly={readOnlyHint:true,openWorldHint:true};
export function registerPointTools(server:McpServer){
 server.registerTool('rms_point_health',{description:'店舗ポイント読み取りWorkerの接続状況。書込み未実装。',inputSchema:z.strictObject({}),annotations:readOnly},async()=>reply(pointHealth()));
 server.registerTool('rms_point_list_reservations',{description:'RMSの店舗別ポイントキャンペーン一覧を読み取り。表示された全ページのID・名称・状態クラス。公式未申込案件も含む。倍率・期間は詳細参照。',inputSchema:z.strictObject({}),annotations:readOnly},async()=>reply(await requestPointRead({kind:'list'})));
 server.registerTool('rms_point_get_detail',{description:'RMSキャンペーン一覧の指定IDの独自キャンペーン詳細を読み取り。画面に年がないため年月日確定不可、現在倍率を推定しない。公式キャンペーン詳細は非対応。',inputSchema:z.strictObject({id:z.string().regex(/^\d+$/)}),annotations:readOnly},async a=>reply(await requestPointRead({kind:'detail',id:a.id})));
 server.registerTool('rms_point_preview',{description:'JST・倍率・時刻形式のみ事前検証。RMS設定や予約は行わない。重複確認未実装、書込み不可。',inputSchema:z.strictObject({name:z.string(),multiplier:z.number(),startAt:z.string(),endAt:z.string()}),annotations:readOnly},async a=>{try{return reply(validatePlan(a));}catch(e){return reply({ok:false,message:e instanceof Error?e.message:'入力不正'});}});
}
