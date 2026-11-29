import * as z from "zod/v4";
import {
  cpcEquals,
  describeCpc,
  kwKey,
  loadCurrentSettings,
  type CpcState,
  type CurrentSettings,
  type SettingsTexts
} from "./settings.js";

/**
 * Change PREVIEW for RPP settings. Evaluates explicit proposed operations
 * against the CURRENT settings CSVs and returns current-vs-proposed plus
 * structured draft rows. It never writes anything, never creates an
 * upload-ready file and never emits n/u/d (or any other) control values: the
 * official RMS upload format has not been confirmed.
 */

export const MAX_OPERATIONS = 200;

const productId = z.string().min(1).max(200).describe("商品管理番号（完全一致。前後の空白は不可）");
const keyword = z.string().min(1).max(200).describe("キーワード（完全一致。前後の空白は不可）");
const expectedCpc = z
  .number()
  .finite()
  .nullable()
  .describe("変更前に想定する現在の設定値。null＝現在CSVが空欄（値なし）。0とは別");
const proposedCpc = z.number().finite().gt(0).describe("提案するCPC（円）。0より大きい値（範囲の上限・下限は cpcBounds で明示）");

export const operationSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set_item_cpc"), productId, expectedCurrentCpc: expectedCpc, proposedCpc }),
  z.strictObject({ op: z.literal("clear_item_cpc"), productId, expectedCurrentCpc: z.number().finite() }),
  z.strictObject({ op: z.literal("set_keyword_cpc"), productId, keyword, expectedCurrentCpc: expectedCpc, proposedCpc }),
  z.strictObject({ op: z.literal("clear_keyword_cpc"), productId, keyword, expectedCurrentCpc: z.number().finite() }),
  z.strictObject({
    op: z.literal("add_manual_keyword"),
    productId,
    keyword,
    proposedCpc: proposedCpc.nullable().describe("null＝キーワードCPC空欄の行を追加")
  }),
  z.strictObject({ op: z.literal("remove_manual_keyword"), productId, keyword, expectedCurrentCpc: expectedCpc }),
  z.strictObject({ op: z.literal("register_exclusion"), productId, expectedCurrentlyExcluded: z.boolean() }),
  z.strictObject({ op: z.literal("remove_exclusion"), productId, expectedCurrentlyExcluded: z.boolean() })
]);
export type Operation = z.infer<typeof operationSchema>;

export const cpcBoundsSchema = z
  .strictObject({
    min: z.number().finite().optional(),
    max: z.number().finite().optional()
  })
  .refine((b) => b.min === undefined || b.max === undefined || b.min <= b.max, "min は max 以下");
export type CpcBounds = z.infer<typeof cpcBoundsSchema>;

type Status = "ready" | "noop" | "blocked";
export interface OpIssue {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
}

const MISSING_TEMPLATE_CONFIRMATION = [
  "RMSの公式アップロード用CSVのサンプル、または画面上の公式手順（コントロールカラムの値と意味）",
  "公式のCPC設定範囲（上限・下限）。観測値（商品CPC 20〜24、キーワードCPC 40〜71）は制約として扱わない",
  "CPCを空欄にしたときの意味（削除なのか既定値に戻るのか、あるいは無効か）",
  "キーワード行の追加・削除をアップロードCSVでどう表すか",
  "除外登録・除外解除をアップロードCSVでどう表すか（除外リストの行追加・削除か、別の方法か）",
  "第三者情報にある n/u/d 等の制御値は公式未確認のため、このツールは出力しない"
];

const currentCpcValue = (c: CpcState): number | null => (c.status === "registered" ? c.value : null);

export function previewChanges(opts: SettingsTexts & { proposedOperations: Operation[]; cpcBounds?: CpcBounds }) {
  const base = {
    readOnly: true as const,
    rakutenApiCalled: false as const,
    mutation: false as const,
    uploadFile: null,
    uploadTemplate: { status: "unconfirmed" as const, missingTemplateConfirmation: MISSING_TEMPLATE_CONFIRMATION }
  };
  const loaded = loadCurrentSettings(opts);
  if (!loaded.ok) return { ok: false as const, ...base, errors: loaded.errors };
  const cur: CurrentSettings = loaded.data;
  const bounds = opts.cpcBounds;
  const boundsSupplied = !!bounds && (bounds.min !== undefined || bounds.max !== undefined);

  interface Result {
    index: number;
    op: Operation["op"];
    productId: string;
    keyword?: string;
    target: string;
    status: Status;
    change: string;
    current: Record<string, unknown> | null;
    proposed: Record<string, unknown> | null;
    issues: OpIssue[];
    sourceOp: Operation;
  }

  const results: Result[] = opts.proposedOperations.map((o, index) => {
    const issues: OpIssue[] = [];
    const block = (code: string, message: string) => issues.push({ code, severity: "error", message });
    const warn = (code: string, message: string) => issues.push({ code, severity: "warning", message });
    const isKw = "keyword" in o;
    const target =
      o.op === "set_item_cpc" || o.op === "clear_item_cpc"
        ? `itemCpc:${o.productId}`
        : isKw
          ? `kwRow:${kwKey(o.productId, o.keyword)}`
          : `excl:${o.productId}`;
    const r: Result = {
      index,
      op: o.op,
      productId: o.productId,
      ...(isKw ? { keyword: o.keyword } : {}),
      target,
      status: "ready",
      change: o.op,
      current: null,
      proposed: null,
      issues,
      sourceOp: o
    };
    const finish = (noop = false): Result => {
      r.status = issues.some((i) => i.severity === "error") ? "blocked" : noop ? "noop" : "ready";
      return r;
    };

    if (o.productId !== o.productId.trim()) block("INPUT_HAS_SURROUNDING_WHITESPACE", "商品管理番号の前後に空白があります。完全一致のみ扱います");
    if (isKw && o.keyword !== o.keyword.trim()) block("INPUT_HAS_SURROUNDING_WHITESPACE", "キーワードの前後に空白があります。完全一致のみ扱います");
    const item = cur.items.get(o.productId);
    if (!item) {
      block("UNKNOWN_PRODUCT_ID", `商品管理番号 "${o.productId}" は現在の商品設定CSVにありません（商品は作成しません）`);
      return finish();
    }
    if (item.ambiguous) {
      block("AMBIGUOUS_CURRENT_ID", `商品管理番号 "${o.productId}" は現在CSVで重複・食い違いがあり曖昧です`);
      return finish();
    }
    if (item.exclusionStatus === "excluded" && o.op !== "register_exclusion" && o.op !== "remove_exclusion")
      warn("TARGET_ITEM_EXCLUDED", "この商品は現在除外されています");
    if (item.exclusionStatus === "conflict" && o.op !== "register_exclusion" && o.op !== "remove_exclusion")
      warn("EXCLUSION_STATE_CONFLICT", "除外リストとYes/Noフラグが食い違っています");

    const checkProposed = (v: number) => {
      if (bounds?.min !== undefined && v < bounds.min) block("CPC_OUT_OF_BOUNDS", `提案CPC ${v} は指定の下限 ${bounds.min} 未満です`);
      if (bounds?.max !== undefined && v > bounds.max) block("CPC_OUT_OF_BOUNDS", `提案CPC ${v} は指定の上限 ${bounds.max} を超えています`);
      if (!Number.isInteger(v)) warn("NON_INTEGER_CPC", `提案CPC ${v} は整数ではありません（公式の刻みは未確認）`);
    };
    const checkExpected = (state: CpcState, expected: number | null, what: string) => {
      if (state.status === "invalid") {
        block("CURRENT_CPC_INVALID", `現在の${what}が数値ではありません（"${state.raw}"）`);
        return false;
      }
      if (currentCpcValue(state) !== expected) {
        block("STALE_EXPECTED_VALUE", `想定した現在の${what}（${expected ?? "空欄"}）が現在CSV（${describeCpc(state)}）と一致しません`);
        return false;
      }
      return true;
    };

    // ---- exclusion operations (distinct from CPC / keyword rows)
    if (o.op === "register_exclusion" || o.op === "remove_exclusion") {
      const st = item.exclusionStatus;
      r.current = { excluded: st === "excluded" ? true : st === "not_excluded" ? false : null, status: st, flag: item.exclusionFlag, listedInExclusionList: item.listedInExclusionList };
      const register = o.op === "register_exclusion";
      r.proposed = { excluded: register };
      if (st === "conflict" || st === "unknown") {
        block("EXCLUSION_STATE_NOT_CONFIRMED", `現在の除外状態が確定できません（${st}）`);
        return finish();
      }
      const isExcluded = st === "excluded";
      if (isExcluded !== o.expectedCurrentlyExcluded) {
        block("STALE_EXPECTED_VALUE", `想定した除外状態（${o.expectedCurrentlyExcluded}）が現在CSV（${isExcluded}）と一致しません`);
        return finish();
      }
      if (register) {
        if (item.itemCpc.status === "registered" || item.keywordRowCount > 0)
          warn("EXCLUSION_DOES_NOT_REMOVE_CPC", "除外登録は商品CPC・キーワード行を削除しません（別の操作として扱います）");
      } else {
        warn("REMOVAL_DOES_NOT_RESTORE_CPC", "除外解除はCPCやキーワード行を変更しません。解除後のCPCの扱いは公式未確認です");
      }
      return finish(isExcluded === register);
    }

    // ---- item CPC
    if (o.op === "set_item_cpc" || o.op === "clear_item_cpc") {
      r.current = { itemCpc: item.itemCpc };
      if (item.cpcSourcesDisagree) block("CURRENT_SOURCES_DISAGREE", "商品設定CSVとキーワード設定CSVの商品CPCが一致しないため、現在値を確定できません");
      const ok = checkExpected(item.itemCpc, o.expectedCurrentCpc, "商品CPC");
      if (o.op === "clear_item_cpc") {
        r.proposed = { itemCpc: { status: "not_registered_or_default", value: null } };
        warn("CLEAR_SEMANTICS_UNVERIFIED", "CPC空欄化が『削除』『既定値に戻す』のどれになるかは公式未確認です");
        return finish();
      }
      r.proposed = { itemCpc: { status: "registered", value: o.proposedCpc } };
      const same = ok && item.itemCpc.status === "registered" && item.itemCpc.value === o.proposedCpc;
      if (!same) checkProposed(o.proposedCpc);
      return finish(same);
    }

    // ---- keyword rows
    const kw = cur.keywords.get(kwKey(o.productId, (o as { keyword: string }).keyword));
    const kword = (o as { keyword: string }).keyword;
    if (kw?.ambiguous) {
      block("AMBIGUOUS_CURRENT_ID", `商品 "${o.productId}" × キーワード "${kword}" は現在CSVで重複・食い違いがあり曖昧です`);
      return finish();
    }
    if (o.op === "add_manual_keyword") {
      r.proposed = { keywordRow: { exists: true, keywordCpc: o.proposedCpc === null ? { status: "not_registered_or_default", value: null } : { status: "registered", value: o.proposedCpc } } };
      if (kw) {
        r.current = { keywordRow: { exists: true, keywordCpc: kw.keywordCpc } };
        if (currentCpcValue(kw.keywordCpc) === o.proposedCpc && kw.keywordCpc.status !== "invalid") return finish(true);
        block("KEYWORD_ROW_ALREADY_EXISTS", "同じ商品×キーワードの行が既にあり、CPCが異なります（上書きは set_keyword_cpc を使用）");
        return finish();
      }
      r.current = { keywordRow: { exists: false } };
      if (o.proposedCpc !== null) checkProposed(o.proposedCpc);
      return finish();
    }
    if (!kw) {
      block("KEYWORD_ROW_NOT_FOUND", `商品 "${o.productId}" × キーワード "${kword}" は現在のキーワード設定CSVにありません（行は作成しません。作成は add_manual_keyword）`);
      r.current = { keywordRow: { exists: false } };
      return finish();
    }
    r.current = { keywordRow: { exists: true, keywordCpc: kw.keywordCpc } };
    if (o.op === "remove_manual_keyword") {
      checkExpected(kw.keywordCpc, o.expectedCurrentCpc, "キーワードCPC");
      r.proposed = { keywordRow: { exists: false } };
      warn("REMOVE_SEMANTICS_UNVERIFIED", "キーワード行の削除をアップロードCSVでどう表すかは公式未確認です");
      return finish();
    }
    const ok = checkExpected(kw.keywordCpc, o.expectedCurrentCpc, "キーワードCPC");
    if (o.op === "clear_keyword_cpc") {
      r.proposed = { keywordRow: { exists: true, keywordCpc: { status: "not_registered_or_default", value: null } } };
      warn("CLEAR_SEMANTICS_UNVERIFIED", "CPC空欄化が『削除』『既定値に戻す』のどれになるかは公式未確認です（キーワード行の削除とは別）");
      return finish();
    }
    r.proposed = { keywordRow: { exists: true, keywordCpc: { status: "registered", value: o.proposedCpc } } };
    const same = ok && kw.keywordCpc.status === "registered" && kw.keywordCpc.value === o.proposedCpc;
    if (!same) checkProposed(o.proposedCpc);
    return finish(same);
  });

  // ---- batch-level duplicate / conflict detection by target
  const byTarget = new Map<string, Result[]>();
  for (const r of results) byTarget.set(r.target, [...(byTarget.get(r.target) ?? []), r]);
  for (const group of byTarget.values()) {
    if (group.length < 2) continue;
    const identical = new Set(group.map((g) => JSON.stringify(g.sourceOp))).size === 1;
    for (const r of group) {
      r.issues.push({
        code: identical ? "DUPLICATE_OPERATION" : "CONFLICTING_OPERATIONS",
        severity: "error",
        message: `同じ対象への操作が ${group.length} 件あります（${identical ? "完全に同一" : "内容が異なる"}）。操作番号: ${group.map((g) => g.index).join(", ")}`
      });
      r.status = "blocked";
    }
  }

  const blocked = results.filter((r) => r.status === "blocked");
  const ready = results.filter((r) => r.status === "ready");
  const noop = results.filter((r) => r.status === "noop");
  const allValid = blocked.length === 0;
  const warnings: OpIssue[] = [];
  if (!boundsSupplied)
    warnings.push({
      code: "NO_CPC_BOUNDS_SUPPLIED",
      severity: "warning",
      message: "cpcBounds が未指定です。CPCの公式な上限・下限は未確認のため範囲検査は行っていません（観測値から範囲を推測しません）"
    });

  const rowType = (op: Operation["op"]) =>
    op === "register_exclusion" || op === "remove_exclusion" ? "exclusion_list" : op.includes("keyword") ? "manual_keyword" : "item_settings";

  const strip = ({ sourceOp: _s, target: _t, ...rest }: Result) => rest;
  return {
    ok: true as const,
    ...base,
    allValid,
    summary: { operations: results.length, ready: ready.length, noop: noop.length, blocked: blocked.length },
    cpcBounds: { supplied: boundsSupplied, min: bounds?.min ?? null, max: bounds?.max ?? null, note: "呼び出し側が明示した値のみ。公式の制約ではない" },
    operations: results.map(strip),
    warnings,
    draftRows: allValid
      ? ready.map((r) => ({
          rowType: rowType(r.op),
          productId: r.productId,
          ...(r.keyword !== undefined ? { keyword: r.keyword } : {}),
          change: r.op,
          current: r.current,
          proposed: r.proposed,
          controlColumn: null
        }))
      : [],
    draftRowsNote: allValid
      ? "構造化された下書き。アップロード用CSVではない。controlColumn は公式確認まで null"
      : "ブロックされた操作があるため下書き行は生成しません。operations の issues を解消してください",
    notes: [
      "このツールは読み取り専用です。楽天APIを呼ばず、広告設定を変更せず、アップロード用ファイルも生成しません",
      "除外登録/解除は、CPC空欄化・キーワード行の削除とは別の操作です",
      "存在しない商品・キーワード行を暗黙に作成・削除しません。キーワード行の追加は add_manual_keyword を明示してください"
    ]
  };
}
