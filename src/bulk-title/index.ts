import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { preview, execute, status, history } from './jobs.js';
const result=(value:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(value,null,2)}]});
const id=z.string().uuid();
export function registerBulkTitleTools(server:McpServer){
  server.registerTool('rms_bulk_replace_title_preview',{
    description:'商品名冒頭の一括置換候補を永続保存する非同期ジョブ。楽天商品は変更しない。statusで完了確認。',
    inputSchema:z.object({from:z.string().min(1).max(40),to:z.string().min(1).max(40),expiresAt:z.string().datetime({offset:true})})
  },async a=>result(preview(a.from,a.to,a.expiresAt)));
  server.registerTool('rms_bulk_replace_title',{
    description:'確認済みプレビューIDの全対象をサーバー側で順次更新。商品名のみ変更。明示承認必須。',
    inputSchema:z.object({id,confirm:z.literal(true)})
  },async a=>result(execute(a.id)));
  server.registerTool('rms_bulk_replace_title_status',{
    description:'一括置換ジョブの状態・件数・サンプル確認',
    inputSchema:z.object({id}),annotations:{readOnlyHint:true}
  },async a=>result(status(a.id)));
  server.registerTool('rms_bulk_replace_title_history',{
    description:'一括置換ジョブ履歴確認',inputSchema:z.object({}),annotations:{readOnlyHint:true}
  },async ()=>result(history()));
  server.registerTool('rms_bulk_replace_title_retry',{
    description:'中断・失敗した更新を再照合して再開。明示承認必須。',
    inputSchema:z.object({id,confirm:z.literal(true)})
  },async a=>result(execute(a.id)));
  server.registerTool('rms_bulk_replace_title_rollback',{
    description:'変更後のタイトルと現在値が一致する商品のみ復元。明示承認必須。',
    inputSchema:z.object({id,confirm:z.literal(true)})
  },async a=>result(execute(a.id,true)));
}
