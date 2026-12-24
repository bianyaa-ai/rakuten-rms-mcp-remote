# Media Worker pilot (Phase 1/2, local only)

## Scope
An additive local helper in the existing rakuten-rms-mcp-remote repository, not a new MCP, not a new HTTP endpoint,
not deployed to Railway. Follows the existing local-tools/rpp-browser separation. No Rakuten calls or writes,
no Canva calls, no credentials, no npm dependencies. Existing server/app, authentication and RPP worker untouched.
Node 20+ and FFmpeg/FFprobe with H.264/AAC support required. Windows live test pending.
The existing RPP budget bridge holds one in-memory job for 45 seconds; video must NOT use that timeout/queue.
Future integration: separate authenticated media bridge with scoped token, persistent leased job IDs, heartbeat,
explicit source/plan approval, sanitized results and checkpoints; no arbitrary URL/path access exposed to MCP.
Keep the signed URL transient, delivered only to the approved worker, and do not persist it in jobs/logs.
Use existing DingTalk MCP get_file_info/download_file (signed URL is short-lived) and pass exact file ID,
immutable revision or authoritative last-modified token and true byte size. Do not guess either value.
An operator validates the actual OSS hostname from the connector before allowlisting it.
No automatic URL renewal, no bypass of access/network limits, no redirect.
Real signed-URL download, Range and ETag behavior must be verified on approved network before enabling the bridge.

## Run (Windows/Linux)
Set MEDIA_WORK_ROOT to a private directory outside repo (operator-only permissions; sufficient disk for source + outputs).
Set MEDIA_OSS_HOSTS to exact trusted OSS/DingTalk host(s), comma separated; never use wildcards.
CLI reads one JSON job from stdin, prints a concise JSON response; avoid command-line secrets or shell history.
The source object is {fileId, version, sizeBytes, sha256?}; SHA-256 is required when an authoritative checksum exists.
Actions:
- prepare: {action:"prepare",source:{...},signedUrl:"[provided in memory by authorized connector]"}
- inspect: {action:"inspect",source:{...}} returns actual FFprobe metadata
- process: {action:"process",source:{...},plan:{clips:[{name:"SW-7_01_prepare",start:0,end:8}],thumbnailAt:2}}
Run with node local-tools/media-worker/cli.mjs (pipe the in-memory JSON to stdin, never save URLs in files).
For cache hits the URL is unnecessary. On success source is stored under MEDIA_WORK_ROOT/sourceKey/source.mp4.
Each completed plan lives in output-planKey (manifest + MP4/JPG); output path derived from returned keys.
The clip bounds and names are examples only, NOT observed SW-7 scene times.
Plan allows 1–5 clips, 120s each (pilot cap), MP4 H.264/AAC if audio exists, max frame 720x960 preserving aspect,
200,000,000-byte output cap (pilot), and 1200x675 JPG with padding rather than destructive crop.
Actual media metadata, byte size and local SHA-256 are recorded. The source is never overwritten.
Generated metadata does not attest registration/processing/title/ID in Rakuten. Video IDs are null.
Merge productUrl/altText/scene description etc. later into the private case ledger per video-management skill;
never publish real manifests or signed URLs to this public repository.

## Safety and recovery
- Source identity = file ID + version + size + optional authoritative SHA-256. Cache hit rehashes bytes.
- Stream to .part with hard size cap, 15-minute request timeout, no redirects, no retries. Resume only if
  exact same source key, strong prior ETag, 206, matching ETag and exact Content-Range. Range ignored,
  missing validator, changed bytes, 401/403/429, timeout or size mismatch stop; do not automatically re-download.
  Local digest (if no upstream checksum) detects cache corruption but is not independent source authenticity proof.
- Per-source exclusive lock prevents concurrent use. If process killed, stale .lock requires operator to verify
  no active process before removing it; ambiguous cache or partial state requires manual review. Never delete source.
- Plan validation before processing; temp outputs are isolated until whole batch succeeds, then renamed.
  Failed staging outputs are removed; already completed plan reused only after hash verification.
  Interrupted source downloads can resume; interrupted FFmpeg batch can be restarted locally, not per-clip.
- Local pilot uses trusted operator-controlled directory and exact hostname allowlist; no public service.
  Before any network-exposed bridge, implement DNS/IP pinning/SSRF protections, durable leases,
  disk quota/free-space checks, TTL cleanup policy, job admission limits and deployment review.
  No signed URL or credentials should exist in the persistent case ledger.
- SW-7 already uploaded 5 videos; no video registration or page changes. Video ID reconciliation remains separate.
- Actual DingTalk URL host may differ from current aliyuncs.com/dingtalk.com supported domain families:
  stop and review official connector documentation rather than broadening blindly.

## Tests
node --test local-tools/media-worker/worker.test.mjs
Small offline synthetic fixture and injected HTTP responses; tests include exact bytes/hash,
cache tampering, partial resume, changed ETag and ignored Range, unapproved host,
401/403/429 and redirect stop, overflow, checksum mismatch, concurrent lock, real FFmpeg 5 clips and JPG dimensions.
This is not a DingTalk live download test and not proof of Rakuten acceptance.
Existing full regression: npm ci, npm run typecheck, npm test, npm run build (existing project CI).
No changes to production runtime, dependency or workflow configuration in this pilot.
Before SW-7 full download, measure small authorized file on actual PC, check bandwidth/free disk and cost.
