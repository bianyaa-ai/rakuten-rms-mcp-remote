import { KINDS, type Kind } from "./verify.js";

/**
 * Pure option building for the local CLI: one JSON batch config and/or flags.
 * The terms/permission confirmation is NEVER read from the config; it must be
 * the explicit --i-confirm-terms-checked flag.
 *
 * batch.json (all keys optional except what the run needs):
 * { "shop": "...", "period": "2026-11-01:2026-11-28", "out": "rpp-2026-11-29",
 *   "navigation": "manual", "analyze": true,
 *   "kinds": ["item_report", ...],           // default: the keys of "timestamps", else all five
 *   "timestamps": { "item_report": "2026-11-29 20:48:36", ... },   // exact history rows, JST as displayed
 *   "maxAgeMinutes": 120, "notBefore": "..." }  // legacy window for kinds without an exact timestamp
 */
export interface BatchInput {
  shop?: string;
  period?: string;
  out?: string;
  navigation?: string;
  analyze?: boolean;
  kinds?: string[];
  timestamps?: Record<string, string>;
  maxAgeMinutes?: number;
  notBefore?: string;
  notAfter?: string;
}
export interface FlagValues {
  shop?: string;
  period?: string;
  out?: string;
  navigation?: string;
  kinds?: string;
  at: string[]; // repeated: kind=YYYY-MM-DD HH:MM:SS
  maxAgeMinutes?: string;
  notBefore?: string;
  notAfter?: string;
}
export interface BatchPlan {
  shop: string;
  kinds: Kind[];
  reportPeriod?: { start: string; end: string };
  exactTimestamps: Partial<Record<Kind, string>>;
  navigation: "direct" | "manual";
  window: { notBefore?: string; notAfter?: string; maxAgeMinutes?: number };
  out: string | undefined;
  analyze: boolean;
}
const isKind = (k: string): k is Kind => (KINDS as readonly string[]).includes(k);

/** Flags override the config. Returns an error string for anything malformed (never guesses). */
export function buildPlan(cfg: BatchInput | null, f: FlagValues, analyzeFlag: boolean): BatchPlan | { error: string } {
  if (cfg !== null && (typeof cfg !== "object" || Array.isArray(cfg))) return { error: "config は JSON オブジェクトにしてください" };
  const c = cfg ?? {};
  const stamps: Record<string, string> = {};
  if (c.timestamps !== undefined) {
    if (typeof c.timestamps !== "object" || c.timestamps === null || Array.isArray(c.timestamps)) return { error: "timestamps はオブジェクトにしてください" };
    for (const [k, v] of Object.entries(c.timestamps)) stamps[k] = v;
  }
  for (const a of f.at) {
    const i = a.indexOf("=");
    if (i <= 0) return { error: `--at は kind=YYYY-MM-DD HH:MM:SS の形式で指定してください: ${a.slice(0, 60)}` };
    const k = a.slice(0, i).trim();
    if (k in stamps && f.at.filter((x) => x.startsWith(`${k}=`)).length > 1) return { error: `--at が ${k} で重複しています` };
    stamps[k] = a.slice(i + 1).trim();
  }
  for (const k of Object.keys(stamps)) if (!isKind(k)) return { error: `未知の種類です: ${k.slice(0, 50)}（${KINDS.join(", ")}）` };
  const kindsRaw = f.kinds !== undefined ? f.kinds.split(",").map((s) => s.trim()) : (c.kinds ?? (Object.keys(stamps).length > 0 ? Object.keys(stamps) : [...KINDS]));
  if (!Array.isArray(kindsRaw) || kindsRaw.some((k) => typeof k !== "string" || !isKind(k))) return { error: `kinds は ${KINDS.join(", ")} から選んでください` };
  const nav = f.navigation ?? c.navigation ?? "direct";
  if (nav !== "direct" && nav !== "manual") return { error: "navigation は direct か manual です" };
  const periodRaw = f.period ?? c.period;
  let reportPeriod: BatchPlan["reportPeriod"];
  if (periodRaw !== undefined) {
    const m = /^(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(periodRaw);
    if (!m) return { error: "period は YYYY-MM-DD:YYYY-MM-DD の形式です" };
    reportPeriod = { start: m[1], end: m[2] };
  }
  const ageRaw = f.maxAgeMinutes ?? c.maxAgeMinutes;
  const age = ageRaw === undefined ? undefined : Number(ageRaw);
  if (age !== undefined && !Number.isFinite(age)) return { error: "maxAgeMinutes は数値です" };
  return {
    shop: f.shop ?? c.shop ?? "",
    kinds: kindsRaw as Kind[],
    reportPeriod,
    exactTimestamps: stamps as Partial<Record<Kind, string>>,
    navigation: nav,
    window: { notBefore: f.notBefore ?? c.notBefore, notAfter: f.notAfter ?? c.notAfter, maxAgeMinutes: age },
    out: f.out ?? c.out,
    analyze: analyzeFlag || c.analyze === true
  };
}

/** --fresh-exports is manual-navigation only, needs no timestamps/window, and cannot be inventory-only. */
export function freshModeError(plan: BatchPlan, o: { inventoryOnly: boolean; navigationFlag: string | undefined }): string | null {
  if (Object.keys(plan.exactTimestamps).length > 0) return "--fresh-exports は --at / timestamps と併用できません（新しい行は自動で特定します）";
  if (plan.window.maxAgeMinutes !== undefined || plan.window.notBefore !== undefined || plan.window.notAfter !== undefined)
    return "--fresh-exports では --max-age-minutes / --not-before / --not-after は使いません";
  if (o.navigationFlag === "direct") return "--fresh-exports は --navigation manual 専用です";
  if (o.inventoryOnly) return "--fresh-exports は --inventory-only と併用できません";
  return null;
}
