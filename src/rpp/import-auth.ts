import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, openSync } from "node:fs";
import { join } from "node:path";
import type { AuthInfo } from "@modelcontextprotocol/server";

export const RPP_IMPORT_CLIENT = "rpp-windows-import";
export const RPP_IMPORT_SCOPE = "rpp:import";
export const RPP_IMPORT_CALLBACK = "http://127.0.0.1:43185/callback";

type Approval = { challenge: string; snapshotId: string; resource: string; expiresAt: number };
let issuedChallenge: string | undefined;
let credential: { token: string; approval: Approval; expiresAt: number } | undefined;

export function importApproval(now = Date.now()): Approval | null {
  const raw = process.env.RPP_IMPORT_APPROVAL;
  if (process.env.RPP_SNAPSHOT_ENABLED !== "1" || !raw || raw.length > 1024) return null;
  try {
    const { challenge, snapshotId, origin, expiresAt } = JSON.parse(raw);
    if (typeof challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
        typeof snapshotId !== "string" || !/^[a-f0-9]{64}$/.test(snapshotId) ||
        typeof origin !== "string" || typeof expiresAt !== "string") return null;
    const url = new URL(origin);
    const expiry = Date.parse(expiresAt);
    if (url.protocol !== "https:" || url.origin !== origin || !Number.isFinite(expiry) ||
        expiry <= now || expiry - now > 60 * 60_000) return null;
    return { challenge, snapshotId, resource: origin + "/mcp", expiresAt: expiry };
  } catch {
    return null;
  }
}

export function validImportRequest(challenge: string, resource: string) {
  const approval = importApproval();
  return Boolean(approval && approval.challenge === challenge && approval.resource === resource &&
    issuedChallenge !== challenge);
}

export function issueImportToken(challenge: string, resource: string, approvalRoot = "/data") {
  const approval = importApproval();
  if (!approval || !validImportRequest(challenge, resource)) return null;
  // The existing persistent volume holds only an empty consumption marker.
  // Claim before issuing the token, including when requests reach separate processes.
  try {
    const marker = openSync(join(approvalRoot, ".rpp-import-consumed-" + approval.challenge), "wx", 0o600);
    try { fsyncSync(marker); }
    finally { closeSync(marker); }
    if (process.platform !== "win32") {
      const dir = openSync(approvalRoot, "r");
      try { fsyncSync(dir); }
      finally { closeSync(dir); }
    }
  } catch {
    return null;
  }
  const expiresAt = Math.min(approval.expiresAt, Date.now() + 10 * 60_000);
  if (expiresAt <= Date.now()) return null;
  issuedChallenge = challenge;
  credential = { token: randomBytes(32).toString("base64url"), approval, expiresAt };
  return { access_token: credential.token, token_type: "Bearer",
    expires_in: Math.floor((expiresAt - Date.now()) / 1000), scope: RPP_IMPORT_SCOPE };
}

export function verifiedImportToken(token: string): AuthInfo | null {
  const active = credential;
  const current = importApproval();
  if (!current || !active || active.expiresAt <= Date.now() || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      !timingSafeEqual(Buffer.from(active.token), Buffer.from(token)) ||
      JSON.stringify(active.approval) !== JSON.stringify(current)) return null;
  return { token, clientId: RPP_IMPORT_CLIENT, scopes: [RPP_IMPORT_SCOPE], expiresAt: Math.floor(active.expiresAt / 1000),
    extra: { rppSnapshotId: current.snapshotId } };
}

export function resetImportGrantForTests() {
  credential = undefined;
  issuedChallenge = undefined;
}
