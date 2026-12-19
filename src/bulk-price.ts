import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createApis } from 'rakuten-rms-mcp';

const price = z.string().regex(/^[1-9][0-9]{0,8}$/);
const row = z.object({
  manageNumber: z.string().min(1).max(32).regex(/^[a-zA-Z0-9_-]+$/),
  variantId: z.string().min(1).max(100),
  expectedPrice: price,
  newPrice: price,
}).strict();
const schema = z.object({
  updates: z.array(row).min(1).max(100),
  confirm: z.literal(true),
}).strict();

type Product = { manageNumber?: string; variants?: Record<string, { standardPrice?: string }> };
const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

/**
 * Preflight every SKU before the first write. Writes are deliberately sequential
 * and are never automatically retried because a timeout can leave the outcome unknown.
 */
export async function bulkUpdatePrice(input: z.infer<typeof schema>) {
  const seen = new Set<string>();
  for (const item of input.updates) {
    const key = item.manageNumber + '\\0' + item.variantId;
    if (seen.has(key)) throw new Error('Duplicate manageNumber / variantId: ' + item.manageNumber + ' / ' + item.variantId);
    seen.add(key);
    if (item.expectedPrice === item.newPrice) throw new Error('No-op price row: ' + item.manageNumber + ' / ' + item.variantId);
  }

  const api = createApis();
  const preflight: Array<{ manageNumber: string; variantId: string; oldPrice: string; newPrice: string }> = [];
  for (const item of input.updates) {
    const product = await api.item.get(item.manageNumber) as Product;
    if (product.manageNumber !== item.manageNumber) throw new Error('Manage number readback mismatch: ' + item.manageNumber);
    const current = product.variants?.[item.variantId]?.standardPrice;
    if (typeof current !== 'string' || current !== item.expectedPrice) {
      throw new Error('Preflight price mismatch: ' + item.manageNumber + ' / ' + item.variantId +
        ' expected=' + item.expectedPrice + ' actual=' + String(current));
    }
    preflight.push({ manageNumber: item.manageNumber, variantId: item.variantId, oldPrice: current, newPrice: item.newPrice });
  }

  const results: Array<Record<string, string>> = [];
  for (const item of preflight) {
    try {
      await api.item.patch(item.manageNumber, {
        variants: { [item.variantId]: { standardPrice: item.newPrice } },
      });
      const check = await api.item.get(item.manageNumber) as Product;
      const actual = check.variants?.[item.variantId]?.standardPrice;
      if (check.manageNumber !== item.manageNumber || actual !== item.newPrice) {
        results.push({ manageNumber: item.manageNumber, variantId: item.variantId, status: 'readback_mismatch', expected: item.newPrice, actual: String(actual) });
        return { completed: false, stopped: true, reason: 'Readback mismatch; remaining rows were not attempted. Verify RMS before retrying.', results };
      }
      results.push({ manageNumber: item.manageNumber, variantId: item.variantId, status: 'verified', oldPrice: item.oldPrice, newPrice: item.newPrice });
    } catch (error) {
      results.push({ manageNumber: item.manageNumber, variantId: item.variantId, status: 'outcome_unknown', error: String(error).slice(0, 500) });
      return { completed: false, stopped: true, reason: 'Write outcome may be unknown; no automatic retry. Read RMS before retrying. Remaining rows were not attempted.', results };
    }
  }
  return { completed: true, stopped: false, count: results.length, results };
}

export function registerBulkPriceTools(server: McpServer): void {
  server.registerTool('rms_bulk_update_price', {
    title: 'Bulk update product prices',
    description: '最大100 SKUの価格を一括変更。全SKUの現在価格を事前照合し、confirm=trueの明示承認後に順次PATCH。各SKUを再取得して照合。失敗時は停止し、自動再送しない。expectedPriceは変更前価格。',
    inputSchema: schema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async input => {
    try {
      return output(await bulkUpdatePrice(input));
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: String(error) }] };
    }
  });
}
