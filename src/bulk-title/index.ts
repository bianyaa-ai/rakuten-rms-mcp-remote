import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { preview, execute, status, history, reserve, cancel } from './jobs.js';
const result=(value:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(value)}]});
const id=z.string().uuid();
const timestamp=z.string().datetime({offset:true});
export function registerBulkTitleTools(server:McpServer){
  server.registerTool('rms_bulk_replace_title_preview',{
    description:'商品名冒頭の完全一致置換候補を永続保存する非同期プレビュー。楽天商品への書込みなし。expiresAtはJST販促終了後の最初の時刻。promotionEvidenceには確認済み施策ID・期間又は利用者の明示承認を記録。cleanupは終了文言から[公式]への明示置換のみ。preserveSuffixPromoは既存の販促文言を保持して置換する明示指定。',
    inputSchema:z.object({from:z.string().min(1).max(40),to:z.string().min(1).max(40),expiresAt:timestamp,promotionEvidence:z.string().min(1).max(500),cleanup:z.boolean().default(false),preserveSuffixPromo:z.boolean().default(false),manageNumbers:z.array(z.string().min(1).max(100)).min(1).max(2000).optional()}).strict()
  },async a=>result(preview(a.from,a.to,a.expiresAt,a)));
  server.registerTool('rms_bulk_replace_title',{
    description:'確認済みプレビューIDの対象をサーバー側で順次更新。商品名のみ。confirm=trueは利用者の明示承認。autoRestore=trueで期限後自動復元を明示承認。',
    inputSchema:z.object({id,confirm:z.literal(true),autoRestore:z.boolean().default(false)}).strict()
  },async a=>result(execute(a.id,false,a.autoRestore)));
  server.registerTool('rms_bulk_replace_title_schedule',{
    description:'確認済みプレビューを日時指定で実行予約。confirm=trueは利用者の明示承認、autoRestore=trueはexpiresAtで元の完全な商品名へ復元。予約時点の対象のみ。',
    inputSchema:z.object({id,runAt:timestamp,autoRestore:z.boolean(),confirm:z.literal(true)}).strict()
  },async a=>result(reserve(a.id,a.runAt,a.autoRestore)));
  server.registerTool('rms_bulk_replace_title_cancel',{
    description:'未開始の予約を取消。開始済みジョブや自動復元は取消不可。',
    inputSchema:z.object({id,confirm:z.literal(true)}).strict()
  },async a=>result(cancel(a.id)));
  server.registerTool('rms_bulk_replace_title_status',{
    description:'ジョブ状態、件数、行別変更履歴（ページング）。応答成功と再取得照合済みを区別し、conflict・failed・pendingを確認。',
    inputSchema:z.object({id,offset:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(100).default(10)}).strict(),annotations:{readOnlyHint:true}
  },async a=>result(status(a.id,a.offset,a.limit)));
  server.registerTool('rms_bulk_replace_title_history',{
    description:'一括置換履歴・予約一覧（ページング）',
    inputSchema:z.object({offset:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(100).default(30)}).strict(),annotations:{readOnlyHint:true}
  },async a=>result(history(a.offset,a.limit)));
  server.registerTool('rms_bulk_replace_title_retry',{
    description:'失敗・中断ジョブを再照合して再開。復元中断時はrestore=true。変更帰属不明の商品は競合として保留。',
    inputSchema:z.object({id,confirm:z.literal(true),restore:z.boolean().default(false)}).strict()
  },async a=>result(execute(a.id,a.restore)));
  server.registerTool('rms_bulk_replace_title_rollback',{
    description:'実変更照合済みで現在タイトルが変更後に完全一致する商品を元の完全な名称に戻す。明示承認必須。',
    inputSchema:z.object({id,confirm:z.literal(true)}).strict()
  },async a=>result(execute(a.id,true)));
}
