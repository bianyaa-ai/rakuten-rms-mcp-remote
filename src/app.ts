import { createDashboardSalesHandler } from './dashboard-sales.js';
import type { SnapshotConfig } from './rpp/snapshot-access.js';
import { createRppImportServer } from "./rpp/import-tools.js";
import { RPP_IMPORT_CLIENT, verifiedImportToken } from "./rpp/import-auth.js";
import { mountRppDashboard } from "./rpp/dashboard.js";
import { mountPointBridge } from './store-point/bridge.js';
import { mountBudgetBridge } from './rpp/budget-bridge.js';
import { mountSnapshotIngest } from './rpp/snapshot-ingest.js';
import { mountCaptureBridge } from './rpp/capture-bridge.js';
import {
  hostHeaderValidation,
  getOAuthProtectedResourceMetadataUrl,
  requireBearerAuth,
} from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  authorizeGet,
  authorizePost,
  oauthAuthorizationServerMetadata,
  oauthProtectedResourceMetadata,
  registerClient,
  resourceBaseUrl,
  tokenEndpoint,
  tokenVerifier,
} from './oauth.js';
import { createUnifiedServer } from './server.js';

function hostFromUrl(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const withScheme = raw.includes('://') ? raw : `https://${raw}`;
    return new URL(withScheme).hostname;
  } catch {
    return raw.trim().split(':')[0] || undefined;
  }
}

function parseAllowedHosts(): string[] {
  const hosts = new Set<string>(['localhost', '127.0.0.1']);

  const raw = process.env.ALLOWED_HOSTS?.trim();
  if (raw) {
    for (const part of raw.split(',')) {
      const h = part.trim();
      if (h) hosts.add(h);
    }
  }

  // Vercel sets these at runtime — avoid requiring ALLOWED_HOSTS on first deploy
  for (const key of ['VERCEL_URL', 'VERCEL_BRANCH_URL', 'VERCEL_PROJECT_PRODUCTION_URL']) {
    const h = hostFromUrl(process.env[key]);
    if (h) hosts.add(h);
  }

  return [...hosts];
}

/**
 * SDK `requireBearerAuth` + path-aware `resource_metadata` URL (RFC 9728).
 * Host is derived per request so we stay simple without PUBLIC_BASE_URL.
 */
function mcpBearerAuth(req: Request, res: Response, next: NextFunction): void {
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(
    new URL(`${resourceBaseUrl(req)}/mcp`),
  );
  void requireBearerAuth({
    verifier: tokenVerifier,
    resourceMetadataUrl,
  })(req, res, next);
}

export function buildApp(importConfig?: () => SnapshotConfig | null) {
  const app = express();

  // Needed behind Vercel / reverse proxies for correct https + host in OAuth metadata
  app.set('trust proxy', 1);
  app.use(hostHeaderValidation(parseAllowedHosts()));
  const parseDefaultJson = express.json();
  const parseApprovedImport = express.json({ limit: "2mb", inflate: false });
  app.use((req, res, next) => {
    const auth = req.get("authorization");
    const approved = req.method === "POST" && (req.path === "/mcp" || req.path === "/mcp/") &&
      auth?.startsWith("Bearer ") && verifiedImportToken(auth.slice(7));
    // The existing 100 KB JSON limit remains in force for every other request.
    if (!approved) {
      parseDefaultJson(req, res, next);
      return;
    }
    parseApprovedImport(req, res, (error?: { status?: number }) => {
      if (!error) {
        next();
        return;
      }
      const status = error.status === 413 ? 413 : error.status === 415 ? 415 : 400;
      res.status(status).json({ error: "invalid_import_body" });
    });
  });

  // Urlencoded form for /oauth/authorize POST (passcode form)
  app.use(express.urlencoded({ extended: false }));

  app.get('/health', (_req, res) => {
    res.type('text').send('ok');
  });

  app.get('/.well-known/oauth-authorization-server', oauthAuthorizationServerMetadata);
  // Root + path-aware (/.well-known/oauth-protected-resource/mcp) for RFC 9728 clients
  app.get('/.well-known/oauth-protected-resource', oauthProtectedResourceMetadata);
  app.get('/.well-known/oauth-protected-resource/mcp', oauthProtectedResourceMetadata);
  app.post('/oauth/register', registerClient);
  app.get('/oauth/authorize', authorizeGet);
  app.post('/oauth/authorize', authorizePost);
  app.post('/oauth/token', (req, res) => tokenEndpoint(req, res, importConfig?.()?.root));

  app.all('/dashboard/sales', createDashboardSalesHandler());
  mountSnapshotIngest(app);
  mountCaptureBridge(app);
  mountRppDashboard(app);
  mountBudgetBridge(app);
  mountPointBridge(app);
  const mcpHandler = createMcpHandler(createUnifiedServer);
  const node = toNodeHandler(mcpHandler);
  const intakeNode = toNodeHandler(createMcpHandler(() => createRppImportServer(importConfig)));

  const mcpMount = (req: Request, res: Response) => {
    const handler = (req as Request & { auth?: { clientId: string } }).auth?.clientId === RPP_IMPORT_CLIENT ? intakeNode : node;
    void handler(req, res, req.body);
  };

  // Bearer only on /mcp (OAuth AS routes stay public)
  app.all('/mcp', mcpBearerAuth, mcpMount);
  app.all('/mcp/', mcpBearerAuth, mcpMount);

  return app;
}

// Vercel Express entry looks for src/app.ts default export
export default buildApp();

