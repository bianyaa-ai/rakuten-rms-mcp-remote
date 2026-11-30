import type { PageName } from "./guards.js";
import { freshPreflight } from "./fresh.js";
import { norm } from "./history.js";
import type { Kind } from "./verify.js";

/**
 * MOCK-ONLY rehearsal of the five-export request sequence. NOTHING here can touch Rakuten:
 * the only way to run it is through a `RehearsalUi`, which only a test mock implements; there is deliberately no
 * Playwright implementation and `mockOnly: true` is checked at runtime. It exists to pin down, with exact visible
 * labels taken from the operator's screenshots, what a future automation would have to verify BEFORE any submit.
 *
 * Not decided here (needs the --inspect-report-form output and Rakuten's permission): selectors/roles of the real
 * controls, the date-box format, what 全てを選択 and the 12時間/720時間 options select, and whether the settings
 * downloads also navigate to the history. No live clicking is implemented.
 */
export interface ExportStepSpec {
  kind: Kind;
  page: Extract<PageName, "reports" | "items" | "exclude">;
  /** report screens only */
  aggregation?: "商品別" | "キーワード別";
  submitLabel: string;
}

export const AGGREGATION_GROUP = "集計単位";
export const PERIOD_GROUP = "集計期間";
export const PERIOD_ALL = "全期間で表示";
export const SELECT_ALL_LABEL = "全てを選択";
export const SEARCH_LABEL = "この条件で検索";

/** The observed manual order: reports (item), reports (keyword), items, items, exclude. */
export const EXPORT_STEPS: readonly ExportStepSpec[] = [
  { kind: "item_report", page: "reports", aggregation: "商品別", submitLabel: "全商品レポートダウンロード" },
  { kind: "keyword_report", page: "reports", aggregation: "キーワード別", submitLabel: "全キーワードレポートダウンロード" },
  { kind: "item_settings", page: "items", submitLabel: "登録済み商品全件ダウンロード" },
  { kind: "keyword_settings", page: "items", submitLabel: "手動登録済みキーワード全件ダウンロード" },
  { kind: "exclusion_list", page: "exclude", submitLabel: "全除外商品ダウンロード" }
];

export interface FormReadback {
  aggregation: string | null;
  periodMode: string | null;
  start: string | null;
  end: string | null;
  allColumnsSelected: boolean;
}
export interface UiControl {
  matches: number;
  visible: boolean;
  enabled: boolean;
}
export interface RehearsalUi {
  readonly mockOnly: true;
  currentPage(): Promise<PageName | null>;
  storeName(): Promise<string | null>;
  control(label: string): Promise<UiControl>;
  choose(group: string, label: string): Promise<void>;
  setDates(start: string, end: string): Promise<void>;
  selectAllColumns(): Promise<void>;
  readback(): Promise<FormReadback>;
  /** one click; "unclear" = it cannot be told whether the click took effect */
  click(label: string): Promise<"done" | "unclear">;
  /** ask the human to open the page through the normal RMS menu; false = declined */
  requestHumanToOpen(page: PageName): Promise<boolean>;
}

export interface RehearsalOptions {
  expectedShop: string;
  kinds: Kind[];
  reportPeriod?: { start: string; end: string };
  termsConfirmed: boolean;
}
export type RehearsalResult =
  | { ok: true; submitted: Kind[]; log: string[] }
  | { ok: false; stage: string; reason: string; detail: string; submitted: Kind[]; possiblySent: Kind | null; log: string[] };

export async function rehearseExportSequence(ui: RehearsalUi, o: RehearsalOptions): Promise<RehearsalResult> {
  const log: string[] = [];
  const submitted: Kind[] = [];
  let possiblySent: Kind | null = null;
  const stop = (stage: string, reason: string, detail: string): RehearsalResult => {
    log.push(`STOP ${stage}: ${reason}`);
    return { ok: false, stage, reason, detail, submitted, possiblySent, log };
  };
  if ((ui as { mockOnly?: unknown }).mockOnly !== true) return stop("preflight", "not_a_mock", "このリハーサルはモックでのみ実行できます");
  const pf = freshPreflight({ expectedShop: o.expectedShop, kinds: o.kinds, reportPeriod: o.reportPeriod, termsConfirmed: o.termsConfirmed });
  if (pf) return stop("preflight", pf.reason, pf.detail);
  const steps = EXPORT_STEPS.filter((s) => o.kinds.includes(s.kind)); // canonical order, never reordered

  const unique = async (stage: string, label: string): Promise<RehearsalResult | null> => {
    const c = await ui.control(label);
    if (c.matches !== 1) return stop(stage, c.matches === 0 ? "control_missing" : "control_ambiguous", `「${label}」が ${c.matches} 個あります（1個のみ可）`);
    if (!c.visible || !c.enabled) return stop(stage, "control_not_usable", `「${label}」が表示中かつ有効ではありません`);
    return null;
  };
  const verifyScreen = async (stage: string, page: PageName): Promise<RehearsalResult | null> => {
    let now = await ui.currentPage();
    if (now !== page) {
      if (!(await ui.requestHumanToOpen(page))) return stop(stage, "operator_declined", `/rpp/${page} を開く操作が行われませんでした`);
      now = await ui.currentPage(); // asked once, re-verified, never navigated by us
      if (now !== page) return stop(stage, "wrong_page", `/rpp/${page} ではありません`);
    }
    const store = await ui.storeName();
    if (store === null || norm(store) !== norm(`${o.expectedShop}様`)) return stop(stage, "wrong_store", "店舗名が一致しません");
    return null;
  };

  for (const s of steps) {
    const stage = s.kind;
    const bad = await verifyScreen(stage, s.page);
    if (bad) return bad;
    if (s.aggregation) {
      const want: FormReadback = { aggregation: s.aggregation, periodMode: PERIOD_ALL, start: o.reportPeriod!.start, end: o.reportPeriod!.end, allColumnsSelected: true };
      for (const label of [s.aggregation, PERIOD_ALL, SELECT_ALL_LABEL, SEARCH_LABEL]) {
        const u = await unique(stage, label);
        if (u) return u;
      }
      await ui.choose(AGGREGATION_GROUP, s.aggregation);
      await ui.choose(PERIOD_GROUP, PERIOD_ALL);
      await ui.setDates(want.start!, want.end!);
      await ui.selectAllColumns();
      const same = (r: FormReadback) => JSON.stringify(r) === JSON.stringify(want);
      if (!same(await ui.readback())) return stop(stage, "readback_mismatch", "入力内容の読み戻しが期待と一致しません（送信前）");
      if ((await ui.click(SEARCH_LABEL)) !== "done") return stop(stage, "unclear_send_outcome", "検索の結果が不明です。再試行しません");
      const afterSearch = await verifyScreen(stage, s.page);
      if (afterSearch) return afterSearch;
      if (!same(await ui.readback())) return stop(stage, "readback_mismatch", "検索後に入力内容が変わっています");
    }
    const u = await unique(stage, s.submitLabel);
    if (u) return u;
    possiblySent = s.kind; // from here on the click may have created a job; never repeated
    const outcome = await ui.click(s.submitLabel);
    if (outcome !== "done") return stop(stage, "unclear_send_outcome", `「${s.submitLabel}」の結果が不明です。再試行しません（履歴を手動で確認してください）`);
    if ((await ui.currentPage()) !== "download") return stop(stage, "unclear_send_outcome", "送信後に履歴画面(/rpp/download)へ移動していません。再試行しません");
    submitted.push(s.kind);
    possiblySent = null;
    log.push(`${s.kind}: submitted once`);
  }
  return { ok: true, submitted, log };
}

