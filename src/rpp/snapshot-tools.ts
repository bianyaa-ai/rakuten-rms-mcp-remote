import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { snapshotConfig,dataStatus,querySnapshot,querySettings,queryCandidates,queryMorningSummary } from "./snapshot-access.js";
import { budgetWorkerStatus } from "./budget-bridge.js";
import { candidateDefaults } from "./snapshot-candidates.js";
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
export const SNAPSHOT_TOOL_NAMES=["rpp_data_status","rpp_get_summary","rpp_get_item_performance",
  "rpp_get_keyword_performance","rpp_get_item_settings","rpp_get_keyword_settings","rpp_get_exclusions","rpp_get_candidates","rpp_get_morning_summary"] as const;
export function registerSnapshotTools(server:McpServer){
  server.registerTool("rpp_data_status",{description:"保存済みRPPの取得日時・対象期間・鮮度・欠損と予算Workerの最終ポーリング。楽天から再取得しない。",inputSchema:z.object({}),annotations},
    async()=>respond(async c=>({...await dataStatus(c),budgetWorker:budgetWorkerStatus()})));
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
    description:"Saved RPP performance, 720-hour attribution. Product and keyword candidates are separate. Review stock, margin and merchandising before action.",
    inputSchema:z.object({period,view:z.enum(["item_report","keyword_report"]).default("item_report"),rules:rules.optional(),...page}),annotations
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
