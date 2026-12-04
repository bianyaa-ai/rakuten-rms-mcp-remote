import { adviseRpp, inventoryEvidenceSchema } from "./advice.js";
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
import { compareRppReports } from "./compare.js";
import { readbackCheck, verifySettingsReadback } from "./readback.js";
import { reconcileSettings } from "./settings.js";
import { draftChangeCsv } from "./csvdraft.js";
import { MAX_OPERATIONS, cpcBoundsSchema, operationSchema, previewChanges } from "./preview.js";

export const RPP_SERVICE_VERSION = "0.1.0";

/** Every tool registered by registerRppTools. All are local and read-only. */
export const RPP_TOOL_NAMES = [
  "rpp_capabilities",
  "rpp_csv_analyze",
  "rpp_report_compare",
  "rpp_advertising_advice",
  "rpp_settings_reconcile",
  "rpp_verify_readback",
  "rpp_change_preview",
  "rpp_change_csv_draft"
] as const;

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
        status: "separate opt-in browser tools: rms_get_rpp_budget / rms_set_rpp_budget; live verification pending"
      },
      {
        feature: "campaign / item / keyword reports",
        officialPublicApi: unverified,
        inThisCodebase: false,
        status: "implemented via user-provided CSV (rpp_csv_analyze, rpp_report_compare)"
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
    settingsReconcile: {
      tools: ["rpp_settings_reconcile", "rpp_change_preview", "rpp_change_csv_draft"],
      csvDraft: "rpp_change_csv_draft: 公式マニュアルを参照した NON-VERIFIED の候補CSV（n/u/d）。未検証・アップロード可能とは主張しない。曖昧な操作は全体をfail closed",
      inputs: "現在設定CSV3種（商品設定・キーワード設定・除外リスト。CP932→Unicode変換は呼び出し側）",
      sourceOfTruth: "現在設定CSV。レポートの入札単価・観測CPC・目安CPCは設定値ではない",
      cpcBounds: "呼び出し側が明示した場合のみ検査。公式マニュアルの最低値・商品CPCとの関係は自動適用せず、観測値から範囲を推測しない",
      uploadFile: null,
      uploadTemplate: "unconfirmed（公式マニュアルで列・制御値を確認済み。生成候補の受理・反映は未検証）"
    },
    officialApiStatus: {
      rmsWebServiceAdvertisingApi: false,
      note:
        "RMS WEB SERVICE 加盟店向けFAQ Q-6/Q-7（ユーザー提供のスクリーンショット。ログイン制限のためこちらで独立に再確認はしていない）に、広告・R-Karte APIは提供していないとある",
      source: "https://webservice.rms.rakuten.co.jp/merchant-portal/view/ja/merchant-portal/inquiry_list#q-1-6"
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

const settingsCsv = (what: string) =>
  z
    .string()
    .min(1)
    .max(MAX_CSV_CHARS)
    .describe(`${what}（Unicodeテキスト。CP932は呼び出し側で変換済みであること）`);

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
  server.registerTool(
    "rpp_report_compare",
    {
      description:
        "同種の楽天RPPレポート2本を比較し、同日数かつ重複のない期間のCPC・CVR・ROASなどを集計します。" +
        "商品別とキーワード別は別々に実行してください。720時間の売上帰属が満了する前の出力では改善候補フラグを保留します。" +
        "片方に行がない商品・キーワードは欠測として扱います。CSVはUnicodeで渡してください。読み取り専用。",
      inputSchema: z.object({
        currentCsv: settingsCsv("今回の実績CSV"),
        previousCsv: settingsCsv("前回の実績CSV"),
        groupBy: z.enum(["item", "keyword", "item_keyword"]),
        targetRoasPercent: z.number().positive().optional(),
        minClicks: z.number().int().min(0).default(20),
        wasteCostThreshold: z.number().min(0).default(1000),
        minOrdersForScale: z.number().int().min(1).default(3),
        limit: z.number().int().min(1).max(500).default(50)
      }),
      annotations: readOnlyAnnotations
    },
    async (args) => {
      const result = compareRppReports(args);
      return asText(result, !result.ok);
    }
  );

  server.registerTool(
    "rpp_advertising_advice",
    {
      description: "商品別RPPレポートと、RMSで取得した商品別の販売可能在庫・販売数量を商品管理番号で結合し、広告改善候補を返します。読み取り専用。",
      inputSchema: z.object({
        csvText: settingsCsv("商品別RPPレポートCSV"),
        inventory: z.array(inventoryEvidenceSchema).max(2000),
        targetRoasPercent: z.number().positive(),
        minimumStockDays: z.number().positive().default(7),
        limit: z.number().int().min(1).max(500).default(50)
      }),
      annotations: readOnlyAnnotations
    },
    async (args) => {
      const result = adviseRpp(args);
      return asText(result, !result.ok);
    }
  );

  server.registerTool(
    "rpp_settings_reconcile",
    {
      description:
        "RMSからダウンロードした現在のRPP設定CSV3種（商品設定・手動キーワード設定・除外リスト）を突き合わせて検証する。" +
        "商品管理番号と商品×キーワードを完全一致で結合し、登録CPCと空欄（値なし。0ではない）、除外状態（Yes/Noと除外リストの照合）、" +
        "重複・食い違いID、除外商品のCPC、商品CPCの不一致を報告する。任意で商品別/キーワード別レポート（RPP標準形式）を渡すと" +
        "過去実績と結合する（レポートに行がない＝成績0ではない。historical-only/current-onlyを区別。両レポートは合算しない）。" +
        "現在設定CSVが設定値の唯一の根拠で、レポートの入札単価・観測CPC・目安CPCは設定値として使わない。" +
        "楽天APIは呼び出さず、何も変更しない。読み取り専用。",
      inputSchema: z.object({
        itemSettingsCsv: settingsCsv(
          "商品設定CSV。ヘッダー: コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,除外登録済み商品"
        ),
        keywordSettingsCsv: settingsCsv(
          "手動キーワード設定CSV。ヘッダー: コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,キーワード,キーワードCPC,目安CPC"
        ),
        exclusionListCsv: settingsCsv("除外リストCSV。ヘッダー: コントロールカラム,商品管理番号"),
        itemReportCsv: z.string().min(1).max(MAX_CSV_CHARS).optional().describe("任意: 商品別レポート（RPP標準形式）"),
        keywordReportCsv: z.string().min(1).max(MAX_CSV_CHARS).optional().describe("任意: キーワード別レポート（RPP標準形式）"),
        attributionWindow: z
          .enum(ATTRIBUTION_CHOICES)
          .default("720")
          .describe("レポート結合時の売上集計窓。既定720"),
        limit: z.number().int().min(1).max(1000).default(100).describe("商品・キーワードそれぞれの返却上限"),
        onlyWithIssues: z.boolean().default(false).describe("true: 指摘のある行だけ返す（件数はsummaryに全件分）")
      }),
      annotations: readOnlyAnnotations
    },
    async (args) => {
      const result = reconcileSettings(args);
      return asText(result, !result.ok);
    }
  );

  server.registerTool(
    "rpp_verify_readback",
    {
      description:
        "適用後に対象店舗から取得した全件CSV3種を使い、商品・キーワードCPC、キーワード行の削除、除外登録・解除の期待値を照合します。読み取り専用。",
      inputSchema: z.object({
        itemSettingsCsv: settingsCsv("反映後の商品設定全件CSV"),
        keywordSettingsCsv: settingsCsv("反映後のキーワード設定全件CSV"),
        exclusionListCsv: settingsCsv("反映後の除外商品全件CSV"),
        checks: z.array(readbackCheck).min(1).max(MAX_OPERATIONS)
      }),
      annotations: readOnlyAnnotations
    },
    async (args) => {
      const result = verifySettingsReadback(args);
      return asText(result, !result.ok);
    }
  );

  server.registerTool(
    "rpp_change_preview",
    {
      description:
        "RPP設定の変更案をプレビューする（適用はしない）。現在設定CSV3種と、明示的な変更操作（set_item_cpc / clear_item_cpc / " +
        "set_keyword_cpc / clear_keyword_cpc / add_manual_keyword / remove_manual_keyword / register_exclusion / remove_exclusion）を受け取り、" +
        "各操作に現在値の想定値を要求して現在値と照合し、重複・競合・不明な商品ID・存在しないキーワード行・変更なし(noop)を検出して " +
        "現在値と提案値を並べて返す。除外登録/解除はCPC空欄化やキーワード行削除とは別操作。CPCの範囲は cpcBounds で明示した場合のみ検査し、" +
        "観測値から公式の制約を推測しない。アップロード用ファイルとn/u/d等の制御値の生成は別ツールとし、" +
        "構造化した下書き行と『未確認事項リスト』を返す。楽天APIを呼ばず、何も変更しない。読み取り専用。",
      inputSchema: z.object({
        itemSettingsCsv: settingsCsv("現在の商品設定CSV"),
        keywordSettingsCsv: settingsCsv("現在の手動キーワード設定CSV"),
        exclusionListCsv: settingsCsv("現在の除外リストCSV"),
        proposedOperations: z.array(operationSchema).min(1).max(MAX_OPERATIONS),
        cpcBounds: cpcBoundsSchema
          .optional()
          .describe("任意: 呼び出し側が明示するCPCの下限/上限。公式の制約ではない。未指定なら範囲検査なし（警告）")
      }),
      annotations: readOnlyAnnotations
    },
    async (args) => {
      const result = previewChanges(args);
      return asText(result, !result.ok);
    }
  );
  server.registerTool(
    "rpp_change_csv_draft",
    {
      description:
        "【未検証の候補】rpp_change_preview と同じ入力（現在設定CSV3種＋明示的な変更操作）を受け取り、検証をやり直したうえで、" +
        "公式マニュアルを参照した候補CSV文字列（商品CPC: コントロールカラム,商品管理番号,商品CPC / キーワード: ...,キーワード,キーワードCPC / 除外: コントロールカラム,商品管理番号。" +
        "n=新規 u=更新 d=削除、除外はn=除外 d=解除）を操作種別ごとに別CSVで返す。現行画面で候補CSVの受理・反映は未検証。" +
        "生成するのは現在値が登録済みの商品/キーワードCPC更新(u)、キーワード新規(n)、除外登録(n)/解除(d)のみ。" +
        "キーワード削除・商品CPC削除（キーワード連動削除の可能性）・CPC空欄の意味が不明な操作・cpcBoundsのmin/max未指定のCPC変更は、" +
        "どれか1つでもあれば全体を生成せず理由を明示する（黙って落とさない）。数式/制御文字を含むセルは拒否。CP932変換の可否と往復検証を返す。" +
        "楽天APIを呼ばず、アップロードも広告設定の変更もしない。読み取り専用。",
      inputSchema: z.object({
        itemSettingsCsv: settingsCsv("現在の商品設定CSV"),
        keywordSettingsCsv: settingsCsv("現在の手動キーワード設定CSV"),
        exclusionListCsv: settingsCsv("現在の除外リストCSV"),
        proposedOperations: z.array(operationSchema).min(1).max(MAX_OPERATIONS),
        cpcBounds: cpcBoundsSchema
          .optional()
          .describe("CPC変更には min と max の両方が必要。呼び出し側の指定であり公式の制約ではない")
      }),
      annotations: readOnlyAnnotations
    },
    async (args) => {
      const result = draftChangeCsv(args);
      return asText(result, !result.ok);
    }
  );
}
