/** Fail-closed policy for the future authenticated read-only MCP endpoint.
 * Never use client-supplied scopes to select this policy.
 * The caller must apply this guard before dispatch, on every request.
 */
const allowed = new Set([
  'rms_health',
  'rms_daily_sales',
  'rms_product_ranking',
  'rms_get_product_sales_quantity',
  'rms_search_products',
  'rms_get_inventory',
  'rms_bulk_get_inventory',
]);

export function isReadonlyTool(name: unknown): name is string {
  return typeof name === 'string' && allowed.has(name);
}

export function filterReadonlyTools<T extends { name: string }>(tools: readonly T[]): T[] {
  return tools.filter(tool => isReadonlyTool(tool.name));
}

/** Throws before dispatch for unknown, malformed or non-allowlisted calls. */
export function assertReadonlyToolCall(params: unknown): void {
  if (typeof params !== 'object' || params === null || Array.isArray(params)
      || !Object.hasOwn(params, 'name')
      || !isReadonlyTool((params as { name?: unknown }).name)) {
    throw new Error('Tool not permitted on read-only endpoint');
  }
}

/** Server-side dispatch wrapper; authorization precedes handler invocation. */
export async function dispatchReadonlyTool<T>(
  params: unknown,
  dispatch: (params: unknown) => T | Promise<T>,
): Promise<T> {
  assertReadonlyToolCall(params);
  return await dispatch(params);
}
