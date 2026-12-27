import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createApis } from 'rakuten-rms-mcp';

type Row = { manageNumber: string; variantId: string; quantity: number | null; updated: string | null; status: 'IN_STOCK' | 'OUT_OF_STOCK' | 'ERROR'; error?: string };
type Pair = { manageNumber: string; variantId: string };
type Product = { manageNumber?: unknown; variants?: unknown };
type Api = {
  bulkGetProducts: (numbers: string[]) => Promise<unknown>;
  getProduct: (number: string) => Promise<unknown>;
  bulkGetInventory: (pairs: Pair[]) => Promise<unknown>;
};
const PRODUCT_CHUNK = 100;
const INVENTORY_CHUNK = 100;
const MAX_PRODUCTS = 100;
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const errorMessage = (e: unknown) => e instanceof Error ? e.message.slice(0, 220) : String(e).slice(0, 220);
function validQty(x: unknown): x is number { return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0; }
function candidates(raw: unknown): Product[] {
  if (Array.isArray(raw)) return raw.filter(isObject);
  if (!isObject(raw)) return [];
  if (Array.isArray(raw.results)) return raw.results.filter(isObject).map(p => isObject(p.item) ? p.item : p);
  return [raw];
}
function variants(product: Product, expected: string): string[] {
  if (product.manageNumber !== expected || !isObject(product.variants)) return [];
  const keys = Object.keys(product.variants);
  if (!keys.length || keys.some(k => !k.trim())) return [];
  return keys;
}
function normalizeInventory(raw: unknown): unknown[] {
  if (isObject(raw) && Array.isArray(raw.inventories)) return raw.inventories;
  if (Array.isArray(raw)) return raw;
  throw new Error('Invalid inventories bulk response');
}
function issueRow(mn: string, variant: string, error: string): Row {
  return { manageNumber: mn, variantId: variant, quantity: null, updated: null, status: 'ERROR', error };
}
export async function resolveInventory(manageNumbers: string[], api: Api) {
  if (!manageNumbers.length || manageNumbers.length > MAX_PRODUCTS || manageNumbers.some(n => !n || !n.trim())) {
    throw new Error('Supply 1-100 nonempty manage numbers.');
  }
  const unique = [...new Set(manageNumbers)];
  const products = new Map<string, Product>();
  const errors = new Map<string, string>();
  // One authoritative bulk request; only missing products in a successful response
  // may use exact items.get. Any thrown error stops additional RMS calls.
  let abortReason: string | undefined;
  for (let start = 0; start < unique.length; start += PRODUCT_CHUNK) {
    const chunk = unique.slice(start, start + PRODUCT_CHUNK);
    try {
      const raw = await api.bulkGetProducts(chunk);
      if (!Array.isArray(raw) && !(isObject(raw) && Array.isArray(raw.results))) {
        throw new Error('Invalid items bulk response');
      }
      for (const entry of candidates(raw)) {
        if (typeof entry.manageNumber === 'string' && chunk.includes(entry.manageNumber)) {
          if (products.has(entry.manageNumber)) errors.set(entry.manageNumber, 'Duplicate item in bulk-get response');
          else products.set(entry.manageNumber, entry);
        }
      }
      for (const mn of chunk) {
        if (!products.has(mn)) {
          try {
            const single = await api.getProduct(mn);
            const parsed = candidates(single).find(p => p.manageNumber === mn);
            if (parsed) products.set(mn, parsed);
            else errors.set(mn, 'PRODUCT_NOT_FOUND_OR_INVALID');
          } catch (e) {
            abortReason = 'ITEM_GET_ERROR: ' + errorMessage(e);
            break;
          }
        }
      }
    } catch (e) {
      abortReason = 'BULK_PRODUCT_ERROR: ' + errorMessage(e);
    }
    if (abortReason) break;
  }
  if (abortReason) {
    for (const mn of unique) errors.set(mn, abortReason);
  }
  const expected: Pair[] = [];
  const output = new Map<string, Row>();
  for (const mn of unique) {
    if (errors.has(mn)) { output.set(mn + '\0-', issueRow(mn, '-', errors.get(mn)!)); continue; }
    const product = products.get(mn);
    if (!product) { output.set(mn + '\0-', issueRow(mn, '-', 'PRODUCT_NOT_FOUND')); continue; }
    const keys = variants(product, mn);
    if (!keys.length) { output.set(mn + '\0-', issueRow(mn, '-', 'VARIANTS_MISSING_OR_INVALID')); continue; }
    for (const variantId of keys) expected.push({ manageNumber: mn, variantId });
  }
  let inventoryAbort: string | undefined;
  for (let start = 0; start < expected.length; start += INVENTORY_CHUNK) {
    const batch = expected.slice(start, start + INVENTORY_CHUNK);
    if (inventoryAbort) {
      for (const p of batch) output.set(p.manageNumber + '\0' + p.variantId, issueRow(p.manageNumber, p.variantId, inventoryAbort));
      continue;
    }
    try {
      const found = normalizeInventory(await api.bulkGetInventory(batch));
      const allowed = new Set(batch.map(p => p.manageNumber + '\0' + p.variantId));
      const seen = new Set<string>();
      for (const entry of found) {
        if (!isObject(entry) || typeof entry.manageNumber !== 'string' || typeof entry.variantId !== 'string') continue;
        const key = entry.manageNumber + '\0' + entry.variantId;
        if (!allowed.has(key) || seen.has(key)) {
          if (allowed.has(key)) output.set(key, issueRow(entry.manageNumber, entry.variantId, 'DUPLICATE_INVENTORY_RESPONSE'));
          continue;
        }
        seen.add(key);
        if (!validQty(entry.quantity)) {
          output.set(key, issueRow(entry.manageNumber, entry.variantId, 'INVALID_OR_MISSING_QUANTITY'));
          continue;
        }
        output.set(key, {
          manageNumber: entry.manageNumber, variantId: entry.variantId, quantity: entry.quantity,
          updated: typeof entry.updated === 'string' ? entry.updated : null,
          status: entry.quantity === 0 ? 'OUT_OF_STOCK' : 'IN_STOCK'
        });
      }
      for (const p of batch) {
        const key = p.manageNumber + '\0' + p.variantId;
        if (!output.has(key)) output.set(key, issueRow(p.manageNumber, p.variantId, 'INVENTORY_NOT_RETURNED'));
      }
    } catch (e) {
      // Do not interpret a failed inventory call as out of stock; no automatic retry.
      inventoryAbort = 'BULK_INVENTORY_ERROR: ' + errorMessage(e);
      for (const p of batch) output.set(p.manageNumber + '\0' + p.variantId, issueRow(p.manageNumber, p.variantId, inventoryAbort));
    }
  }
  const rows = unique.flatMap(mn => {
    if (errors.has(mn)) return [output.get(mn + '\0-') ?? issueRow(mn, '-', errors.get(mn)!)];
    const product = products.get(mn);
    const keys = product ? variants(product, mn) : [];
    return keys.length ? keys.map(k => output.get(mn + '\0' + k)!) : [output.get(mn + '\0-') ?? issueRow(mn, '-', 'UNKNOWN_ERROR')];
  });
  return { rows, summary: {
    requestedProducts: unique.length, skuCount: expected.length,
    inStock: rows.filter(r => r.status === 'IN_STOCK').length,
    outOfStock: rows.filter(r => r.status === 'OUT_OF_STOCK').length,
    errors: rows.filter(r => r.status === 'ERROR').length,
    complete: rows.every(r => r.status !== 'ERROR'),
  }};
}
function displayCell(x: unknown): string { return String(x ?? '-').replace(/[\r\n|]/g, ' ').slice(0, 220); }
function markdown(rows: Row[], summary: Record<string, unknown>): string {
  return [
    '# 在庫情報',
    '| manageNumber | variantId | quantity | updated | status | error |',
    '|---|---|---:|---|---|---|',
    ...rows.map(r => '| ' + [r.manageNumber, r.variantId, r.quantity ?? '-', r.updated?.slice(0, 16) ?? '-', r.status, r.error ?? '-'].map(displayCell).join(' | ') + ' |'),
    '',
    'summary: ' + JSON.stringify(summary)
  ].join('\n');
}
// The pinned upstream exports createApis, not RmsClient. Construct a dedicated
// instance of that client's class so this read-only tool has exactly one attempt.
// Other RMS tools keep their existing retry policy.
export function createInventoryApis() {
  const { client } = createApis();
  const Client = client.constructor as new (
    config: typeof client.config, options: { retryAttempts: number }
  ) => typeof client;
  return createApis(new Client(client.config, { retryAttempts: 1 }));
}
export function registerInventoryFixTools(server: McpServer): void {
  const registry = (server as unknown as { _registeredTools: Record<string, { update: (o: { callback: (...args: any[]) => unknown; description?: string }) => void }> })._registeredTools;
  const registered = registry?.rms_get_inventory;
  if (!registered) throw new Error('Existing rms_get_inventory not registered; refusing to start.');
  registered.update({
    description: '指定した商品管理番号からitems.bulk.get / items.getのvariantsキーを完全一致で取得し、SKU在庫を一括照会する。複数SKU対応。欠品（quantity=0）と取得エラー（null）を区別。読み取り専用。',
    callback: async ({ item_urls }: { item_urls: string[] }) => {
      try {
        const { item, inventory } = createInventoryApis();
        const data = await resolveInventory(item_urls, {
          bulkGetProducts: numbers => item.bulkGet(numbers),
          getProduct: number => item.get(number),
          bulkGetInventory: pairs => inventory.bulkGet(pairs),
        });
        return { content: [{ type: 'text' as const, text: markdown(data.rows, data.summary) }] };
      } catch (e) {
        return { isError: true, content: [{ type: 'text' as const, text: '在庫取得エラー: ' + errorMessage(e) }] };
      }
    }
  });
}

export function registerInventoryJsonTool(server: McpServer): void {
  server.registerTool(
    'rms_get_inventory_snapshot_json',
    {
      title: 'Inventory snapshot JSON (read-only)',
      description: '承認済みの商品管理番号1〜100件のSKU在庫を読み取り専用で取得し、ダッシュボード連携用のJSON集計だけを返す。注文情報・購入者情報を含まない。取得エラーを欠品として扱わず、complete=falseで返す。',
      inputSchema: z.object({
        item_urls: z.array(z.string().min(1)).min(1).max(MAX_PRODUCTS)
          .refine(numbers => new Set(numbers).size === numbers.length, '商品管理番号の重複は指定できません')
          .describe('承認済みRMS商品管理番号の完全一致リスト。最大100件。'),
      }),
    },
    async ({ item_urls }) => {
      try {
        const { item, inventory } = createInventoryApis();
        const data = await resolveInventory(item_urls, {
          bulkGetProducts: numbers => item.bulkGet(numbers),
          getProduct: number => item.get(number),
          bulkGetInventory: pairs => inventory.bulkGet(pairs),
        });
        const rows = data.rows.map(row => ({
          manageNumber: row.manageNumber,
          variantId: row.variantId,
          quantity: row.quantity,
          updated: row.updated,
          status: row.status,
        }));
        const snapshot = {
          source: 'rakuten-rms',
          shop: 'IWISS TOOLS',
          definitionId: 'rms-inventory-v1',
          fetchedAt: new Date().toISOString(),
          complete: data.summary.complete,
          summary: data.summary,
          rows,
        };
        return { content: [{ type: 'text' as const, text: JSON.stringify(snapshot) }] };
      } catch (e) {
        return { isError: true, content: [{ type: 'text' as const, text: '在庫スナップショット取得エラー。部分データは出力していません。対象商品と取得状態を確認してください。' }] };
      }
    },
  );
}
