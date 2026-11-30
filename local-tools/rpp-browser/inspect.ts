import { classifyUrl, type PageName } from "./guards.js";
import { HANDOFF, checkStore, clip, norm, type PageControl } from "./history.js";

/**
 * READ-ONLY inspection of the authenticated RPP screens to collect SANITIZED, STATIC evidence for a
 * later (not yet built) automatic report generation: control tags, types, roles, labels and option
 * labels. No clicks, no typing, no navigation (the operator opens each page by hand), exact store
 * check first. Input values, option values, hrefs, HTML, cookies and URL queries are never collected.
 * Nothing here claims that automatic generation is allowed or possible.
 */
export const INSPECT_PAGES = ["reports", "items", "exclude"] as const;
export type InspectPage = (typeof INSPECT_PAGES)[number] & PageName;

export interface RawItem {
  tag: string;
  type: string;
  role: string;
  label: string;
  visible: boolean;
  enabled: boolean;
  options?: string[];
}
export interface RawForm {
  url: string;
  controls: PageControl[];
  items: RawItem[];
}
export interface FormInspectAdapter {
  /** the ONE open tab on exactly /rpp/<page>; none or several fails closed. No navigation. */
  selectPage(page: PageName): Promise<{ ok: true } | { ok: false; reason: string; detail: string }>;
  inspectForm(): Promise<RawForm>;
  askOperator(message: string): Promise<boolean>;
}
export interface InspectedItem {
  tag: string;
  type: string;
  role: string;
  label: string;
  visible: boolean;
  enabled: boolean;
  options?: string[];
}
export interface InspectedPage {
  page: InspectPage;
  path: string;
  store: "verified";
  itemCount: number;
  items: InspectedItem[];
  note: string;
}

const PAGE_JA: Record<InspectPage, string> = {
  reports: "レポート（全商品／全キーワードレポートのダウンロードがある画面）",
  items: "商品・キーワード設定",
  exclude: "除外商品"
};
const SKIP_TYPES = new Set(["password", "hidden", "file"]);
const REDACT = /[^\s@]+@[^\s@]+|\d{6,}|(?:token|secret|password|passwd|cookie)\S*/gi;

/** Defence in depth: the in-page script is unverified, so everything is cleaned again here. */
export function sanitizeLabel(s: unknown, max = 80): string {
  if (typeof s !== "string") return "";
  const t = norm(s).replace(REDACT, "[redacted]");
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
export function sanitizeItems(raw: unknown): InspectedItem[] {
  if (!Array.isArray(raw)) return [];
  const out: InspectedItem[] = [];
  for (const r of raw.slice(0, 400)) {
    if (typeof r !== "object" || r === null) continue;
    const rawType = String((r as RawItem).type ?? "").trim().toLowerCase();
    if (SKIP_TYPES.has(rawType)) continue; // decided on the raw value, before any redaction
    const tag = sanitizeLabel((r as RawItem).tag, 20).toLowerCase();
    const type = sanitizeLabel(rawType, 20);
    const item: InspectedItem = {
      tag, type, role: sanitizeLabel((r as RawItem).role, 20).toLowerCase(), label: sanitizeLabel((r as RawItem).label),
      visible: (r as RawItem).visible === true, enabled: (r as RawItem).enabled === true
    };
    const opts = (r as RawItem).options;
    if (Array.isArray(opts)) item.options = opts.slice(0, 100).map((o) => sanitizeLabel(o, 60));
    out.push(item);
  }
  return out;
}

export interface InspectOptions {
  expectedShop: string;
  pages: InspectPage[];
  termsConfirmed: boolean;
  save: (page: InspectPage, json: string) => Promise<string>;
}
export type InspectResult =
  | { ok: true; pages: (InspectedPage & { savedAs: string })[]; log: string[] }
  | { ok: false; stage: string; reason: string; detail: string; handoff: string[]; completed: InspectPage[]; log: string[] };

/** Shared validation; also used by the CLI BEFORE the browser is launched. */
export function inspectPreflight(o: Pick<InspectOptions, "expectedShop" | "pages" | "termsConfirmed">): { reason: string; detail: string } | null {
  if (!o.termsConfirmed) return { reason: "permission_not_confirmed", detail: "楽天の利用規約・権限（自動操作の可否）の確認が未了です" };
  if (o.expectedShop.trim() === "") return { reason: "expected_shop_missing", detail: "期待する店舗名が空です" };
  if (o.pages.length === 0 || new Set(o.pages).size !== o.pages.length || o.pages.some((p) => !(INSPECT_PAGES as readonly string[]).includes(p)))
    return { reason: "bad_pages", detail: `pages は ${INSPECT_PAGES.join(", ")} から重複なく選んでください` };
  return null;
}

export async function runFormInspection(a: FormInspectAdapter, o: InspectOptions): Promise<InspectResult> {
  const log: string[] = [];
  const done: (InspectedPage & { savedAs: string })[] = [];
  const stop = (stage: string, reason: string, detail: string): InspectResult => {
    log.push(`STOP ${stage}: ${reason}`);
    return { ok: false, stage, reason, detail, handoff: HANDOFF, completed: done.map((d) => d.page), log };
  };
  const pf = inspectPreflight(o);
  if (pf) return stop("preflight", pf.reason, pf.detail);
  for (const [i, page] of o.pages.entries()) {
    const first = i === 0
      ? "開いたブラウザで、ご自身で楽天RMSにログインしてください（IDやパスワードはこのツールには入力しません）。\n"
      : "同じブラウザのまま、次の画面を開いてください。\n";
    if (!(await a.askOperator(
      `【${i + 1}/${o.pages.length}】${first}RMSのメニューから「${PAGE_JA[page]}」（アドレスの末尾が /rpp/${page}）を開いてください。` +
      `この画面のタブは1つだけにしてください。表示できたらここに戻り、y を入力して Enter を押してください。このツールは画面を一切クリック・入力しません。`
    )))
      return stop(page, "operator_declined", "運用者が続行を選びませんでした");
    const sel = await a.selectPage(page);
    if (!sel.ok) return stop(page, sel.reason, sel.detail);
    const raw = await a.inspectForm();
    const url = classifyUrl(raw.url);
    if (!url.ok) return stop(page, url.reason, url.detail);
    if (url.page !== page) return stop(page, "wrong_page", `/rpp/${page} ではありません`);
    const store = checkStore(raw.controls, o.expectedShop);
    if (!store.ok) return stop(page, store.reason, store.detail);
    const items = sanitizeItems(raw.items);
    const result: InspectedPage = {
      page, path: `/rpp/${page}`, store: "verified", itemCount: items.length, items,
      note: "静的なラベル・種類・役割のみ。入力値・option の値・リンク先・HTML・Cookie は収集していません。自動生成が可能・許可されているという意味ではありません。"
    };
    const savedAs = await o.save(page, JSON.stringify(result, null, 2));
    done.push({ ...result, savedAs });
    log.push(`${page}: ${items.length} controls recorded`);
  }
  return { ok: true, pages: done, log };
}

