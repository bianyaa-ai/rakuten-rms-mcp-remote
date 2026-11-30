/**
 * The official R-Login page, opened ONCE when the browser is launched so the operator does not start on a blank page.
 * Nothing is filled in, nothing is clicked, RPP is never entered directly, and the page is never opened again
 * after the operator has confirmed. Credentials, MFA and captchas stay entirely with the human.
 */
export const R_LOGIN_URL = "https://glogin.rms.rakuten.co.jp/";

export interface LoginGateInput {
  /** one of the modes in which the operator logs in and navigates by hand */
  mode: "inspect" | "fresh" | "history";
  navigation: "direct" | "manual";
  inventoryOnly: boolean;
  /** --i-confirm-terms-checked */
  termsConfirmed: boolean;
  /** --no-open-login */
  optOut: boolean;
  /** every pre-launch validation of the run passed (invalid runs must not touch the browser at all) */
  valid: boolean;
}

/** true only for a valid, terms-confirmed, manual-navigation run that is not a dry run and has not opted out. */
export function shouldOpenLogin(i: LoginGateInput): boolean {
  if (!i.termsConfirmed || !i.valid || i.optOut) return false;
  if (i.mode === "history") return i.navigation === "manual" && !i.inventoryOnly; // legacy direct mode keeps its own goto
  return true; // fresh and inspect are always manual and never dry
}
