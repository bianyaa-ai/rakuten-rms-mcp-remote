import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { lstat, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { RPP_IMPORT_CALLBACK, RPP_IMPORT_CLIENT, RPP_IMPORT_SCOPE } from "../../src/rpp/import-auth.js";
import { prepareSnapshot } from "../../src/rpp/snapshot.js";
import { readManualSnapshot } from "./manual-snapshot.js";
import { RPP_SHOP } from "./upload.js";

const origin = "https://rakuten-rms-mcp-remote-production-d136cebe.up.railway.app";
const resource = origin + "/mcp";

async function authorize(challenge: string, verifier: string) {
  const state = randomBytes(32).toString("base64url");
  const callback = new URL(RPP_IMPORT_CALLBACK);
  let finish: (value: string | null) => void = () => {};
  const code = new Promise<string | null>(resolve => { finish = resolve; });
  const server = createServer((req,res) => {
    const url = new URL(req.url ?? "/", callback.origin);
    if (req.method !== "GET" || url.pathname !== callback.pathname || url.searchParams.get("state") !== state) {
      res.writeHead(400).end("Invalid callback.");
      return;
    }
    const received = url.searchParams.get("code");
    res.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" })
      .end(received ? "Return to the Windows import window." : "Authorization did not complete.");
    finish(received);
  });
  server.listen(Number(callback.port), callback.hostname);
  await once(server, "listening");
  const timer = setTimeout(() => finish(null), 5 * 60_000);
  let authorizedCode;
  try {
    const url = new URL("/oauth/authorize", origin);
    url.search = new URLSearchParams({
      response_type: "code", client_id: RPP_IMPORT_CLIENT, redirect_uri: RPP_IMPORT_CALLBACK,
      code_challenge: challenge, code_challenge_method: "S256", scope: RPP_IMPORT_SCOPE, state, resource
    }).toString();
    execFile("explorer.exe", [url.href], { windowsHide: true }, error => {
      if (error && error.code === "ENOENT") finish(null);
    });
    authorizedCode = await code;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
  if (!authorizedCode) throw new Error("authorization_not_completed");
  const response = await fetch(origin + "/oauth/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({ grant_type: "authorization_code", code: authorizedCode,
      client_id: RPP_IMPORT_CLIENT, redirect_uri: RPP_IMPORT_CALLBACK, code_verifier: verifier, resource })
  });
  if (!response.ok) throw new Error("oauth_token_rejected");
  const result = await response.json() as { access_token?: string; scope?: string };
  if (result.scope !== RPP_IMPORT_SCOPE || !/^[A-Za-z0-9_-]{43}$/.test(result.access_token ?? ""))
    throw new Error("invalid_oauth_response");
  return result.access_token!;
}

async function callTool(token: string, name: string, args: object) {
  const response = await fetch(resource, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json",
      Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  });
  if (!response.ok) throw new Error("mcp_http_" + response.status);
  const text = await response.text();
  const raw = response.headers.get("content-type")?.includes("text/event-stream") ?
    text.split(/\r?\n/).find(line => line.startsWith("data: "))?.slice(6) : text;
  if (!raw) throw new Error("mcp_invalid_response");
  const rpc = JSON.parse(raw);
  const content = rpc.result?.content?.find((entry: { type: string }) => entry.type === "text");
  if (!content) throw new Error("mcp_invalid_response");
  const result = JSON.parse(content.text);
  if (result.ok !== true) {
    const reason = /^[a-z_]+$/.test(result.reason) ? result.reason : "mcp_import_rejected";
    throw new Error(reason);
  }
  return result;
}

async function main() {
  if (process.platform !== "win32" || process.argv.length !== 3) throw new Error("windows_manifest_required");
  const file = resolve(process.argv[2]);
  if (!(await lstat(file)).isFile() || (await lstat(file)).size > 65_536) throw new Error("invalid_manifest");
  const manifest = JSON.parse((await readFile(file,"utf8")).replace(/^\uFEFF/, ""));
  const input = await readManualSnapshot(manifest, async name => {
    const path = join(dirname(file), name);
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > 20_000_000) throw new Error("invalid_file");
    return readFile(path);
  });
  const prepared = prepareSnapshot(input, RPP_SHOP);
  const payload = JSON.stringify(input);
  if (Buffer.byteLength(payload) > 1_000_000) throw new Error("import_payload_too_large");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const io = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(JSON.stringify({ challenge, snapshotId: prepared.id, origin }));
    const proceed = await io.question("When the operator has enabled this specific approval, type CONTINUE: ");
    if (proceed !== "CONTINUE") return;
    const token = await authorize(challenge, verifier);
    const preview = await callTool(token, "rpp_snapshot_import_preview", { payload });
    if (preview.metadata?.snapshotId !== prepared.id || !/^[a-f0-9-]{36}$/.test(preview.previewId ?? ""))
      throw new Error("unexpected_preview");
    console.log(JSON.stringify({ metadata: preview.metadata, duplicate: preview.duplicate, capacity: preview.capacity }));
    if (preview.duplicate) return;
    if (await io.question("Review the preview. Type IMPORT to save this snapshot once: ") !== "IMPORT") return;
    const result = await callTool(token, "rpp_snapshot_import", { payload, previewId: preview.previewId, confirmImport: true });
    console.log(JSON.stringify({ ok: true, id: result.id, duplicate: result.duplicate, metadata: result.metadata }));
  } finally {
    io.close();
  }
}

main().catch((error: unknown) => {
  const reason = error instanceof Error && /^[a-z0-9_]+$/.test(error.message) ? error.message : "rpp_import_failed";
  console.error(JSON.stringify({ ok: false, reason, automaticRetry: false }));
  process.exitCode = 1;
});
