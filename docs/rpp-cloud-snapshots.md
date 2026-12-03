# RPP cloud snapshot phase 1

- New tools (read-only): rpp_data_status, rpp_get_summary, rpp_get_item_performance,
  rpp_get_keyword_performance, rpp_get_item_settings, rpp_get_keyword_settings, rpp_get_exclusions.
- Exact inclusive JST date ranges only; absent periods return period_not_available / null, never 0.
- Five files required; validates type, period, export and capture times; immutable SHA-256 snapshots.
- 720h primary / 12h secondary; maturity based on report execution time, not time of query.
- Dedicated authenticated upload endpoint POST /rpp/snapshots (octet-stream JSON, separate upload token).
- Disabled by default. Do not enable unless /data is a persistent volume, one service replica is used,
  shop matches the verified RMS store label, and an independent upload-only token is securely configured.
- No ad mutation, no automatic changing of morning diagnostic, no new Rakuten API calls.
- Operational limitation: 32 snapshots or 64 MiB total. Capacity and corruption fail closed;
  retention/cleanup and daily date coverage are future work. Never delete historical data automatically.
- Deployment readiness: verify local suite, deploy with feature disabled, separately authorize/configure,
  validate real data dry-run and upload, verify MCP client discovers tools before enabling morning diagnosis.
