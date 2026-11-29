/**
 * URL guards for the LOCAL RPP browser workflow (read-only).
 * Pure functions. The page names are the URLs the operator observed:
 * https://ad.rms.rakuten.co.jp/rpp/{reports,items,exclude,download,campaigns}
 */
export const RPP_ORIGIN = "https://ad.rms.rakuten.co.jp";
export const PAGE_NAMES = ["reports", "items", "exclude", "download", "campaigns"] as const;
export type PageName = (typeof PAGE_NAMES)[number];
export const pageUrl = (p: PageName) => `${RPP_ORIGIN}/rpp/${p}`;

export type UrlVerdict =
  | { ok: true; page: PageName | null }
  | { ok: false; reason: "invalid_url" | "wrong_origin" | "auth_challenge" | "unexpected_path"; detail: string };

const CHALLENGE = /(login|signin|sign-in|logon|auth|mfa|otp|captcha|challenge|verify|2fa|passcode)/i;

/**
 * Fail closed: anything other than https://ad.rms.rakuten.co.jp/rpp/... is a
 * stop. A login / MFA / captcha page is reported as auth_challenge so the
 * operator can handle it by hand. The workflow never tries to get past one.
 */
export function classifyUrl(raw: string): UrlVerdict {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url", detail: "URLを解釈できません" };
  }
  const where = `${u.protocol}//${u.host}${u.pathname}`; // never include query/fragment (may carry tokens)
  if (u.protocol !== "https:" || u.host !== new URL(RPP_ORIGIN).host || u.username || u.password)
    return CHALLENGE.test(u.host + u.pathname)
      ? { ok: false, reason: "auth_challenge", detail: `認証/ログイン系のページです: ${where}` }
      : { ok: false, reason: "wrong_origin", detail: `想定外のオリジンです: ${where}` };
  if (CHALLENGE.test(u.pathname))
    return { ok: false, reason: "auth_challenge", detail: `認証/ログイン系のページです: ${where}` };
  const m = /^\/rpp\/([a-z]+)\/?$/.exec(u.pathname);
  if (!m && !u.pathname.startsWith("/rpp/"))
    return { ok: false, reason: "unexpected_path", detail: `/rpp/ 配下ではありません: ${where}` };
  const page = (PAGE_NAMES as readonly string[]).includes(m?.[1] ?? "") ? (m![1] as PageName) : null;
  return { ok: true, page };
}
