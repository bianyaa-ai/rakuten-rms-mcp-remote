import { classifyUrl, pageUrl } from "./guards.js";
import { ingestDownload } from "./ingest.js";
import { KINDS, type Kind } from "./verify.js";

/**
 * READ-ONLY, selector-free discovery on https://ad.rms.rakuten.co.jp/rpp/download.
 *
 * Matches on rendered, user-observed TEXT only (table headers, menu / name
 * cells, store button name, timestamps, period) and then on the accessible
 * name of the control inside the one matched row. The actual DOM / clickable
 * element type of the live page has NOT been verified; the adapter reports
 * what it finds (role, name, visible, enabled) and anything unclear stops the
 * run before any click.
 */

// ---------- adapter contract ----------
export interface PageControl {
  role: "button" | "link" | "other";
  /** accessible name */
  name: string;
  visible: boolean;
  enabled: boolean;
}
export interface RowSnapshot {
  cells: string[];
  actions: PageControl[];
}
export interface TableSnapshot {
  headerRows: string[][];
  rows: RowSnapshot[];
}
export interface PageSnapshot {
  url: string;
  /** every visible/hidden button-like control on the page (used for the store marker) */
  controls: PageControl[];
  tables: TableSnapshot[];
}
export interface RowRef {
  table: number;
  row: number;
  action: number;
  /** the adapter must re-read the row at click time and refuse if these cells changed */
  expectedCells: string[];
}
export interface HistoryAdapter {
  goto(url: string): Promise<void>;
  snapshot(): Promise<PageSnapshot>;
  /** exactly one click, one download, no retry */
  clickRowAction(ref: RowRef, timeoutMs: number): Promise<{ suggestedName: string; bytes: Uint8Array }>;
  askOperator(message: string): Promise<boolean>;
  /**
   * manual-navigation mode: pick the ONE already-open tab showing /rpp/download in the same
   * browser context. Fail closed when there is none or more than one. No navigation.
   */
  selectHistoryPage?(): Promise<{ ok: true } | { ok: false; reason: string; detail: string }>;
}

// ---------- observed layout (text only) ----------
export const HISTORY_COLUMNS = ["ダウンロード日時", "ステータス", "ダウンロード", "メニュー", "ダウンロード名", "集計期間", "開始", "終了"] as const;
export const HISTORY_RETENTION_HOURS = 72;
export const DOWNLOAD_ACTION_NAME = "ダウンロード";
export const COMPLETE_STATUS = "完了";
export const REPORT_PERIOD_LABEL = "全期間で表示";
export const HISTORY_TARGETS: Record<Kind, { menu: string; name: string }> = {
  item_report: { menu: "パフォーマンスレポート", name: "全商品レポートダウンロード" },
  keyword_report: { menu: "パフォーマンスレポート", name: "全キーワードレポートダウンロード" },
  item_settings: { menu: "商品・キーワード設定", name: "登録済み商品全件ダウンロード" },
  keyword_settings: { menu: "商品・キーワード設定", name: "手動登録済みキーワード全件ダウンロード" },
  exclusion_list: { menu: "除外商品", name: "全除外商品ダウンロード" }
};

export const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();
export const clip = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);

// ---------- pure parsing ----------
export function parseHistoryTimestamp(raw: string, tzOffsetMinutes = 540): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(norm(raw));
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(t);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return null;
  return t - tzOffsetMinutes * 60_000;
}
export function parseJpDate(raw: string): string | null {
  const m = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(norm(raw));
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Header rows -> flat column list, only if it is exactly the observed 8 columns. */
export function resolveColumns(headerRows: string[][]): string[] | null {
  const rows = headerRows.map((r) => r.map(norm));
  let cols: string[] | null = null;
  if (rows.length === 1) cols = rows[0];
  else if (rows.length === 2) {
    const i = rows[0].findIndex((c) => c.startsWith("検索条件"));
    if (i >= 0) cols = [...rows[0].slice(0, i), ...rows[1], ...rows[0].slice(i + 1)];
  }
  const want = HISTORY_COLUMNS.map(norm);
  return cols && cols.length === want.length && cols.every((c, i) => c === want[i]) ? cols : null;
}

// ---------- options / results ----------
export interface SnapshotWindow {
  /** ISO-8601 with offset, e.g. 2026-11-29T09:00:00+09:00 */
  notBefore?: string;
  notAfter?: string;
  /** 1..4320 (the page expires records after 72h) */
  maxAgeMinutes?: number;
}
export interface HistoryOptions {
  expectedShop: string;
  kinds: Kind[];
  /** inclusive ISO dates; required when a report kind is requested */
  reportPeriod?: { start: string; end: string };
  window: SnapshotWindow;
  termsConfirmed: boolean;
  /**
   * Exact history timestamp per kind, as displayed (JST), e.g. { item_report: "2026-11-29 20:48:36" }.
   * A kind with an exact timestamp needs no window; only that row can be chosen (72h freshness still applies).
   * Every key must also be in `kinds`.
   */
  exactTimestamps?: Partial<Record<Kind, string>>;
  /**
   * "direct" (default): open /rpp/download, ask once, read the page as it is.
   * "manual": never navigate; the operator reaches the history page themselves; one ask, then the unique matching tab is used.
   */
  navigation?: "direct" | "manual";
  /** inventory only: list candidates, never click */
  inventoryOnly?: boolean;
  save: (kind: Kind, text: string) => Promise<string>;
  now?: () => number;
  tzOffsetMinutes?: number;
  timeoutMs?: number;
}
export interface Candidate {
  timestamp: string;
  status: string;
  period: { label: string; start: string; end: string };
  /** empty = eligible */
  rejected: string[];
  downloadAction: "unique_enabled" | "none" | "multiple" | "not_visible" | "disabled" | "not_clickable_role";
}
export interface KindInventory {
  kind: Kind;
  candidates: Candidate[];
}
export interface Stop {
  ok: false;
  stage: string;
  reason: string;
  detail: string;
  handoff: string[];
  completed: Kind[];
  inventory?: KindInventory[];
  log: string[];
}
export interface Success {
  ok: true;
  mode: "download" | "inventory" | "fresh_exports";
  files: { kind: Kind; rowTimestamp: string; entry: string; rows: number; period: { start: string; end: string } | null; savedAs: string }[];
  inventory: KindInventory[];
  log: string[];
}

export const HANDOFF = [
  "自動化を止めました。ボタンのクリックや広告設定の変更は行っていません（またはここまでの検証済みファイルのみ保存）。",
  "手動で対応する場合: 通常のブラウザでダウンロード画面から対象のファイルを自分でダウンロードし、マニフェスト方式（--manifest）で検証・変換してください。",
  "認証・ログイン画面が出た場合は、運用者がブラウザ上で手動で対応してください（自動で回避しません）。"
];

// ---------- page-level checks ----------
export function checkStore(controls: PageControl[], expectedShop: string): { ok: true } | { ok: false; reason: string; detail: string } {
  const want = norm(expectedShop);
  const vis = controls.filter((c) => c.visible && (c.role === "button" || c.role === "link")).map((c) => norm(c.name));
  const matches = vis.filter((n) => n === want || n === `${want}様`);
  const others = vis.filter((n) => n.endsWith("様") && n !== want && n !== `${want}様`);
  if (matches.length === 0)
    return others.length > 0
      ? { ok: false, reason: "wrong_shop", detail: `表示中の店舗「${clip(others[0])}」が期待する店舗「${clip(want)}」と一致しません` }
      : { ok: false, reason: "shop_not_visible", detail: "店舗名のボタンが見つかりません" };
  if (matches.length > 1 || others.length > 0)
    return { ok: false, reason: "store_ambiguous", detail: "店舗名を示す表示が複数あり、現在の店舗を特定できません" };
  return { ok: true };
}

export interface KindPlan {
  kind: Kind;
  candidates: Candidate[];
  outcome: { ok: true; ref: RowRef; timestamp: string } | { ok: false; reason: string; detail: string };
}

/** The one download control inside a row (accessible name exactly ダウンロード), and why it is or is not usable. */
export function rowDownloadAction(actions: PageControl[]): { downloadAction: Candidate["downloadAction"]; idx: number[] } {
  const idx = actions.map((a, i) => (norm(a.name) === DOWNLOAD_ACTION_NAME ? i : -1)).filter((i) => i >= 0);
  let downloadAction: Candidate["downloadAction"] = "none";
  if (idx.length > 1) downloadAction = "multiple";
  else if (idx.length === 1) {
    const a = actions[idx[0]];
    downloadAction = a.role === "other" ? "not_clickable_role" : !a.visible ? "not_visible" : !a.enabled ? "disabled" : "unique_enabled";
  }
  return { downloadAction, idx };
}

function planKind(kind: Kind, tableIdx: number, table: TableSnapshot, o: HistoryOptions, lower: number, upper: number): KindPlan {
  const tgt = HISTORY_TARGETS[kind];
  const name = norm(tgt.name);
  const wantTs = o.exactTimestamps?.[kind];
  const exact = wantTs === undefined ? undefined : (parseHistoryTimestamp(wantTs, o.tzOffsetMinutes) ?? NaN);
  const candidates: Candidate[] = [];
  let sel: { ref: RowRef; timestamp: string }[] = [];
  const fail = (reason: string, detail: string): KindPlan => ({ kind, candidates, outcome: { ok: false, reason, detail } });
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r];
    const cells = row.cells.map(norm);
    if (cells.length !== HISTORY_COLUMNS.length) {
      if (cells.includes(name)) return fail("row_layout_unrecognized", `対象の行らしい行のセル数が ${cells.length} です（${HISTORY_COLUMNS.length} のはず）`);
      continue;
    }
    if (cells[3] !== norm(tgt.menu) || cells[4] !== name) continue;
    const ts = parseHistoryTimestamp(cells[0], o.tzOffsetMinutes);
    if (ts === null) return fail("row_timestamp_unrecognized", `ダウンロード日時を解釈できません: ${clip(cells[0])}`);
    const rejected: string[] = [];
    if (ts < lower || ts > upper) rejected.push("out_of_window");
    if (exact !== undefined && ts !== exact) rejected.push("timestamp_mismatch");
    if (cells[1] !== COMPLETE_STATUS) rejected.push("not_complete");
    const period = { label: cells[5], start: cells[6], end: cells[7] };
    if (kind === "item_report" || kind === "keyword_report") {
      const want = o.reportPeriod!;
      if (period.label !== norm(REPORT_PERIOD_LABEL) || parseJpDate(period.start) !== want.start || parseJpDate(period.end) !== want.end)
        rejected.push("period_mismatch");
    } else if (period.label !== "-" || period.start !== "-" || period.end !== "-") rejected.push("period_mismatch");
    const { downloadAction, idx } = rowDownloadAction(row.actions);
    candidates.push({ timestamp: cells[0], status: cells[1], period, rejected, downloadAction });
    if (rejected.length === 0) sel.push({ ref: { table: tableIdx, row: r, action: idx[0] ?? -1, expectedCells: row.cells }, timestamp: cells[0] });
  }
  if (candidates.length === 0) return fail("no_matching_row", `${tgt.menu} / ${tgt.name} の行が見つかりません（ページ送りは未対応、保存期間は ${HISTORY_RETENTION_HOURS} 時間）`);
  if (sel.length === 0) {
    // with an exact timestamp, explain the failure using the row(s) at that timestamp when there are any
    const atStamp = candidates.filter((c) => !c.rejected.includes("timestamp_mismatch"));
    const all = new Set((atStamp.length > 0 ? atStamp : candidates).flatMap((c) => c.rejected));
    const reason = all.size === 1 ? [...all][0] : "no_eligible_row";
    const detail = candidates.map((c) => `${c.timestamp} ${c.status}: ${c.rejected.join("+")}`).join(" / ");
    return fail(reason === "out_of_window" ? "stale_snapshot" : reason, `条件に合う行がありません（${detail}）`);
  }
  if (sel.length > 1)
    return fail("multiple_matches", `条件に合う行が ${sel.length} 件あります（${sel.map((s) => s.timestamp).join(", ")}）。期間窓を狭めてください`);
  const only = candidates.find((c) => c.rejected.length === 0)!;
  if (only.downloadAction !== "unique_enabled")
    return fail(`download_action_${only.downloadAction}`, `行内に操作可能な「${DOWNLOAD_ACTION_NAME}」が1つだけ見つかりません（状態: ${only.downloadAction}）`);
  return { kind, candidates, outcome: { ok: true, ref: sel[0].ref, timestamp: sel[0].timestamp } };
}

/** URL, store marker and the one history table. Shared by the download and fresh-export workflows. */
export function checkHistoryPage(
  snap: PageSnapshot,
  expectedShop: string
): { ok: false; reason: string; detail: string } | { ok: true; table: TableSnapshot; tableIdx: number } {
  const url = classifyUrl(snap.url);
  if (!url.ok) return { ok: false, reason: url.reason, detail: url.detail };
  if (url.page !== "download") return { ok: false, reason: "wrong_page", detail: "ダウンロード履歴ページ(/rpp/download)ではありません" };
  const store = checkStore(snap.controls, expectedShop);
  if (!store.ok) return store;
  const tables = snap.tables.map((t, i) => ({ t, i, cols: resolveColumns(t.headerRows) })).filter((x) => x.cols);
  if (tables.length === 0) return { ok: false, reason: "history_table_not_found", detail: "期待する列見出し（8列）を持つ履歴テーブルが見つかりません" };
  if (tables.length > 1) return { ok: false, reason: "history_table_ambiguous", detail: `期待する列見出しのテーブルが ${tables.length} 個あります` };
  return { ok: true, table: tables[0].t, tableIdx: tables[0].i };
}

/** Pure planning step: page checks + one plan per requested kind. No clicks. */
export function planHistory(
  snap: PageSnapshot,
  o: HistoryOptions
): { ok: false; reason: string; detail: string } | { ok: true; plans: KindPlan[] } {
  const page = checkHistoryPage(snap, o.expectedShop);
  if (!page.ok) return page;
  const tables = [{ t: page.table, i: page.tableIdx }];
  const now = (o.now ?? Date.now)();
  const w = o.window;
  const lower = Math.max(
    w.notBefore ? Date.parse(w.notBefore) : -Infinity,
    w.maxAgeMinutes ? now - w.maxAgeMinutes * 60_000 : -Infinity,
    now - HISTORY_RETENTION_HOURS * 3_600_000 // the page expires records after 72h
  );
  const upper = w.notAfter ? Date.parse(w.notAfter) : now + 5 * 60_000;
  return { ok: true, plans: o.kinds.map((k) => planKind(k, tables[0].i, tables[0].t, o, lower, upper)) };
}

export function preflight(o: HistoryOptions): { reason: string; detail: string } | null {
  if (!o.termsConfirmed) return { reason: "permission_not_confirmed", detail: "楽天の利用規約・権限（自動操作の可否）の確認が未了です" };
  if (o.expectedShop.trim() === "") return { reason: "expected_shop_missing", detail: "期待する店舗名が空です" };
  if (o.kinds.length === 0 || o.kinds.some((k) => !(KINDS as readonly string[]).includes(k)) || new Set(o.kinds).size !== o.kinds.length)
    return { reason: "bad_kinds", detail: "kinds が空、重複、または未知の種類を含みます" };
  if (o.kinds.some((k) => k === "item_report" || k === "keyword_report")) {
    const p = o.reportPeriod;
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(p.start) || !/^\d{4}-\d{2}-\d{2}$/.test(p.end) || p.start > p.end)
      return { reason: "expected_period_missing", detail: "レポートには期待する集計期間（YYYY-MM-DD の start/end）が必要です" };
  }
  const ex = o.exactTimestamps ?? {};
  for (const [k, v] of Object.entries(ex))
    if (!o.kinds.includes(k as Kind) || typeof v !== "string" || parseHistoryTimestamp(v, o.tzOffsetMinutes) === null)
      return { reason: "bad_exact_timestamps", detail: `exactTimestamps が不正です（kinds にない種類、または YYYY-MM-DD HH:MM:SS 形式でない値）: ${clip(k)}` };
  const needsWindow = o.kinds.some((k) => ex[k] === undefined);
  const w = o.window;
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;
  for (const v of [w.notBefore, w.notAfter])
    if (v !== undefined && (!iso.test(v) || Number.isNaN(Date.parse(v)))) return { reason: "bad_window", detail: "notBefore/notAfter はオフセット付きISO形式（例 2026-11-29T09:00:00+09:00）で指定してください" };
  if (w.maxAgeMinutes !== undefined && !(w.maxAgeMinutes > 0 && w.maxAgeMinutes <= HISTORY_RETENTION_HOURS * 60))
    return { reason: "bad_window", detail: `maxAgeMinutes は 1〜${HISTORY_RETENTION_HOURS * 60} の範囲で指定してください` };
  if (needsWindow && w.notBefore === undefined && w.maxAgeMinutes === undefined)
    return { reason: "window_missing", detail: "古いスナップショットを避けるため、各種類に正確なタイムスタンプ(--at)を指定するか、notBefore か maxAgeMinutes のどちらかが必要です" };
  return null;
}

export type Downloaded =
  | { ok: true; entry: string; rows: number; period: { start: string; end: string } | null; savedAs: string }
  | { ok: false; reason: string; detail: string };

/** One click (no retry), then the shared ingest/verification, then save. Used by every workflow. */
export async function downloadAndVerify(
  a: HistoryAdapter,
  kind: Kind,
  ref: RowRef,
  reportPeriod: { start: string; end: string } | undefined,
  save: (kind: Kind, text: string) => Promise<string>,
  timeoutMs = 60_000
): Promise<Downloaded> {
  let dl;
  try {
    dl = await a.clickRowAction(ref, timeoutMs);
  } catch (e) {
    return { ok: false, reason: "download_failed", detail: `ダウンロードに失敗しました（自動再試行はしません）: ${e instanceof Error ? clip(e.message) : "unknown"}` };
  }
  const ing = ingestDownload(kind, dl.bytes, dl.suggestedName, kind === "item_report" || kind === "keyword_report" ? { period: reportPeriod } : {});
  if (!ing.ok) return { ok: false, reason: ing.reason, detail: ing.detail };
  return { ok: true, entry: ing.entry, rows: ing.rows, period: ing.period, savedAs: await save(kind, ing.text) };
}

export async function runHistoryDownload(a: HistoryAdapter, o: HistoryOptions): Promise<Success | Stop> {
  const log: string[] = [];
  const completed: Kind[] = [];
  const files: Success["files"] = [];
  const stop = (stage: string, reason: string, detail: string, inventory?: KindInventory[]): Stop => {
    log.push(`STOP ${stage}: ${reason}`);
    return { ok: false, stage, reason, detail, handoff: HANDOFF, completed, inventory, log };
  };
  const pf = preflight(o);
  if (pf) return stop("preflight", pf.reason, pf.detail);

  // The operator logs in locally; nothing is read before they confirm, and there is exactly one ask.
  // After the confirmation the page is NOT navigated again (a fresh direct entry can hit an RMS system_error).
  const manual = o.navigation === "manual";
  if (manual && !a.selectHistoryPage) return stop("preflight", "manual_mode_unsupported", "このアダプターは手動ナビゲーションに対応していません");
  if (!manual) await a.goto(pageUrl("download"));
  const prompt = manual
    ? "ブラウザで通常どおりRMSにログインし、メインメニューから RPP のダウンロード履歴画面(/rpp/download)を開いたまま、続行してよければ y を入力してください（開いているタブは1つだけにしてください）。"
    : "ブラウザで通常どおりRMSにログインし、対象店舗のダウンロード履歴画面(/rpp/download)を表示してから、続行してよければ y を入力してください。";
  if (!(await a.askOperator(prompt))) return stop("login", "operator_declined", "運用者が続行を選びませんでした");
  if (manual) {
    const sel = await a.selectHistoryPage!();
    if (!sel.ok) return stop("history", sel.reason, sel.detail);
  }
  const snap = await a.snapshot();
  const plan = planHistory(snap, o);
  if (!plan.ok) return stop("history", plan.reason, plan.detail);
  const inventory = plan.plans.map((p) => ({ kind: p.kind, candidates: p.candidates }));
  log.push(`history table matched; candidates: ${inventory.map((i) => `${i.kind}=${i.candidates.length}`).join(" ")}`);

  if (o.inventoryOnly) return { ok: true, mode: "inventory", files, inventory, log };
  const bad = plan.plans.find((p) => !p.outcome.ok);
  if (bad && !bad.outcome.ok) return stop(bad.kind, bad.outcome.reason, bad.outcome.detail, inventory); // nothing clicked

  for (const p of plan.plans) {
    if (!p.outcome.ok) continue;
    const fresh = planHistory(await a.snapshot(), { ...o, kinds: [p.kind] });
    const checked = fresh.ok ? fresh.plans[0].outcome : fresh;
    if (!checked.ok || checked.timestamp !== p.outcome.timestamp ||
        JSON.stringify(checked.ref.expectedCells) !== JSON.stringify(p.outcome.ref.expectedCells)) {
      return stop(p.kind, "history_changed", "ダウンロード直前に店舗・履歴行・操作の一致を確認できませんでした", inventory);
    }
    const ing = await downloadAndVerify(a, p.kind, checked.ref, o.reportPeriod, o.save, o.timeoutMs);
    if (!ing.ok) return stop(p.kind, ing.reason, ing.detail, inventory);
    completed.push(p.kind);
    files.push({ kind: p.kind, rowTimestamp: p.outcome.timestamp, entry: ing.entry, rows: ing.rows, period: ing.period, savedAs: ing.savedAs });
    log.push(`${p.kind}: ${ing.rows} rows verified${ing.period ? ` (${ing.period.start} - ${ing.period.end})` : ""}`);
  }
  return { ok: true, mode: "download", files, inventory, log };
}
