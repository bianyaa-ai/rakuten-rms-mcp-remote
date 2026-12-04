import type {McpServer} from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {requestRmail,rmailStatus,issuePairingCode} from './bridge.js';
import type {Job} from './contracts.js';
export function registerRmailTools(server:McpServer){
 const run=async(job:Job)=>{const r=await requestRmail(job);return {...(!r.ok?{isError:true as const}:{}),content:[{type:'text' as const,text:JSON.stringify(r)}]};};
 const read={readOnlyHint:true,openWorldHint:true};
 server.registerTool('rmail_status',{description:'R-Mail接続状態（ワーカーの最近の応答、楽天ログイン状態は別途確認）',inputSchema:z.strictObject({}),annotations:read},async()=>({content:[{type:'text' as const,text:JSON.stringify(rmailStatus())}]}));
 server.registerTool('rmail_list',{description:'R-Mail一覧（最新ページ、送信済・下書き・予約）取得',inputSchema:z.strictObject({kind:z.enum(['sent','draft','reserved'])}),annotations:read},a=>run({action:'list',...a}));
 server.registerTool('rmail_get',{description:'送信済レスポンシブ原稿の件名・本文・画像・リンク取得',inputSchema:z.strictObject({id:z.string().regex(/^\d{1,12}$/)}),annotations:read},a=>run({action:'get',...a}));
 server.registerTool('rmail_report',{description:'R-Mail標準期間の配信効果測定一覧',inputSchema:z.strictObject({}),annotations:read},()=>run({action:'report'}));
 server.registerTool('rmail_available_slots',{description:'PCまたはモバイル配信混雑状況（予約しない）',inputSchema:z.strictObject({channel:z.enum(['pc','mobile'])}),annotations:read},a=>run({action:'slots',...a}));
 if(process.env.RMAIL_PILOT_ONLY==='1'){
  server.registerTool('rmail_issue_pairing_code',{description:'読み取り専用Windowsワーカーの一回限りの接続コードを発行（10分有効）。ユーザーの接続設定時のみ使用。',inputSchema:z.strictObject({}),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}},async()=>({content:[{type:'text' as const,text:JSON.stringify(issuePairingCode())}]}));
  return;
 }
 server.registerTool('rmail_create_test_draft',{description:'配信禁止の検証用下書きのみ。送信済原稿を複製し件名・冒頭を変更。他の販促条件は未検証。予約・送信不可',inputSchema:z.strictObject({id:z.string().regex(/^\d{1,12}$/),expectedSubject:z.string().min(1).max(170),subject:z.string().startsWith('【配信禁止・検証用】').max(85),expectedIntro:z.string().min(1).max(1000),intro:z.string().startsWith('【配信禁止】').max(1000)}),annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}},a=>run({action:'draft',...a}));
}
