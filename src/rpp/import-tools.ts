import { createHash, randomUUID } from "node:crypto";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { RPP_IMPORT_CLIENT, verifiedImportToken } from "./import-auth.js";
import { snapshotConfig, snapshotMeta, type SnapshotConfig } from "./snapshot-access.js";
import { ingestSnapshot, snapshotAdmission } from "./snapshot-ingest.js";
import { prepareSnapshot, readSnapshot, type SnapshotInput, type PreparedSnapshot } from "./snapshot.js";

const payload = z.string().min(1).max(1_000_000);
const previewId = z.uuid();
const PREVIEW_LIFETIME_MS = 5 * 60_000;
// One approved token and one preview per service instance. No raw payload is retained.
let preview: { id: string; owner: string; snapshotId: string; expiresAt: number } | undefined;

function response(value: object, success: boolean) {
  return { isError: !success, content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}
const failure = (reason: string) => response({ ok: false, reason }, false);
const fingerprint = (token: string) => createHash("sha256").update(token).digest("hex");

function authorize(auth: AuthInfo | undefined, config: SnapshotConfig | null) {
  const live = auth?.clientId === RPP_IMPORT_CLIENT ? verifiedImportToken(auth.token) : null;
  const snapshotId = live?.extra?.rppSnapshotId;
  return config && auth && typeof snapshotId === "string" ? { config, snapshotId, owner: fingerprint(auth.token) } : null;
}

function prepare(text: string, shop: string): { input: SnapshotInput; prepared: PreparedSnapshot } | null {
  if (Buffer.byteLength(text) > 1_000_000) return null;
  try {
    const input = JSON.parse(text);
    return { input, prepared: prepareSnapshot(input, shop) };
  } catch {
    return null;
  }
}

function audit(action: string, outcome: string, snapshotId: string) {
  console.info(JSON.stringify({ event: "rpp_snapshot_import", action, outcome, client: RPP_IMPORT_CLIENT, snapshotId }));
}

export function createRppImportServer(getConfig = snapshotConfig) {
  const server = new McpServer({ name: "rakuten-rms-mcp-remote", version: "0.1.0" });
  server.registerTool("rpp_snapshot_import_preview", {
    description: "Validate a pre-approved five-file RPP snapshot and return compact metadata without saving.",
    inputSchema: z.strictObject({ payload }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  }, async ({ payload: text }, ctx) => {
    const grant = authorize(ctx.http?.authInfo, getConfig());
    if (!grant) return failure("insufficient_scope");
    const data = prepare(text, grant.config.shop);
    if (!data || data.prepared.id !== grant.snapshotId) {
      audit("preview", "snapshot_rejected", grant.snapshotId);
      return failure("invalid_or_unapproved_snapshot");
    }
    try {
      const { decision, capacity } = await snapshotAdmission(grant.config, data.prepared, new Date());
      if (decision && !decision.ok) {
        audit("preview", decision.reason, grant.snapshotId);
        return failure(decision.reason);
      }
      if (!authorize(ctx.http?.authInfo, getConfig())) return failure("insufficient_scope");
      const now = Date.now();
      // Concurrent previews of the identical batch reuse a receipt, so one
      // operator's preview cannot invalidate another in-flight read.
      if (preview?.owner !== grant.owner || preview.snapshotId !== data.prepared.id || preview.expiresAt <= now) {
        preview = { id: randomUUID(), owner: grant.owner, snapshotId: data.prepared.id,
          expiresAt: now + PREVIEW_LIFETIME_MS };
      }
      audit("preview", "validated", grant.snapshotId);
      return response({ ok: true, previewId: preview.id, duplicate: decision?.duplicate ?? false, capacity,
        metadata: snapshotMeta(data.prepared) }, true);
    } catch {
      audit("preview", "storage_unavailable", grant.snapshotId);
      return failure("storage_unavailable");
    }
  });
  server.registerTool("rpp_snapshot_import", {
    description: "Save exactly the approved five-file snapshot after a preview and explicit local confirmation.",
    inputSchema: z.strictObject({ payload, previewId, confirmImport: z.literal(true) }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  }, async ({ payload: text, previewId: id }, ctx) => {
    const grant = authorize(ctx.http?.authInfo, getConfig());
    if (!grant) return failure("insufficient_scope");
    const receipt = preview;
    if (!receipt || receipt.id !== id || receipt.owner !== grant.owner || receipt.expiresAt <= Date.now()) {
      audit("commit", "preview_required", grant.snapshotId);
      return failure("preview_required");
    }
    const data = prepare(text, grant.config.shop);
    if (!data || data.prepared.id !== receipt.snapshotId || data.prepared.id !== grant.snapshotId) {
      audit("commit", "preview_mismatch", grant.snapshotId);
      return failure("preview_mismatch");
    }
    try {
      const result = await ingestSnapshot(grant.config, data.input, new Date(), () =>
        Boolean(authorize(ctx.http?.authInfo, getConfig())) && receipt.expiresAt > Date.now());
      if (!result.ok) {
        audit("commit", result.reason, grant.snapshotId);
        return failure(result.reason);
      }
      audit("commit", result.duplicate ? "duplicate" : "saved", result.id);
      const stored = result.duplicate ? await readSnapshot(grant.config.root, result.id, grant.config.shop) : data.prepared;
      return response({ ...result, metadata: snapshotMeta(stored) }, true);
    } catch {
      audit("commit", "storage_unavailable", grant.snapshotId);
      return failure("storage_unavailable");
    }
  });
  return server;
}
