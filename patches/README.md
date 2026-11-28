# patches

`rakuten-rms-mcp+0.1.0.patch` is applied by `patch-package` (root `postinstall`).

- Target: upstream `moneyan9/rakuten-rms-mcp` commit `af5dbfc31cd2aa4cbf9b970b9de80e9501fc360b`
  (pinned in `package.json` and `package-lock.json`). `patch-package` itself only matches the
  package version (0.1.0), so the commit pin is what keeps the patch valid.
- File patched: `node_modules/rakuten-rms-mcp/dist/client/rms-client.js` (the published build;
  upstream ships no `src/`).
- Why: upstream retries every HTTP method up to 5 times on 429/500/502/503/504 and network
  errors, which can duplicate a write whose outcome is uncertain.
- What: `request()` retries only `GET` and POSTs listed in `RMS_READ_ONLY_POST_PATHS`; any
  other request is sent once. Writes that fail with 429/5xx or a network error return an
  error saying the result is unknown and must be checked before retrying manually.
  `requestText()` (XML coupon API) never retried upstream and still does not; writes there
  get the same unknown-result error.
- Guard: `src/core-patch.ts` makes the host refuse to start if the marker
  `rakuten-rms-mcp-remote/read-only-retry-v1` is missing from the installed client.
- Tests: `tests/retry-policy.test.ts` drives the installed client through the MCP server with
  `fetch` stubbed.

## Reviewing / regenerating

1. `npm ci` (applies the patch), then read `git diff --no-index` against a clean install or just read the patch.
2. To change it: edit the file under `node_modules/rakuten-rms-mcp/dist/client/`, run
   `npx patch-package rakuten-rms-mcp`, commit the regenerated patch.
3. When bumping the upstream SHA: re-check every API call site (`dist/apis/*.js`, `dist/tools/*.js`)
   for new endpoints; add a POST to the allowlist only if it is a documented read.
