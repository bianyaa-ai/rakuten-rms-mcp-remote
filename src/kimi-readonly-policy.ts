/** Fail-closed KIMI policy. This module is NOT an authentication boundary on its own.
 * Apply to the authenticated read-only MCP resource before dispatch.
 * Allowlist entries must be independently audited for customer-data leakage.
 */
const allowed = new Set([
  'rms_health',
  'rms_daily_sales',
  'rms_product_ranking',
  'rms_search_products',
  'rms_get_inventory',
  'rms_bulk_get_inventory',
]);

// rms_get_product_sales_quantity deliberately excluded: it calls the order API
// and its single-product result includes matched_order_numbers.
export function isReadonlyTool(name: unknown): name is string {
  return typeof name === 'string' && allowed.has(name);
}

export function filterReadonlyTools<T extends { name: string }>(tools: readonly T[]): T[] {
  return tools.filter(tool => isReadonlyTool(tool.name));
}

/** Validate exact server-recognized tool name, not a client-provided scope. */
export function assertReadonlyToolCall(params: unknown): void {
  if (typeof params !== 'object' || params === null || Array.isArray(params)
      || !Object.hasOwn(params, 'name')
      || !isReadonlyTool((params as { name?: unknown }).name)) {
    throw new Error('Tool not permitted on read-only endpoint');
  }
}

export async function dispatchReadonlyTool<T>(
  params: unknown,
  dispatch: (params: unknown) => T | Promise<T>,
): Promise<T> {
  assertReadonlyToolCall(params);
  return await dispatch(params);
}
