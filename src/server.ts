import { McpServer } from '@modelcontextprotocol/server';
import { registerRmailTools } from './rmail/tools.js';
import { registerBudgetTools } from './rpp/budget.js';
import { registerSnapshotTools } from './rpp/snapshot-tools.js';
import { createServer as createRmsServer } from 'rakuten-rms-mcp';
import { ensureRetryPatchApplied } from './core-patch.js';
import { guardDangerousTools } from './dangerous.js';
import { registerContentsTools } from './contents/index.js';
import { registerRppTools } from './rpp/index.js';

/**
 * The single McpServer for /mcp: existing RMS tools from the core package
 * plus the Contents / R-Cabinet tools. Used as the factory passed to
 * createMcpHandler, so all tools are registered before any request is served.
 *
 * Contents / R-Cabinet writes are always available (per-operation safeguards
 * live in each tool). Dangerous RMS tools (order cancel, delete_*) are
 * guarded individually, see dangerous.ts.
 */
export function createUnifiedServer() {
  if (process.env.RMAIL_PILOT_ONLY === '1') {
    const server = new McpServer({name:'rmail-pilot',version:'0.1.0'});
    registerRmailTools(server);
    return server;
  }
  ensureRetryPatchApplied();
  const server = createRmsServer();
  guardDangerousTools(server);
  registerContentsTools(server);
  registerRppTools(server); // local, read-only RPP CSV analysis (no Rakuten calls)
  registerSnapshotTools(server);
  registerBudgetTools(server);
  registerRmailTools(server);
  return server;
}
