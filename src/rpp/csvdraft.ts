import { parseCsvWithLines } from "./csv.js";
import { encodeCp932, cp932Available } from "./cp932.js";
import { previewChanges, type CpcBounds, type Operation } from "./preview.js";
import type { SettingsTexts } from "./settings.js";

/**
 * NON-VERIFIED candidate upload CSVs for RPP settings changes.
 *
 * The header names and the n/u/d control values come from third-party
 * articles. They have NOT been verified against the current official RMS
 * upload dialog. Nothing here uploads anything, and nothing is upload-ready.
 *
 * Validation is re-run from the supplied current CSV snapshots (a
 * user-supplied preview is never trusted). Generation is all-or-nothing: if
 * any requested operation is blocked or unsupported, NO CSV is produced and
 * every operation gets an explicit disposition, so nothing is silently
 * omitted.
 */

export const DRAFT_SOURCES = [
  "https://rakurip.com/ec/rakuten-rpp-shouhin-cpc/",
  "https://proteinum.co.jp/blog/rakuten-rppsetting/",
  "https://rakurip.com/ec/rpp-shinshohin-jogai/"
] as const;

export const DRAFT_HEADERS = {
  itemCpc: ["コントロールカラム", "商品管理番号", "商品CPC"],
  keyword: ["コントロールカラム", "商品管理番号", "キーワード", "キーワードCPC"],
  exclusion: ["コントロールカラム", "商品管理番号"]
} as const;

type Csvs = keyof typeof DRAFT_HEADERS;
type Disposition = {
  index: number;
  op: Operation["op"];
  productId: string;
  keyword?: string;
  status: "included" | "noop" | "blocked" | "unsupported";
  reasons: { code: string; message: string }[];
  csv?: Csvs;
  row?: string[];
};

const NOTES = {
  clear_item_cpc: "商品CPCの削除（d）は、キーワード設定が連動して削除される可能性があり、公式未確認のため生成しません",
  clear_keyword_cpc: "CPC空欄化の意味（削除/既定値/無効）が不明のため生成しません",
  remove_manual_keyword: "キーワード削除（d）は公式未確認のため生成しません"
} as const;

/** Cells are never trusted: block formula/control injection and over-long values. */
export function unsafeCellReason(v: string): string | null {
  if (v.length === 0 || v.length > 200) return "長さが 1〜200 文字ではありません";
  if (/[\u0000-\u001f\u007f]/.test(v)) return "制御文字（改行・タブ含む）を含みます";
  if (/^[=+\-@]/.test(v)) return "先頭が = + - @ のため、表計算ソフトで数式として解釈されるおそれがあります";
  if (v !== v.trim()) return "前後に空白があります";
  return null;
}

function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
const csvLine = (cells: string[]) => cells.map(csvField).join(",");
const fmtCpc = (n: number) => (Number.isFinite(n) && /^\d+(\.\d+)?$/.test(String(n)) ? String(n) : null);

export function draftChangeCsv(
  opts: SettingsTexts & { proposedOperations: Operation[]; cpcBounds?: CpcBounds }
) {
  const base = {
    readOnly: true as const,
    rakutenApiCalled: false as const,
    mutation: false as const,
    uploadFile: null,
    status: "NON_VERIFIED_CANDIDATE" as const,
    uploadReady: false as const,
    verifiedAgainstOfficialUploadDialog: false as const,
    formatBasis: {
      sources: [...DRAFT_SOURCES],
      headers: DRAFT_HEADERS,
      controlValues: {
        item: { n: "新規", u: "更新", d: "削除（このツールは生成しない）" },
        keyword: { n: "新規", u: "更新", d: "削除（このツールは生成しない）" },
        exclusion: { n: "除外登録", d: "除外解除" }
      },
      caveat:
        "第三者記事に基づく未検証の形式。現行の公式アップロード画面で確認するまでアップロードしないこと。CPCの公式な上限・下限は未確認"
    }
  };

  const preview = previewChanges(opts);
  if (!preview.ok) return { ok: false as const, ...base, generated: false, errors: preview.errors, csv: null };

  const bounds = opts.cpcBounds;
  const boundsOk = bounds?.min !== undefined && bounds?.max !== undefined;
  const encodable = cp932Available();

  const dispositions: Disposition[] = opts.proposedOperations.map((o, index) => {
    const p = preview.operations[index];
    const d: Disposition = {
      index,
      op: o.op,
      productId: o.productId,
      ...("keyword" in o ? { keyword: o.keyword } : {}),
      status: "included",
      reasons: []
    };
    const fail = (status: "blocked" | "unsupported", code: string, message: string) => {
      d.status = status;
      d.reasons.push({ code, message });
      return d;
    };
    if (p.status === "blocked") {
      d.status = "blocked";
      d.reasons = p.issues.filter((i) => i.severity === "error").map(({ code, message }) => ({ code, message }));
      return d;
    }
    if (p.status === "noop") {
      d.status = "noop";
      d.reasons.push({ code: "NOOP", message: "現在値と同じため変更行は生成しません（要求は握りつぶしていません）" });
      return d;
    }
    if (o.op === "clear_item_cpc" || o.op === "clear_keyword_cpc" || o.op === "remove_manual_keyword")
      return fail("unsupported", "UNSUPPORTED_OPERATION", NOTES[o.op]);

    const idWhy = unsafeCellReason(o.productId);
    if (idWhy) return fail("blocked", "UNSAFE_CELL", `商品管理番号: ${idWhy}`);
    if ("keyword" in o) {
      const kwWhy = unsafeCellReason(o.keyword);
      if (kwWhy) return fail("blocked", "UNSAFE_CELL", `キーワード: ${kwWhy}`);
    }
    if (o.op === "register_exclusion" || o.op === "remove_exclusion") {
      d.csv = "exclusion";
      d.row = [o.op === "register_exclusion" ? "n" : "d", o.productId];
      return d;
    }

    // CPC-bearing operations need explicit bounds and an unambiguous current state
    if (!boundsOk)
      return fail("blocked", "CPC_BOUNDS_REQUIRED", "CPC変更の候補CSVには cpcBounds の min と max の両方の明示が必要です（公式の範囲ではなく呼び出し側の指定）");
    const cur = p.current as Record<string, any> | null;
    const proposed = o.proposedCpc;
    if (proposed === null) return fail("unsupported", "BLANK_CPC_SEMANTICS_UNKNOWN", "CPC空欄の行の追加は、空欄の意味が不明のため生成しません");
    const cpc = fmtCpc(proposed);
    if (cpc === null) return fail("blocked", "UNSAFE_CPC", "CPC値を安全な10進数に整形できません");

    if (o.op === "set_item_cpc") {
      if (cur?.itemCpc?.status !== "registered")
        return fail("unsupported", "BLANK_CPC_SEMANTICS_UNKNOWN", "現在の商品CPCが空欄です。新規(n)か更新(u)かが不明のため生成しません");
      d.csv = "itemCpc";
      d.row = ["u", o.productId, cpc];
      return d;
    }
    if (o.op === "set_keyword_cpc") {
      if (cur?.keywordRow?.keywordCpc?.status !== "registered")
        return fail("unsupported", "BLANK_CPC_SEMANTICS_UNKNOWN", "現在のキーワードCPCが空欄です。新規(n)か更新(u)かが不明のため生成しません");
      d.csv = "keyword";
      d.row = ["u", o.productId, o.keyword, cpc];
      return d;
    }
    // add_manual_keyword: the row does not exist yet (preview blocks otherwise)
    d.csv = "keyword";
    d.row = ["n", o.productId, (o as { keyword: string }).keyword, cpc];
    return d;
  });

  // encoding feasibility for every cell that would be written
  if (encodable)
    for (const d of dispositions) {
      if (d.status !== "included" || !d.row) continue;
      const e = encodeCp932(d.row.join(","));
      if (!e.ok) {
        d.status = "blocked";
        d.row = undefined;
        d.csv = undefined;
        d.reasons.push({ code: "NOT_ENCODABLE_CP932", message: `CP932で表現できない文字があります: ${e.unencodable.join(" ") || e.reason}` });
      }
    }

  const failed = dispositions.filter((d) => d.status === "blocked" || d.status === "unsupported");
  const summary = {
    operations: dispositions.length,
    included: dispositions.filter((d) => d.status === "included").length,
    noop: dispositions.filter((d) => d.status === "noop").length,
    blocked: dispositions.filter((d) => d.status === "blocked").length,
    unsupported: dispositions.filter((d) => d.status === "unsupported").length
  };
  const common = {
    ...base,
    cpcBounds: { supplied: boundsOk, min: bounds?.min ?? null, max: bounds?.max ?? null, note: "呼び出し側の指定。公式の上限・下限ではない" },
    summary,
    dispositions: dispositions.map(({ csv: _c, row: _r, ...rest }) => rest),
    previewWarnings: preview.warnings
  };
  if (failed.length > 0)
    return {
      ok: true as const,
      ...common,
      generated: false,
      failClosed: true,
      csv: null,
      notes: ["ブロックまたは未対応の操作があるため、候補CSVは1つも生成していません（一部だけ生成して要求を黙って落とすことはしません）"]
    };

  const csv: Record<Csvs, ReturnType<typeof buildCsv> | null> = { itemCpc: null, keyword: null, exclusion: null };
  for (const key of Object.keys(DRAFT_HEADERS) as Csvs[]) {
    const rows = dispositions.filter((d) => d.csv === key && d.row).map((d) => d.row!);
    if (rows.length > 0) csv[key] = buildCsv(key, rows);
  }
  return {
    ok: true as const,
    ...common,
    generated: true,
    failClosed: false,
    csv,
    notes: [
      "候補CSVは未検証です。アップロード可能とは主張しません。現行の公式アップロード画面の仕様と照合してから使ってください",
      "操作の種類ごとに別CSVです（商品CPC / キーワード / 除外リスト）",
      "このツールは楽天APIを呼ばず、アップロードも広告設定の変更も行いません"
    ]
  };
}

function buildCsv(key: Csvs, rows: string[][]) {
  const header = [...DRAFT_HEADERS[key]];
  const csvText = [header, ...rows].map(csvLine).join("\r\n") + "\r\n";
  // self-check: the text parses back to exactly the intended cells
  const parsed = parseCsvWithLines(csvText).rows;
  const selfCheck = JSON.stringify(parsed) === JSON.stringify([header, ...rows]);
  const enc = encodeCp932(csvText);
  return {
    label: "NON-VERIFIED candidate (third-party format). Do not upload before checking the official upload dialog.",
    headers: header,
    rowCount: rows.length,
    csvText,
    lineEnding: "CRLF（未検証）",
    selfCheckParsesBack: selfCheck,
    encoding: enc.ok
      ? { target: "CP932", feasible: true, roundtripVerified: true, cp932Base64: Buffer.from(enc.bytes).toString("base64") }
      : {
          target: "CP932",
          feasible: false,
          roundtripVerified: false,
          reason: enc.reason,
          limitation: "CP932へ変換できないため UTF-8 テキストのみを返します。必要なら呼び出し側で変換し、文字化けを確認してください"
        }
  };
}
