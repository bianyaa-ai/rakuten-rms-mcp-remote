# Windows RPP budget bridge (opt-in)
The worker connects outbound to the MCP host; RMS login and cookies remain on Windows. No incoming PC port.
Deploy only after reviewing tests. Configure host RPP_BUDGET_ENABLED=1, RPP_BUDGET_SHOP, RPP_BUDGET_MAX_YEN and a dedicated random RPP_BUDGET_BRIDGE_TOKEN (at least 32 characters, never commit). Single host replica required.
On Windows, in the updated repo: npm ci; npm run build. Set these environment variables in PowerShell:
- RPP_BRIDGE_URL: HTTPS origin of deployed MCP
- RPP_BUDGET_BRIDGE_TOKEN: same dedicated token, private
- RPP_BUDGET_SHOP: IWISS TOOLs 楽天市場店
- RPP_BUDGET_CAMPAIGN_ID: 365181
- RPP_BUDGET_MAX_YEN: agreed ceiling
Run: node dist/rpp/windows-budget-worker.js
Log in manually in the launched Chrome window, navigate to RPP campaign page, return to console and press Enter.
Initial read is printed. Leave PC and process running. No credentials are sent to the MCP host. The worker only polls for a single command and reports results.
Read-only by default; RPP_BUDGET_ALLOW_WRITE=1 additionally enables changes when an exact amount and explicit confirmation are supplied to MCP. Enable only after verifying the read and permission to automate. No automatic retry. A failed or timed-out command must be inspected in RMS before any repeat.
