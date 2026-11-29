import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  ATTRIBUTION_CHOICES,
  CANONICAL_FIELDS,
  FORMAT_VALUES,
  GROUP_BY_VALUES,
  MAX_CSV_CHARS,
  analyzeRppCsv
} from "./analyze.js";

export const RPP_SERVICE_VERSION = "0.1.0";

/** Every tool registered by registerRppTools. All are local and read-only. */
export const RPP_TOOL_NAMES = ["rpp_capabilities", "rpp_csv_analyze"] as const;

/**
 * Write operations that are intentionally NOT implemented. They stay pending
 * until an official, documented RMS API is verified. No tool by these names
 * is registered.
 */
export const RPP_PLANNED_WRITE_TOOLS = [
  "rpp_set_campaign_budget",
  "rpp_set_cpc_bid",
  "rpp_set_item_enabled"
] as const;

const OFFICIAL_DOC_NOTE =
  "RMS WEB SERVICE のAPI仕様は RMS ログイン後の https://webservice.rms.rakuten.co.jp/merchant-portal/ " +
  "(店舗様向けAPI一覧) にあり、未ログインでは確認できませんでした。RPP向け公式APIの有無は未確認です。";

export function rppCapabilitiesPayload() {
  const unverified = "unverified";
  return {
    ok: true,
    module: "rpp",
    version: RPP_SERVICE_VERSION,
    phase: "1-read-only-analysis",
    rakutenApiCalled: false,
    writesEnabled: false,
    documentation: {
      note: OFFICIAL_DOC_NOTE,
      portal: "https://webservice.rms.rakuten.co.jp/merchant-portal/",
      repoDoc: "docs/rpp-advertising.md"
    },
    capabilities: [
      {
        feature: "campaign budget (read/write)",
        officialPublicApi: unverified,
        inThisCodebase: false,
        status: "not implemented"
      },
      {
        feature: "campaign / item / keyword reports",
        officialPublicApi: unverified,
        inThisCodebase: false,
        status: "implemented via user-provided CSV (rpp_csv_analyze)"
      },
      {
        feature: "CPC bid (read/write)",
        officialPublicApi: unverified,
        inThisCodebase: false,
        status: "not implemented"
      },
      {
        feature: "item access / CVR",
        officialPublicApi: unverified,
        inThisCodebase: "partial: existing rms_* sales tools are not ad-level",
        status: "CSV columns itemViews / orders / clicks"
      },
      {
        feature: "ad enable / disable",
        officialPublicApi: unverified,
        inThisCodebase: false,
        status: "not implemented"
      }
    ],
    csvColumns: [...CANONICAL_FIELDS],
    nativeReportFormat: {
      autoDetected: true,
      source:
        "ユーザー提供の実レポートのスキーマ（RMSのRPP CSV。CP932→Unicode変換は呼び出し側）。公式APIではない",
      reports: ["商品別 (item)", "キーワード別 (keyword)"],
      groupBy: ["item", "keyword", "item_keyword", "(campaign: generic only)"],
      attributionWindows: { default: 720, choices: ["720", "12", "both"] },
      cpcConcepts: {
        configuredCpc: "商品CPC / キーワードCPC（空欄=値なし。0ではない）",
        suggestedCpc: "目安CPC（提示値。設定値ではない）",
        bidUnitPrice: "入札単価（意味未確認。設定値とは見なさない）",
        observedAvgCpc: "実績額/クリック数の計算値"
      },
      neverSummed:
        "商品別とキーワード別の値は合算しない（商品別にキーワード経由の成績が含まれる）"
    },
    plannedWriteToolsPendingApiVerification: [...RPP_PLANNED_WRITE_TOOLS]
  };
}

/**
 * Partial, strict mapping: every standard key is optional, unknown keys are
 * rejected, values are trimmed non-empty header names (max 200 chars).
 * (z.record with an enum key would make all keys required in the published
 * JSON Schema, so an explicit object is used.)
 */
const headerName = z.string().trim().min(1).max(200);
export const columnMapSchema = z.strictObject(
  Object.fromEntries(
    CANONICAL_FIELDS.map((f) => [f, headerName.optional()])
  ) as Record<(typeof CANONICAL_FIELDS)[number], z.ZodOptional<typeof headerName>>
);

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false
};

const asText = (value: unknown, isError = false) => ({
  ...(isError ? { isError: true as const } : {}),
  content: [
    { type: "text" as const, text: JSON.stringify(value, null, 2) }
  ]
});

export function registerRppTools(server: McpServer): void {
  server.registerTool(
    "rpp_capabilities",
    {
      description:
        "RPP広告ツールの対応状況を返す（公式API確認状況、CSV列定義、未実装の書き込みツール）。" +
        "ローカル情報のみ。楽天APIは呼び出さない。読み取り専用。",
      inputSchema: z.object({}),
      annotations: readOnlyAnnotations
    },
    async () => asText(rppCapabilitiesPayload())
  );

  server.registerTool(
    "rpp_csv_analyze",
    {
      description:
        "ユーザーが渡したRPPレポートCSVをローカルで集計する。楽天RMSが出力する商品別/キーワード別レポート" +
        "（前置き6行・日本語ヘッダー）を自動検出し、売上集計窓（既定720時間/12時間/両方）、" +
        "商品×キーワード（item_keyword）、期間の出典、重複・混在レポートの検出を行う。" +
        "平均CPC・CVR・ROAS・フラグを返す（空欄は0ではなくnull）。設定CPC・目安CPC・入札単価・観測CPCは別物として扱い、推定しない。" +
        "商品別とキーワード別の値は合算しない。汎用CSVはcolumnMapで列名を対応付ける（標準名: " +
        CANONICAL_FIELDS.join(", ") +
        "）。楽天APIは呼び出さず、入札・予算・ON/OFFは変更しない。読み取り専用。",
      inputSchema: z.object({
        csvText: z
          .string()
          .min(1)
          .max(MAX_CSV_CHARS)
          .describe(
            "CSV本文（Unicodeテキスト）。楽天RPPレポートはCP932のZIPなので、呼び出し側でUnicodeに変換して貼り付ける。" +
              "RPP標準形式は先頭の前置き6行付きのまま渡せる（ヘッダー行を自動検出）。汎用CSVは1行目がヘッダー。"
          ),
        groupBy: z
          .enum(GROUP_BY_VALUES)
          .describe(
            "集計単位: campaign / item / keyword / item_keyword（商品×キーワードの組）。" +
              "RPP標準形式では item（商品別・キーワード別レポート）、keyword と item_keyword（キーワード別レポートのみ）が使える"
          ),
        format: z
          .enum(FORMAT_VALUES)
          .default("auto")
          .describe(
            "auto: RPP標準形式を自動検出し、無ければ汎用CSV。generic: 汎用CSVとして強制（columnMap有効）。rpp_native: RPP標準形式を必須にする"
          ),
        attributionWindow: z
          .enum(ATTRIBUTION_CHOICES)
          .default("720")
          .describe(
            "RPP標準形式の売上集計窓（時間）。既定は720。12または720、both=720を主・12を副として併記。窓をまたいで合算しない"
          ),
        columnMap: columnMapSchema
          .optional()
          .describe(
            "汎用CSV用。標準名 -> CSVヘッダー名 の対応。必要なキーだけ指定でき、省略したキーは標準名と同じ列名を探す。" +
              "未知のキーはエラー。例: {\"keyword\":\"検索ワード\",\"clicks\":\"クリック\",\"cost\":\"費用\"}"
          ),
        targetRoasPercent: z
          .number()
          .positive()
          .optional()
          .describe(
            "目標ROAS（%、売上/費用×100）。未指定ならLOW_ROAS等は判定しない"
          ),
        minClicks: z.number().int().min(0).default(20),
        wasteCostThreshold: z
          .number()
          .min(0)
          .default(1000)
          .describe("注文0でこの費用(円)以上ならNO_CONVERSION_WASTE"),
        minOrdersForScale: z.number().int().min(1).default(3),
        limit: z.number().int().min(1).max(500).default(50)
      }),
      annotations: readOnlyAnnotations
    },
    async (args) => {
      const result = analyzeRppCsv({
        csvText: args.csvText,
        groupBy: args.groupBy,
        format: args.format,
        attributionWindow: args.attributionWindow,
        columnMap: args.columnMap,
        targetRoasPercent: args.targetRoasPercent,
        minClicks: args.minClicks,
        wasteCostThreshold: args.wasteCostThreshold,
        minOrdersForScale: args.minOrdersForScale,
        limit: args.limit
      });
      return asText(result, !result.ok);
    }
  );
}
