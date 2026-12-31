import { registerPointTools } from './store-point/index.js';
import { registerBulkPriceTools } from './bulk-price.js';
import { registerBulkTitleTools } from './bulk-title/index.js';
import { registerItemCouponTools } from './coupon-item.js';
import { registerCouponFullTools } from './coupon-full.js';
import { registerProductTools } from './product-create.js';
import { registerBudgetTools } from './rpp/budget.js';
import { registerSnapshotTools } from './rpp/snapshot-tools.js';
import { createServer as createRmsServer } from 'rakuten-rms-mcp';
import { ensureRetryPatchApplied } from './core-patch.js';
import { guardDangerousTools } from './dangerous.js';
import { registerContentsTools } from './contents/index.js';
import { registerRppTools } from './rpp/index.js';
import { registerProductSalesQuantityTool, registerProductSalesSnapshotJsonTool } from './product-sales-quantity.js';
import { registerInventoryFixTools, registerInventoryJsonTool } from './inventory-fix.js';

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
  ensureRetryPatchApplied();
  const server = createRmsServer();
  guardDangerousTools(server);
  registerInventoryFixTools(server);
  registerInventoryJsonTool(server);
  registerContentsTools(server);
  registerRppTools(server); // local, read-only RPP CSV analysis (no Rakuten calls)
  registerSnapshotTools(server);
  registerBudgetTools(server);
  registerProductTools(server);
  registerCouponFullTools(server);
  registerItemCouponTools(server);
  registerBulkTitleTools(server);
  registerBulkPriceTools(server);
  registerPointTools(server);
  registerProductSalesQuantityTool(server);
  registerProductSalesSnapshotJsonTool(server);
  return server;
}
