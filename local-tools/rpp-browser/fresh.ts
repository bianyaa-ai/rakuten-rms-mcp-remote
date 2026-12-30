import {
  COMPLETE_STATUS, HISTORY_COLUMNS, HISTORY_TARGETS, HANDOFF, REPORT_PERIOD_LABEL, checkHistoryPage, clip, downloadAndVerify, norm,
  parseHistoryTimestamp, parseJpDate, preflight, rowDownloadAction,
  type Candidate, type HistoryAdapter, type KindInventory, type PageSnapshot, type RowRef, type RowSnapshot, type Stop, type Success, type TableSnapshot
} from "./history.js";
import { KINDS, type Kind } from "./verify.js";

/**
 * OPT-IN "fresh exports" mode (read-only on our side).
 *
 * The OPERATOR requests each export by hand through the normal RMS screens; this tool never
 * opens, fills or submits any generation form. It only (1) records the history rows that
 * already exist, then (2) after the operator confirms again, finds exactly ONE row per
 * requested kind that was not in that baseline, and (3) downloads those rows one after another.
 *
 * Identity of a row = timestamp + menu + name + period columns, WITHOUT the status, so a
 * baseline row that was still pending and later completed is an old row, never a new one.
 * There is no "latest row" fallback, no polling and no retry; anything unclear stops before any click.
 */
export interface FreshOptions {
  expectedShop: string;
  kinds: Kind[];
  /** explicit, inclusive ISO dates (required for report kinds) */
  reportPeriod?: { start: string; end: string };
  termsConfirmed: boolean;
  save: (kind: Kind, text: string) => Promise<string>;
  /** longest allowed time between the baseline and the second confirmation (default 120, max 180) */
  maxRunMinutes?: number;
  now?: () => number;
  tzOffsetMinutes?: number;
  timeoutMs?: number;
  autoExport?: {
    request: () => Promise<void>;
    refreshHistory: () => Promise<void>;
    wait: () => Promise<void>;
  };
}

const GRACE_MS = 5 * 60_000; // local clock vs page clock
const identity = (c: string[]) => [c[0], c[3], c[4], c[5], c[6], c[7]].join("|");
const NEXT_PAGE = /^(次へ|次のページ|次|›|»|>|＞|next|next page)$/i;

interface TargetRow {
  idx: number;
  cells: string[];
  id: string;
  ts: number;
  row: RowSnapshot;
}
type Fail = { ok: false; reason: string; detail: string };

function targetRows(table: TableSnapshot, kind: Kind, tz?: number): { ok: true; rows: TargetRow[] } | Fail {
  const tgt = HISTORY_TARGETS[kind];
  const name = norm(tgt.name);
  const rows: TargetRow[] = [];
  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    const cells = row.cells.map(norm);
    if (cells.length !== HISTORY_COLUMNS.length) {
      if (cells.includes(name)) return { ok: false, reason: "row_layout_unrecognized", detail: `対象の行らしい行のセル数が ${cells.length} です（${HISTORY_COLUMNS.length} のはず）` };
      continue;
    }
    if (cells[3] !== norm(tgt.menu) || cells[4] !== name) continue;
    const ts = parseHistoryTimestamp(cells[0], tz);
    if (ts === null) return { ok: false, reason: "row_timestamp_unrecognized", detail: `ダウンロード日時を解釈できません: ${clip(cells[0])}` };
    rows.push({ idx: i, cells, id: identity(cells), ts, row });
  }
  return { ok: true, rows };
}

function pagination(snap: PageSnapshot): Fail | null {
  return snap.controls.some((c) => c.visible && c.enabled && NEXT_PAGE.test(norm(c.name)))
    ? { ok: false, reason: "possible_pagination", detail: "履歴にページ送りがある可能性があります（次のページの操作が有効）。新しい行を確実に特定できないため停止します" }
    : null;
}

type Baseline = Record<Kind, Map<string, number>>;

function buildBaseline(table: TableSnapshot, kinds: Kind[], now: number, tz?: number): { ok: true; baseline: Baseline; counts: Record<string, number> } | Fail {
  const baseline = {} as Baseline;
  const counts: Record<string, number> = {};
  for (const k of kinds) {
    const t = targetRows(table, k, tz);
    if (!t.ok) return t;
    const m = new Map<string, number>();
    for (const r of t.rows) {
      m.set(r.id, (m.get(r.id) ?? 0) + 1);
      if (r.ts > now + GRACE_MS) return { ok: false, reason: "clock_ambiguous", detail: `既存の行の日時が現在時刻より未来です（${clip(r.cells[0])}）。PCの時計かページの時刻が一致しないため、新しい行を判定できません` };
    }
    baseline[k] = m;
    counts[k] = t.rows.length;
  }
  return { ok: true, baseline, counts };
}

interface FoundNew {
  candidates: Candidate[];
  outcome: { ok: true; ref: RowRef; timestamp: string } | Fail;
}

function findNew(table: TableSnapshot, tableIdx: number, kind: Kind, baseline: Baseline, o: FreshOptions, lower: number, upper: number): FoundNew {
  const candidates: Candidate[] = [];
  const bad = (f: Fail): FoundNew => ({ candidates, outcome: f });
  const t = targetRows(table, kind, o.tzOffsetMinutes);
  if (!t.ok) return bad(t);
  const groups = new Map<string, TargetRow[]>();
  for (const r of t.rows) groups.set(r.id, [...(groups.get(r.id) ?? []), r]);
  const fresh: TargetRow[] = [];
  for (const [id, g] of groups) {
    const base = baseline[kind].get(id) ?? 0;
    if (base === 0) fresh.push(...g);
    else if (g.length > base) return bad({ ok: false, reason: "identity_collision", detail: `既存の行と同一の内容の行が増えています（${clip(g[0].cells[0])}）。新しい行を区別できません` });
  }
  const rejectedOf = (r: TargetRow): string[] => {
    const rej: string[] = [];
    if (r.ts < lower || r.ts > upper) rej.push("out_of_window");
    if (r.cells[1] !== COMPLETE_STATUS) rej.push("not_complete");
    const [label, start, end] = [r.cells[5], r.cells[6], r.cells[7]];
    if (kind === "item_report" || kind === "keyword_report") {
      const want = o.reportPeriod!;
      if (label !== norm(REPORT_PERIOD_LABEL) || parseJpDate(start) !== want.start || parseJpDate(end) !== want.end) rej.push("period_mismatch");
    } else if (label !== "-" || start !== "-" || end !== "-") rej.push("period_mismatch");
    return rej;
  };
  for (const r of fresh)
    candidates.push({ timestamp: r.cells[0], status: r.cells[1], period: { label: r.cells[5], start: r.cells[6], end: r.cells[7] }, rejected: rejectedOf(r), downloadAction: rowDownloadAction(r.row.actions).downloadAction });
  const where = `${HISTORY_TARGETS[kind].menu} / ${HISTORY_TARGETS[kind].name}`;
  if (fresh.length === 0) return bad({ ok: false, reason: "no_new_row", detail: `${where}: 確認前から存在する行以外に新しい行がありません。RMSで依頼した後、履歴画面を開き直して再実行するか、--at で既存の行を指定してください` });
  if (fresh.length > 1) return bad({ ok: false, reason: "multiple_new_rows", detail: `${where}: 新しい行が ${fresh.length} 件あります（${fresh.map((r) => r.cells[0]).join(", ")}）。1件だけにしてから、または --at で指定して再実行してください` });
  const c = candidates[0];
  if (c.rejected.length > 0) {
    const reason = c.rejected.includes("not_complete") ? "new_row_not_ready" : c.rejected[0] === "out_of_window" ? "stale_snapshot" : c.rejected[0];
    return bad({ ok: false, reason, detail: `${where}: 新しい行（${c.timestamp} ${c.status}）が条件を満たしません（${c.rejected.join("+")}）。ダウンロードせず停止します。完了後に --at で指定して取得できます` });
  }
  const { downloadAction, idx } = rowDownloadAction(fresh[0].row.actions);
  if (downloadAction !== "unique_enabled") return bad({ ok: false, reason: `download_action_${downloadAction}`, detail: `${where}: 行内に操作可能な「ダウンロード」が1つだけ見つかりません（状態: ${downloadAction}）` });
  return { candidates, outcome: { ok: true, ref: { table: tableIdx, row: fresh[0].idx, action: idx[0], expectedCells: fresh[0].row.cells }, timestamp: fresh[0].cells[0] } };
}

/** Shared validation (terms, store, kinds, report period, run window). Also used by the CLI BEFORE the browser is launched. */
export function freshPreflight(o: Pick<FreshOptions, "expectedShop" | "kinds" | "reportPeriod" | "termsConfirmed" | "maxRunMinutes">): { reason: string; detail: string } | null {
  const pf = preflight({ ...o, save: async () => "", window: { maxAgeMinutes: 1 }, exactTimestamps: undefined, navigation: "manual" });
  if (pf) return pf;
  const maxRun = o.maxRunMinutes ?? 120;
  if (!(maxRun > 0 && maxRun <= 180)) return { reason: "bad_run_window", detail: "maxRunMinutes は 1〜180 の範囲で指定してください" };
  return null;
}

export async function runFreshExports(a: HistoryAdapter, o: FreshOptions): Promise<Success | Stop> {
  const log: string[] = [];
  const completed: Kind[] = [];
  const files: Success["files"] = [];
  const now = o.now ?? Date.now;
  const stop = (stage: string, reason: string, detail: string, inventory?: KindInventory[]): Stop => {
    log.push(`STOP ${stage}: ${reason}`);
    return { ok: false, stage, reason, detail, handoff: [...HANDOFF, "--fresh-exports を使わず、完了後の履歴の日時を --at で指定して取得できます。"], completed, inventory, log };
  };
  const maxRun = o.maxRunMinutes ?? 120;
  const pf = freshPreflight(o);
  if (pf) return stop("preflight", pf.reason, pf.detail);
  if (!a.selectHistoryPage) return stop("preflight", "manual_mode_unsupported", "このアダプターは手動ナビゲーションに対応していません");

  // ask 1: login + open the history; baseline
  if (!o.autoExport && !(await a.askOperator("ブラウザで通常どおりRMSにログインし、対象店舗のダウンロード履歴画面(/rpp/download)を開いたまま、続行してよければ y を入力してください（開いているタブは1つだけ）。この時点の履歴を基準として記録します。")))
    return stop("login", "operator_declined", "運用者が続行を選びませんでした");
  const sel1 = await a.selectHistoryPage();
  if (!sel1.ok) return stop("baseline", sel1.reason, sel1.detail);
  const snap1 = await a.snapshot();
  const page1 = checkHistoryPage(snap1, o.expectedShop);
  if (!page1.ok) return stop("baseline", page1.reason, page1.detail);
  const pg1 = pagination(snap1);
  if (pg1) return stop("baseline", pg1.reason, pg1.detail);
  const baselineAt = now();
  const base = buildBaseline(page1.table, o.kinds, baselineAt, o.tzOffsetMinutes);
  if (!base.ok) return stop("baseline", base.reason, base.detail);
  log.push(`baseline recorded: ${o.kinds.map((k) => `${k}=${base.counts[k]}`).join(" ")}`);

  // ask 2: the operator requests every export by hand, returns to the same history tab, confirms (no new login)
  const period = o.reportPeriod ? `（レポートの集計期間: ${o.reportPeriod.start} 〜 ${o.reportPeriod.end}）` : "";
  if (o.autoExport) await o.autoExport.request();
  else if (!(await a.askOperator(`基準を記録しました。RMSの通常の画面で、次のエクスポートを1件ずつ手動で依頼してください: ${o.kinds.join(", ")}${period}。すべて完了したら履歴画面(/rpp/download)のタブに戻り、再読み込みして完了表示を確認してから y を入力してください。`)))
    return stop("requests", "operator_declined", "運用者が続行を選びませんでした");
  const confirmAt = now();
  if (confirmAt - baselineAt > maxRun * 60_000) return stop("requests", "run_window_exceeded", `基準の記録から ${maxRun} 分を超えました。最初からやり直してください`);
  const sel2 = await a.selectHistoryPage();
  if (!sel2.ok) return stop("requests", sel2.reason, sel2.detail);
  const lower = baselineAt - GRACE_MS;
  const upper = o.autoExport ? baselineAt + maxRun * 60_000 : confirmAt + GRACE_MS;
  const check = (snap: PageSnapshot, kinds: Kind[]): { ok: false; reason: string; detail: string } | { ok: true; found: Map<Kind, FoundNew> } => {
    const pg = checkHistoryPage(snap, o.expectedShop);
    if (!pg.ok) return pg;
    const pag = pagination(snap);
    if (pag) return pag;
    return { ok: true, found: new Map(kinds.map((k) => [k, findNew(pg.table, pg.tableIdx, k, base.baseline, o, lower, upper)])) };
  };
  let first = check(await a.snapshot(), o.kinds);
  // Only refresh the history. Never send an additional generation request.
  for (let attempt = 0; o.autoExport && attempt < 12 && now() < upper && first.ok; attempt++) {
    const pending = [...first.found.values()].map(result => result.outcome)
      .filter(outcome => !outcome.ok);
    if (!pending.length || pending.some(outcome =>
      outcome.reason !== "no_new_row" && outcome.reason !== "new_row_not_ready")) break;
    await o.autoExport.wait();
    await o.autoExport.refreshHistory();
    first = check(await a.snapshot(), o.kinds);
  }
  if (!first.ok) return stop("history", first.reason, first.detail);
  const inventory: KindInventory[] = o.kinds.map((k) => ({ kind: k, candidates: first.found.get(k)!.candidates }));
  for (const k of o.kinds) {
    const out = first.found.get(k)!.outcome;
    if (!out.ok) return stop(k, out.reason, out.detail, inventory); // nothing clicked
  }
  log.push(`new rows identified: ${o.kinds.map((k) => `${k}=${(first.found.get(k)!.outcome as { timestamp: string }).timestamp}`).join(" ")}`);

  // sequential downloads, each with a full pre-click recheck against the same baseline
  for (const k of o.kinds) {
    const planned = first.found.get(k)!.outcome as { ok: true; ref: RowRef; timestamp: string };
    const again = check(await a.snapshot(), [k]);
    const now2 = again.ok ? again.found.get(k)!.outcome : again;
    if (!now2.ok || now2.timestamp !== planned.timestamp || JSON.stringify(now2.ref.expectedCells) !== JSON.stringify(planned.ref.expectedCells))
      return stop(k, "history_changed", "ダウンロード直前に店舗・履歴行・操作の一致を確認できませんでした", inventory);
    const dl = await downloadAndVerify(a, k, now2.ref, o.reportPeriod, o.save, o.timeoutMs);
    if (!dl.ok) return stop(k, dl.reason, dl.detail, inventory);
    completed.push(k);
    files.push({ kind: k, rowTimestamp: planned.timestamp, entry: dl.entry, rows: dl.rows, period: dl.period, savedAs: dl.savedAs });
    log.push(`${k}: ${dl.rows} rows verified${dl.period ? ` (${dl.period.start} - ${dl.period.end})` : ""}`);
  }
  return { ok: true, mode: "fresh_exports", files, inventory, log };
}

export { KINDS };
