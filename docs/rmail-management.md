# R-Mail pilot (IWISS TOOLs)
Pilot UI validation covered the sent list, responsive editor, reports, link-level analysis, congestion grids and a cloned test draft. No send/reservation implemented.

## Architecture
Reuse existing MCP OAuth and Windows-PC pattern; independent R-Mail token/queue, default disabled. No cookies/passwords transmitted or persisted. The worker has its own interactive Chrome session, does not run concurrently with other RMS operations, and must be started manually after login. Do not run alongside RPP browser activity. No private endpoints or raw HTTP requests to RMS.

## Pilot tools
- rmail_list: first page only; sent/draft/reserved.
- rmail_get: latest sent responsive only; editable HTML fragments, text, images and links (not full source HTML).
- rmail_report: default date range and first page only, raw columns.
- rmail_available_slots: 7-day grid; not a reservation.
- rmail_create_test_draft: separately enabled on both ends; exact source ID/subject/intro, test-only subject and intro, verifies new ID and content. No actual campaign draft or send.
 
## Deployment (not performed)
Run npm ci, npm run build, npm test. Set RMAIL_ENABLED=1 and a separate random >=32 character bridge token in the development environment. Keep RMAIL_ALLOW_DRAFT=0 initially. On trusted Windows PC set RMAIL_BRIDGE_URL and same token as environment variables, run node dist/rmail/worker.js and login manually. No credentials in logs, repository or chat. Verify read-only tools first. Enable test drafts only after login/shop verification. Never expose worker token publicly. Stop on unknown save result; no automatic retry. Further writes are locked until the bridge is restarted after manual reconciliation.
 
## Remaining
Live Windows bridge handshake, full pagination and link-level reporting, image/coupon/product updates through R-Cabinet, inventory/price/coupon/expired dates and text-mail variant checks, full PC/mobile rendering, reservation approval and duplicate detection. No production merge/deploy until verified. Current branch is pilot only.

## Windows read-only startup
From the development checkout, install dependencies with npm ci, then npm run build.
Open local-tools/rmail/Start-RMail-Worker.cmd. Supply the isolated development HTTPS origin (not /mcp) and dedicated bridge token at the prompts. The token is not saved to disk. The launcher always disables draft writes. Sign in manually, open R-Mail, and press Enter. Check rmail_status then rmail_list before other reads. A recent poll confirms transport only, not RMS authorization. Do not reuse the production RPP token.

## One-time pairing (read-only pilot)
An authenticated MCP caller can invoke rmail_issue_pairing_code to create a 128-bit random code valid for ten minutes. Run the updated worker with RMAIL_BRIDGE_URL set to the pilot HTTPS origin and RMAIL_BRIDGE_TOKEN unset. Enter the code when prompted; the worker exchanges it for a random in-memory session token. Codes are consumed atomically; issuing a new code replaces unused codes. Pairing rotates the active worker token; restarting either process requires a new pairing. No write tools are enabled in pilot mode. Never enter company credentials into the pairing prompt.

## Campaign draft readiness (development only)
The read-only `rmail_preflight_draft` accepts the intended subject, every HTML/text block, shop image URLs with optional destinations, link inventory and text-mail body. It reads the sent source and current first draft-list page, identifies changed fields and same-subject drafts, and returns explicit limitations. It never writes to R-Mail, never reports readyToSave or readyToSend, and is not a substitute for product/coupon or preview validation. HTML is compared as data, not injected. URLs are limited to known Rakuten HTTPS hosts and IWISS R-Cabinet image paths. Do not interpret first-page absence as absence across all drafts.
The test-draft write path now requires a recently polling worker, and will not start a save when the bridge deadline leaves less than 45 seconds. Unknown outcomes still lock writes; do not retry.
Next gate: observe the exact R-Mail UI for HTML/responsive image and link editing and text variant, implement verified editor operations, preserve common parts, compare all preview fields, cover all list pages, and exercise a separately approved isolated test before enabling real campaigns. No production writes, reservation or sending in this change.

## Minimal actual HTML draft path
`rmail_create_html_draft` takes subject, title, HTML source (including images/links), and textMail. It enters a blank new HTML-mail editor, proceeds to the mandatory preview screen, clicks only the exact draft-save button once, and returns the newly observed HTML draft ID. It never selects send/booking/overwrite. If the expected UI differs, it stops. If the result is unknown, do not retry. The first-page same-subject check is not a complete history search.
This is a candidate adapter based on public HTML editor instructions, not a confirmed live shop save. The editor must be identified on the live Windows Chrome session once. Both the development service and local worker require RMAIL_ALLOW_HTML_DRAFT=1; defaults remain off. Use Start-RMail-HTML-Worker.cmd only for the dedicated IWISS session, and confirm the shop at the prompt. The existing read-only launcher remains read-only. No separate detailed preview or analytics workflow is required. User approval applies only to creating a new draft.
