# Windows small-file pilot (Phase 1/2)
 
This is a local-only validation aid, not a new MCP or production deployment.
No Rakuten upload, page edits, Canva, billing changes or SW-7 large download.
The new runner accepts at most 25 MiB, checks expiration, HTTPS and an explicit
operator-approved OSS host, and rejects ambiguous connector metadata. Do not
normalize a malformed signed URL, infer hostnames, or bypass a network restriction.

## Step 1 — preflight (no network or download)
On the approved Windows PC, obtain the unmerged pilot branch from PR #45 using
the normal GitHub download/clone process. Navigate to its repository root. Node
20+ and FFmpeg/FFprobe with libx264, AAC and MJPEG encoders must already be
available on PATH. Use a private operator-owned non-synced work directory.
In PowerShell:

```powershell
$env:MEDIA_WORK_ROOT = Join-Path $env:LOCALAPPDATA 'IWISS-MediaWorker-Pilot'
node .\local-tools\media-worker\pilot.mjs --preflight
```

The response checks platform, versions, required encoders and at least 1 GiB of
free space. It does not establish network access, cost, or readiness to download
a large file. Share only the JSON diagnostic result.

## Step 2 — one small real source
After the PC readiness and transfer policy are confirmed, accept the actual
DingTalk download_file result from an approved local connector handoff. The
input is the connector's successful JSON envelope with result.fileId, version,
fileSize, downloadUrlExpireTime (epoch ms), and downloadUrl. The current tool
does not implement an independent DingTalk login or call a private API.
No new credentials should be sent to a chat or saved in a shell script, public
repo, logs or a persistent job manifest. Keep the signed response in memory.
The exact hostname must be reviewed and configured locally in MEDIA_OSS_HOSTS;
do not permissively allow all subdomains. If the actual signed URL has a host
outside the currently supported provider families, stop for review.

An approved local connector integration can pipe the in-memory envelope (UTF-8)
to:
```text
node local-tools/media-worker/pilot.mjs --run-small-pilot
```
Do not pass the URL as a command-line argument or use a persistent JSON file.
The local MCP-to-Worker handoff is not implemented and must be enabled before
an assistant can execute this step without operator help. The launcher performs
one download attempt (or verified cache hit), checks metadata/hash, makes a
short test clip and 1200x675 JPEG, and rechecks the cache without a second
request. It reports no signed URL and performs no registration.

## Step 3 — acceptance
- Real signed URL: successful HTTPS response and full expected byte count.
- Recheck: same SHA-256, cache hit, no second network request.
- FFprobe: actual MP4 codec/duration/resolution; clip and JPG generated.
- On interrupted transfer, stop and review; resume only using the existing
  Worker strong ETag and exact Content-Range rules. No forced failure against live OSS.
- Confirm local PC bandwidth/transfer policy and actual costs before requesting
  any large file. The small pilot intentionally rejects SW-7.
- Run `node --test local-tools/media-worker/worker.test.mjs local-tools/media-worker/pilot.test.mjs`
  for offline regression. Linux synthetic input tests do not prove Windows
  execution or real DingTalk transfer.

The output paths derive from sourceKey/planKey in the private root, not from
untrusted filenames. Never commit actual source metadata or media to GitHub.
