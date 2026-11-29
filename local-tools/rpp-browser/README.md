# RPP local browser helper (read-only, local only)

Runs on the operator's own PC. **Not deployed to Railway** (the Dockerfile copies `src/` only) and not a root dependency.

Status: the workflow, URL guards, ZIP/CP932 handling and file verification are tested against a **mock adapter** (`tests/rpp-local-browser.test.ts`).
The Playwright adapter in `cli.ts` and every selector are **unconfirmed against the live RMS screens**; `selectors.template.json` is all `null`
and the workflow stops with handoff instructions until the operator fills it in from the real pages.

Rules: operator logs in by hand in a dedicated local profile; no credentials/cookies are read or exported; no CDP port; MFA/captcha are
never bypassed; downloads only (no ad change); one attempt per download, no retry; stops on wrong URL / store / auth challenge /
verification failure. Confirm Rakuten's terms and permission for automated access before any live run (`--i-confirm-terms-checked`).

Pages (operator-observed): `https://ad.rms.rakuten.co.jp/rpp/{reports,items,exclude,download,campaigns}`.
Which page serves which file is an assumption (`pages` in the selectors file).

Setup: `npm install` here, `npx playwright-core install chromium`, copy `selectors.template.json` to `selectors.json` and fill it in. See `cli.ts` for usage.
