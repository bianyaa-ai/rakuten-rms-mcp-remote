import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { snapshotConfig,dataStatus,querySnapshot,querySettings,queryCandidates,queryMorningSummary,queryWeeklyAnalysis } from "./snapshot-access.js";
import { budgetWorkerStatus } from "./budget-bridge.js";
import { candidateDefaults } from "./snapshot-candidates.js";
import { requestCapture } from "./capture-bridge.js";
const annotations={readOnlyHint:true,destructiveHint:false,openWorldHint:false};
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const period=z.object({start:day,end:day});
const page={offset:z.number().int().min(0).max(20000).default(0),limit:z.number().int().min(1).max(100).default(50)};
async function respond(fn:(config:NonNullable<ReturnType<typeof snapshotConfig>>)=>Promise<unknown>){
  const config=snapshotConfig();
  let result:unknown;
  try {result=config?await fn(config):{ok:false,reason:"disabled"};}
  catch {result={ok:false,reason:"snapshot_unavailable"};}
  return {content:[{type:"text" as const,text:JSON.stringify(result)}]};
}
export const SNAPSHOT_TOOL_NAMES=["rpp_refresh_weekly_data","rpp_data_status","rpp_get_summary","rpp_get_item_performance",
  "rpp_get_keyword_performance","rpp_get_item_settings","rpp_get_keyword_settings","rpp_get_exclusions","rpp_get_candidates","rpp_get_morning_summary","rpp_get_weekly_analysis"] as const;
export function registerSnapshotTools(server:McpServer){
  server.registerTool("rpp_refresh_weekly_data",{
    description:"RPP分析で週次キャッシュが不足・古い場合にWindowsワーカーへCSV取得を依頼する。statusで進捗を確認。広告設定・CPC・予算の変更は行わない。",
    inputSchema:z.object({
      action:z.enum(["request","status"]).default("request"),
      purpose:z.enum(["freshness","attribution"]).default("freshness"),
      retry:z.boolean().default(false)
    }),
    annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:true}
  },async a=>respond(c=>requestCapture(c,a)));
  server.registerTool("rpp_data_status",{description:"保存済みRPPの取得日時・対象期間・鮮度・欠損と予算Workerの最終ポーリング。楽天から再取得しない。",inputSchema:z.object({}),annotations},
    async()=>respond(async c=>({...await dataStatus(c),budgetWorker:budgetWorkerStatus()})));
  server.registerTool("rpp_get_weekly_analysis",{
    description:"「RPP分析」の入口。昨日までの7日間とその前の7日間（JST）の保存済み実績・鮮度・欠損を読み取る。直近週が古いか、どちらかの週が欠損なら rpp_refresh_weekly_data で取得を依頼し、statusで成功を確認してから再読込する。新鮮ならキャッシュを利用し、rpp_get_candidates で候補を確認する。広告設定は変更しない。",
    inputSchema:z.object({}),annotations
  },async()=>respond(c=>queryWeeklyAnalysis(c)));
  server.registerTool("rpp_get_morning_summary",{
    description:"日本時間の昨日・直近7日・当月累計の保存済み商品別RPP実績、欠損、容量、予算Worker通信状況を一括確認。",
    inputSchema:z.object({}),annotations
  },async()=>respond(async c=>({...await queryMorningSummary(c),budgetWorker:budgetWorkerStatus()})));
  server.registerTool("rpp_get_summary",{description:"保存済みの完全一致期間の広告実績。12hと720hを区別。商品別とキーワード別を合算しない。未取得はnull。",inputSchema:z.object({period}),annotations},
    async a=>respond(c=>querySnapshot(c,{period:a.period,view:"summary"})));
  const threshold = z.number().finite().nonnegative();
  const rules = z.strictObject({
    increase:threshold.default(candidateDefaults.increase), reviewIncrease:threshold.default(candidateDefaults.reviewIncrease),
    maintain:threshold.default(candidateDefaults.maintain), reviewDecrease:threshold.default(candidateDefaults.reviewDecrease),
    zeroSalesCost:threshold.positive().default(candidateDefaults.zeroSalesCost),
    zeroOrderClicks:threshold.int().positive().default(candidateDefaults.zeroOrderClicks)
  }).refine(r=>r.increase>r.reviewIncrease && r.reviewIncrease>r.maintain && r.maintain>r.reviewDecrease);
  server.registerTool("rpp_get_candidates", {
    description:"保存済みRPPの商品別・キーワード別の改善候補。既定は720時間帰属。12時間帰属を明示できる。在庫と広告費控除前の限界利益率を指定すると拡販候補の判定に反映する。設定変更なし。",
    inputSchema:z.object({
      period,view:z.enum(["item_report","keyword_report"]).default("item_report"),rules:rules.optional(),...page,
      attributionHours:z.union([z.literal(12),z.literal(720)]).optional(),
      evidence:z.array(z.strictObject({
        productId:z.string().trim().min(1).max(200),
        availableUnits:z.number().int().nonnegative().nullable(),
        marginPercent:z.number().max(100).nullable()
      })).max(2000).optional()
    }),annotations
  }, async a=>respond(c=>queryCandidates(c,a)));
  for(const [name,view] of [["rpp_get_item_performance","item_report"],["rpp_get_keyword_performance","keyword_report"]] as const){
    server.registerTool(name,{description:"保存済みの完全一致期間の広告実績を分割取得。未取得期間の推計はしない。読み取り専用。",inputSchema:z.object({period,...page}),annotations},
      async a=>respond(c=>querySnapshot(c,{...a,view})));
  }
  for(const [name,view] of [["rpp_get_item_settings","items"],["rpp_get_keyword_settings","keywords"],["rpp_get_exclusions","exclusions"]] as const){
    server.registerTool(name,{description:"最後に取得した設定スナップショットを分割参照。現在の楽天設定とは限らない。読み取り専用。",inputSchema:z.object(page),annotations},
      async a=>respond(c=>querySettings(c,view,a.offset,a.limit)));
  }
}
