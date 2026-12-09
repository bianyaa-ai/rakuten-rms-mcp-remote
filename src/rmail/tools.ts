import {draftPlanSchema,checkDraftPlan} from './draft-plan.js';
import {validationSchema,validateNewsletter} from './validate.js';
import type {McpServer} from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {requestRmail,rmailStatus,issuePairingCode} from './bridge.js';
import {htmlDraftSchema,textEdits,type Job} from './contracts.js';
export function registerRmailTools(server:McpServer){
 const run=async(job:Job)=>{const r=await requestRmail(job);return {...(!r.ok?{isError:true as const}:{}),content:[{type:'text' as const,text:JSON.stringify(r)}]};};
 const read={readOnlyHint:true,openWorldHint:true};
 server.registerTool('rmail_status',{description:'R-Mail接続状態（ワーカーの最近の応答、楽天ログイン状態は別途確認）',inputSchema:z.strictObject({}),annotations:read},async()=>({content:[{type:'text' as const,text:JSON.stringify(rmailStatus())}]}));
 server.registerTool('rmail_list',{description:'R-Mail一覧（最新ページ、送信済・下書き・予約）取得',inputSchema:z.strictObject({kind:z.enum(['sent','draft','reserved'])}),annotations:read},a=>run({action:'list',...a}));
 server.registerTool('rmail_get',{description:'送信済または下書きレスポンシブ原稿の件名・本文・画像・リンク取得',inputSchema:z.strictObject({id:z.string().regex(/^\d{1,12}$/),kind:z.enum(['sent','draft']).optional()}),annotations:read},a=>run({action:'get',...a}));
 server.registerTool('rmail_report',{description:'R-Mail標準期間の配信効果測定一覧',inputSchema:z.strictObject({}),annotations:read},()=>run({action:'report'}));
 server.registerTool('rmail_available_slots',{description:'PCまたはモバイル配信混雑状況（予約しない）',inputSchema:z.strictObject({channel:z.enum(['pc','mobile'])}),annotations:read},a=>run({action:'slots',...a}));
 server.registerTool('rmail_preflight_draft',{description:'新規原稿計画と既存レスポンシブ原稿・送信一覧最新ページを読み取り比較。画像、HTML、テキストメールの入稿や保存は行わない。未対応事項を返す。',inputSchema:draftPlanSchema,annotations:read},async a=>{
  const template=await requestRmail({action:'get',id:a.sourceId,kind:'sent'});
  if(!template.ok)return {isError:true as const,content:[{type:'text' as const,text:JSON.stringify(template)}]};
  const drafts=await requestRmail({action:'list',kind:'draft'});
  if(!drafts.ok)return {isError:true as const,content:[{type:'text' as const,text:JSON.stringify(drafts)}]};
  const result=checkDraftPlan(a,template.data,drafts.data);
  return {content:[{type:'text' as const,text:JSON.stringify(result)}]};
 });
 server.registerTool('rmail_create_html_draft',{description:'新規HTMLメールに件名・タイトル・HTMLソース・テキスト本文を入力し、送信一覧に新規下書き保存する。既存原稿変更・予約・送信は行わない。保存後に新規IDを返す。ユーザーが保存を依頼した場合のみ使用。',inputSchema:htmlDraftSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}},a=>run({action:'html_draft',...a}));
 if(process.env.RMAIL_PILOT_ONLY==='1'){
  server.registerTool('rmail_issue_pairing_code',{description:'読み取り専用Windowsワーカーの一回限りの接続コードを発行（10分有効）。ユーザーの接続設定時のみ使用。',inputSchema:z.strictObject({}),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}},async()=>({content:[{type:'text' as const,text:JSON.stringify(issuePairingCode())}]}));
  return;
 }
 server.registerTool('rmail_validate_products',{description:'配信予定日の価格・SKU在庫・商品URL識別子・販売/クーポン期間の読み取り検証。配信可否の最終判定はしない。',inputSchema:validationSchema,annotations:read},async a=>({content:[{type:'text' as const,text:JSON.stringify(await validateNewsletter(a))}]}));
 server.registerTool('rmail_create_test_draft',{description:'配信禁止の検証用下書きのみ。送信済原稿を複製し件名・冒頭・指定本文ブロックを変更。他の販促条件は未検証。予約・送信不可',inputSchema:z.strictObject({id:z.string().regex(/^\d{1,12}$/),expectedSubject:z.string().min(1).max(170),subject:z.string().startsWith('【配信禁止・検証用】').max(85),expectedIntro:z.string().min(1).max(1000),intro:z.string().startsWith('【配信禁止】').max(1000),edits:textEdits.optional()}),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}},a=>run({action:'draft',...a}));
}
