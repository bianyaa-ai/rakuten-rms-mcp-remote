import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { resetOAuthStoreForTests } from "../src/oauth.js";
import { RPP_IMPORT_CALLBACK, RPP_IMPORT_CLIENT, RPP_IMPORT_SCOPE } from "../src/rpp/import-auth.js";
import { prepareSnapshot, SNAPSHOT_KINDS, type SnapshotInput } from "../src/rpp/snapshot.js";
import { FILES, PERIOD } from "./helpers/rpp-fixtures.js";

const passcode = "synthetic-shared-passcode";
const origin = "https://synthetic.example";
const shop = "test-store";
const resource = origin + "/mcp";

afterEach(() => {
  resetOAuthStoreForTests();
  vi.unstubAllEnvs();
});

function capture(): SnapshotInput {
  return { shop, acquiredAt: "2026-11-29T10:00:00+09:00", period: PERIOD,
    files: Object.fromEntries(SNAPSHOT_KINDS.map(kind => [kind, {
      csvText: FILES[kind],
      sourceExportedAt: kind === "item_report" ? "2026-11-29T09:01:10+09:00" :
        kind === "keyword_report" ? "2026-11-29T09:01:08+09:00" : "2026-11-29T09:30:00+09:00"
    }])) as SnapshotInput["files"] };
}

it("requires a server-approved PKCE proof, isolates tools and saves only the previewed batch", async () => {
  const root = await mkdtemp(join(tmpdir(), "rpp-oauth-import-"));
  const input = capture();
  input.files.item_settings.csvText += Array.from({length: 2000}, (_,i) =>
    `,extra-${i},Synthetic product,1000,https://i.example/${i},22,No\r\n`).join("");
  const expected = prepareSnapshot(input, shop);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  vi.stubEnv("RMS_MCP_OAUTH_PASSCODE", passcode);
  vi.stubEnv("RMS_MCP_API_KEY", "test-existing-api-key");
  vi.stubEnv("RPP_SNAPSHOT_ENABLED", "1");
  vi.stubEnv("RPP_SNAPSHOT_SHOP", shop);
  vi.stubEnv("RPP_SNAPSHOT_INGEST_TOKEN", "a".repeat(64));
  const approval = { origin, challenge, snapshotId: expected.id, expiresAt: new Date(Date.now()+600_000).toISOString() };
  vi.stubEnv("RPP_IMPORT_APPROVAL", JSON.stringify(approval));
  const server = buildApp(() => ({ root, shop })).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing_port");
    const base = "http://127.0.0.1:" + address.port;
    const request = (path: string, options: RequestInit = {}) => fetch(base+path, options);
    const post = (path: string, fields: Record<string,string>) => request(path, {
      method: "POST", body: new URLSearchParams(fields), redirect: "manual"
    });
    const rpc = (token: string | null, method: string, params?: object) => request("/mcp", {
      method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: "Bearer " + token } : {}) }
    });
    const json = async (response: Response) => {
      const body = await response.text();
      return JSON.parse(body.startsWith("event:") ? body.split(/\r?\n/).find(l=>l.startsWith("data: "))!.slice(6) : body);
    };
    const payload = JSON.stringify(input);
    expect(Buffer.byteLength(payload)).toBeGreaterThan(100 * 1024);
    const call = (token: string | null, name: string, args: object) => rpc(token, "tools/call", { name, arguments: args });
    expect((await call(null, "rpp_snapshot_import_preview", { payload: "{}" })).status).toBe(401);
    expect((await call(null, "rpp_snapshot_import_preview", { payload })).status).toBe(413);
    expect(await json(await call("test-existing-api-key", "rpp_snapshot_import_preview", { payload:"{}" })))
      .toMatchObject({ error: expect.any(Object) });

    const reg = await request("/oauth/register", { method:"POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({ redirect_uris: [RPP_IMPORT_CALLBACK] }) });
    const generalClient = (await reg.json()).client_id;
    const authorize = (overrides: Record<string,string>={}) => request("/oauth/authorize?" + new URLSearchParams({
      response_type: "code", client_id: RPP_IMPORT_CLIENT, redirect_uri: RPP_IMPORT_CALLBACK,
      code_challenge: challenge, code_challenge_method: "S256", resource, scope: RPP_IMPORT_SCOPE, ...overrides
    }));
    expect((await authorize({ client_id: generalClient })).status).toBe(403);
    expect((await authorize({ resource: origin+"/other" })).status).toBe(403);
    expect((await authorize({ code_challenge: "a".repeat(43) })).status).toBe(403);
    vi.stubEnv("RPP_IMPORT_APPROVAL", "");
    expect((await authorize()).status).toBe(403);
    vi.stubEnv("RPP_IMPORT_APPROVAL", JSON.stringify(approval));
    const html = await (await authorize()).text();
    const stateToken = /name="state_token" value="([^"]+)"/.exec(html)?.[1];
    expect(stateToken).toBeTruthy();
    const consent = await post("/oauth/authorize", { state_token: stateToken!, passcode });
    const code = new URL(consent.headers.get("location")!).searchParams.get("code")!;
    const fields = { grant_type: "authorization_code", code, client_id: RPP_IMPORT_CLIENT, redirect_uri: RPP_IMPORT_CALLBACK, resource };
    expect((await post("/oauth/token", { ...fields, code_verifier: "a".repeat(43) })).status).toBe(400);
    const issued = await post("/oauth/token", { ...fields, code_verifier: verifier });
    expect(issued.status).toBe(200);
    const { access_token: token } = await issued.json();
    expect((await post("/oauth/token", { ...fields, code_verifier: verifier })).status).toBe(400);
    expect((await authorize()).status).toBe(403);
    const list = await json(await rpc(token, "tools/list"));
    expect(list.result.tools.map((tool: {name:string})=>tool.name).sort())
      .toEqual(["rpp_snapshot_import", "rpp_snapshot_import_preview"]);
    expect((await request("/rpp/snapshots", {method:"POST",headers:{
      "Content-Type":"application/octet-stream",authorization:"Bearer "+token},body:payload})).status).toBe(401);
    const tool = async (name: string, args: object) => {
      const result = await json(await call(token,name,args));
      const message = result.result?.content?.[0]?.text;
      return message ? JSON.parse(message) : result;
    };
    const previewTool = "rpp_snapshot_import_preview", importTool = "rpp_snapshot_import";
    for (const invalid of [{...input,shop:"other-store"},{...input,files:{}}])
      expect(await tool(previewTool,{payload:JSON.stringify(invalid)})).toMatchObject({ok:false});
    const preview = await tool(previewTool,{payload});
    expect(preview).toMatchObject({ok:true,duplicate:false,metadata:{snapshotId:expected.id,
      files:[{rows:1},{rows:1},{rows:2001},{rows:1},{rows:0}]}});
    expect(await readdir(root)).toEqual([]);
    const commit = {payload,previewId:preview.previewId,confirmImport:true};
    expect(await json(await call(token,importTool,{...commit,confirmImport:false})))
      .toMatchObject({result:{isError:true}});
    const modified = capture();
    modified.files.item_report.csvText += "\n";
    expect(await tool(importTool,{...commit,payload:JSON.stringify(modified)})).toMatchObject({ok:false,reason:"preview_mismatch"});
    expect(await readdir(root)).toEqual([]);
    // Simulate a lost response after the request reached storage and a manual retry.
    await call(token,importTool,commit).then(response=>response.arrayBuffer());
    expect(await tool(importTool,commit)).toMatchObject({ok:true,duplicate:true,id:expected.id});
    expect(await readdir(root)).toEqual([expected.id+".json"]);
    expect(await tool(previewTool,{payload})).toMatchObject({ok:true,duplicate:true});
    vi.stubEnv("RPP_IMPORT_APPROVAL", "");
    expect((await call(token,previewTool,{payload:"{}"})).status).toBe(401);
  } finally {
    server.close();
    await rm(root,{recursive:true,force:true});
  }
}, 20_000);
