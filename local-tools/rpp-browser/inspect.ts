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

export async function runFormInspection(a: FormInspectAdapter, o: InspectOptions): Promise<InspectResult> {
  const log: string[] = [];
  const done: (InspectedPage & { savedAs: string })[] = [];
  const stop = (stage: string, reason: string, detail: string): InspectResult => {
    log.push(`STOP ${stage}: ${reason}`);
    return { ok: false, stage, reason, detail, handoff: HANDOFF, completed: done.map((d) => d.page), log };
  };
  if (!o.termsConfirmed) return stop("preflight", "permission_not_confirmed", "楽天の利用規約・権限（自動操作の可否）の確認が未了です");
  if (o.expectedShop.trim() === "") return stop("preflight", "expected_shop_missing", "期待する店舗名が空です");
  if (o.pages.length === 0 || new Set(o.pages).size !== o.pages.length || o.pages.some((p) => !(INSPECT_PAGES as readonly string[]).includes(p)))
    return stop("preflight", "bad_pages", `pages は ${INSPECT_PAGES.join(", ")} から重複なく選んでください`);
  for (const page of o.pages) {
    if (!(await a.askOperator(`ブラウザで通常どおりRMSにログインし、メインメニューから /rpp/${page} を開いたまま（そのタブだけ）、続行してよければ y を入力してください。何もクリック・入力しません。`)))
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

