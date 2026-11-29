import { decodeCp932 } from "../../src/rpp/cp932.js";
import { classifyUrl, pageUrl, type PageName } from "./guards.js";
import { KINDS, verifyFile, type Expectation, type Kind } from "./verify.js";
import { readZip } from "./zip.js";

/**
 * READ-ONLY local workflow: identify the store and the download history, then
 * download the existing report / settings files and verify each one offline.
 *
 * It never changes ad settings, never retries a download, and fails closed:
 * wrong URL / store / auth challenge / unconfirmed selector / verification
 * failure all STOP with local handoff instructions. The browser adapter
 * exposes no cookie, storage or credential access.
 *
 * NOTE: no selector in this repository has been confirmed against the live
 * RMS screens. The workflow is tested only against a mock adapter.
 */
export interface BrowserAdapter {
  currentUrl(): Promise<string>;
  goto(url: string): Promise<void>;
  textOf(selector: string): Promise<string | null>;
  textsOf(selector: string): Promise<string[]>;
  /** One click, one download, no retry. */
  download(selector: string, timeoutMs: number): Promise<{ suggestedName: string; bytes: Uint8Array }>;
  /** Ask the human operator a yes/no question (e.g. "logged in to the right store?"). */
  askOperator(message: string): Promise<boolean>;
}

export interface Selectors {
  shopName: string | null;
  downloadHistoryRows: string | null;
  download: Record<Kind, string | null>;
  /** which /rpp/ page each file is downloaded from (assumption; override in the selectors file) */
  pages?: Partial<Record<Kind, PageName>>;
}

export const DEFAULT_PAGES: Record<Kind, PageName> = {
  item_report: "reports",
  keyword_report: "reports",
  item_settings: "items",
  keyword_settings: "items",
  exclusion_list: "exclude"
};

export interface WorkflowOptions {
  expectedShop: string;
  kinds: Kind[];
  expectations: Partial<Record<Kind, Expectation>>;
  selectors: Selectors;
  /** the operator confirmed Rakuten's terms/permission allow this automation */
  termsConfirmed: boolean;
  /** called only after a file passed verification; receives decoded Unicode text */
  save: (kind: Kind, text: string) => Promise<string>;
  timeoutMs?: number;
}

export interface Stop {
  ok: false;
  stage: string;
  reason: string;
  detail: string;
  handoff: string[];
  completed: Kind[];
  log: string[];
}
export interface Success {
  ok: true;
  files: { kind: Kind; entry: string; rows: number; period: { start: string; end: string } | null; savedAs: string }[];
  historyRows: string[];
  log: string[];
}

const MANUAL_HANDOFF = [
  "自動化を止めました。何も変更していません。",
  "手動で対応する場合: 運用者が通常のブラウザでRMSにログインし、正しい店舗で RPP の各画面（reports / items / exclude / download / campaigns）から対象ファイルを自分でダウンロードしてください。",
  "ダウンロードしたZIP内のCSV（CP932）をUnicodeに変換し、MCPツール rpp_csv_analyze / rpp_settings_reconcile に貼り付けて検証できます。",
  "セレクタ未確認の場合は selectors.template.json を、実際の画面で運用者が確認した値で埋めてから再実行してください。"
];

const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();
const clip = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);

export async function runDownloadWorkflow(a: BrowserAdapter, o: WorkflowOptions): Promise<Success | Stop> {
  const log: string[] = [];
  const completed: Kind[] = [];
  const files: Success["files"] = [];
  const timeoutMs = o.timeoutMs ?? 60_000;
  const stop = (stage: string, reason: string, detail: string, extra: string[] = []): Stop => {
    log.push(`STOP ${stage}: ${reason}`);
    return { ok: false, stage, reason, detail, handoff: [...extra, ...MANUAL_HANDOFF], completed, log };
  };

  if (!o.termsConfirmed)
    return stop("preflight", "permission_not_confirmed", "楽天の利用規約・権限（自動操作の可否）の確認が未了です", [
      "規約と権限を確認したうえで --i-confirm-terms-checked を付けて再実行してください。"
    ]);
  if (o.expectedShop.trim() === "") return stop("preflight", "expected_shop_missing", "期待する店舗名が空です");
  for (const k of o.kinds) {
    if ((k === "item_report" || k === "keyword_report") && !o.expectations[k]?.period)
      return stop("preflight", "expected_period_missing", `${k} には期待する集計期間の指定が必要です`);
  }
  const sel = o.selectors;
  if (!sel.shopName || !sel.downloadHistoryRows)
    return stop("selectors", "selectors_unconfirmed", "店舗名またはダウンロード履歴のセレクタが未設定です（未確認のため推測しません）");
  const missing = o.kinds.filter((k) => !sel.download[k]);
  if (missing.length > 0)
    return stop("selectors", "selectors_unconfirmed", `ダウンロード操作のセレクタが未設定です: ${missing.join(", ")}`);

  const checkUrl = async (stage: string): Promise<Stop | null> => {
    const v = classifyUrl(await a.currentUrl());
    if (!v.ok) return stop(stage, v.reason, v.detail, ["認証・ログイン画面が出た場合は、運用者がブラウザ上で手動で対応してください（自動で回避しません）。"]);
    return null;
  };
  const checkShop = async (stage: string): Promise<Stop | null> => {
    const text = await a.textOf(sel.shopName!);
    if (text === null) return stop(stage, "shop_not_visible", "店舗名の表示要素が見つかりません");
    if (norm(text) !== norm(o.expectedShop))
      return stop(stage, "wrong_shop", `表示中の店舗「${clip(norm(text))}」が期待する店舗「${clip(norm(o.expectedShop))}」と一致しません`);
    return null;
  };

  // 1) operator logs in locally and lands on the campaigns page
  await a.goto(pageUrl("campaigns"));
  if (!(await a.askOperator("ブラウザで通常どおりRMSにログインし、対象店舗の RPP 画面を表示してから、続行してよければ y を入力してください。")))
    return stop("login", "operator_declined", "運用者が続行を選びませんでした");
  let bad = await checkUrl("login");
  if (bad) return bad;
  bad = await checkShop("login");
  if (bad) return bad;
  log.push("shop verified");

  // 2) download history
  await a.goto(pageUrl("download"));
  bad = (await checkUrl("history")) ?? (await checkShop("history"));
  if (bad) return bad;
  const historyRows = (await a.textsOf(sel.downloadHistoryRows)).map((r) => clip(norm(r))).filter(Boolean).slice(0, 50);
  if (historyRows.length === 0) return stop("history", "no_download_history", "ダウンロード履歴の行が見つかりません");
  log.push(`download history rows: ${historyRows.length}`);

  // 3) files, one attempt each
  for (const kind of o.kinds) {
    const page = sel.pages?.[kind] ?? DEFAULT_PAGES[kind];
    await a.goto(pageUrl(page));
    bad = (await checkUrl(kind)) ?? (await checkShop(kind));
    if (bad) return bad;
    let dl;
    try {
      dl = await a.download(sel.download[kind]!, timeoutMs);
    } catch (e) {
      return stop(kind, "download_failed", `ダウンロードに失敗しました（自動再試行はしません）: ${e instanceof Error ? clip(e.message) : "unknown"}`);
    }
    let csvBytes: Buffer = Buffer.from(dl.bytes);
    let entry = dl.suggestedName;
    if (csvBytes.length >= 2 && csvBytes[0] === 0x50 && csvBytes[1] === 0x4b) {
      try {
        const csvs = readZip(csvBytes).filter((e) => e.name.toLowerCase().endsWith(".csv"));
        if (csvs.length !== 1) return stop(kind, "unexpected_zip_contents", `ZIP内のCSVが ${csvs.length} 件です（1件のはず）`);
        csvBytes = csvs[0].data;
        entry = csvs[0].name;
      } catch (e) {
        return stop(kind, "bad_zip", e instanceof Error ? e.message : "ZIPを読めません");
      }
    }
    const text = decodeCp932(csvBytes);
    if (text === null) return stop(kind, "undecodable", "CP932として復号できません");
    const v = verifyFile(kind, text, o.expectations[kind]);
    if (!v.ok) return stop(kind, "verification_failed", v.errors.join(" / "));
    const savedAs = await o.save(kind, text);
    completed.push(kind);
    files.push({ kind, entry: clip(entry), rows: v.rows, period: v.period, savedAs });
    log.push(`${kind}: ${v.rows} rows verified${v.period ? ` (${v.period.start} - ${v.period.end})` : ""}`);
  }
  return { ok: true, files, historyRows, log };
}

export { KINDS };
