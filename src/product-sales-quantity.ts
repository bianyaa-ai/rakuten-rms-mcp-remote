import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createApis } from 'rakuten-rms-mcp';

const ACTIVE_PROGRESS = [100, 200, 300, 400, 500, 600, 700];
const CHUNK_SIZE = 100;
const CONCURRENCY = 3;
type AnyRecord = Record<string, any>;

function ymd(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
function shiftYmd(value: string, days: number): string {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}
function rmsDatetime(value: string, end: boolean): string {
  return `${value}T${end ? '23:59:59' : '00:00:00'}+0900`;
}
function validYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}


const MAX_PRODUCTS = 100;
const AMOUNT_BASIS = 'priceTaxIncl * units (JPY; before order-level discounts; excludes shipping and fees)';

type Input = { manage_number?: string; manage_numbers?: string[]; start_date?: string; end_date?: string };
type ProductTotal = {
  manage_number: string; matched_orders: number; matched_item_lines: number;
  sales_quantity: number; sales_amount: number; matched_order_numbers: string[];
};
type Api = {
  search: (request: {startDatetime: string; endDatetime: string; dateType: 1; progressList: number[]}) => Promise<unknown>;
  get: (numbers: string[]) => Promise<unknown>;
};

function assertNoErrors(response: AnyRecord, context: string): void {
  const messages = Array.isArray(response.MessageModelList) ? response.MessageModelList : [];
  if (messages.some((m: AnyRecord) => m?.messageType === 'ERROR')) {
    throw new Error(context + ': RMS returned an error; aggregation stopped.');
  }
}
function nonnegativeInteger(value: unknown, label: string): number {
  if ((typeof value !== 'number' && typeof value !== 'string') || value === '' ||
      (typeof value === 'string' && value.trim() === '')) {
    throw new Error('RMS returned missing or invalid ' + label + '; aggregation stopped.');
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('RMS returned invalid ' + label + '; aggregation stopped.');
  return n;
}
function safeAdd(a: number, b: number): number {
  const n = a + b;
  if (!Number.isSafeInteger(n)) throw new Error('Aggregation exceeds safe integer range.');
  return n;
}

export async function aggregateProductSales(input: Input, api: Api) {
  const { manage_number, manage_numbers, start_date, end_date } = input;
  if ((manage_number === undefined) === (manage_numbers === undefined)) {
    throw new Error('Specify exactly one of manage_number or manage_numbers.');
  }
  const single = manage_number !== undefined;
  const requested = single ? [manage_number] : manage_numbers!;
  if (!requested.length || requested.length > MAX_PRODUCTS || requested.some(n => typeof n !== 'string' || !n.trim())) {
    throw new Error('Specify 1 to 100 non-empty RMS manage numbers.');
  }
  const numbers = [...new Set(requested)];
  const today = ymd(new Date());
  const start = start_date ?? shiftYmd(today, -30);
  const end = end_date ?? today;
  if (!validYmd(start) || !validYmd(end) || start > end) {
    throw new Error('start_date/end_date must be valid YYYY-MM-DD dates and start_date must be <= end_date');
  }
  const searched = await api.search({
    startDatetime: rmsDatetime(start, false), endDatetime: rmsDatetime(end, true),
    dateType: 1, progressList: ACTIVE_PROGRESS,
  });
  if (!isRecord(searched)) throw new Error('Invalid RMS search response.');
  assertNoErrors(searched, 'RMS searchOrders');
  if (!Array.isArray(searched.orderNumberList) ||
      searched.orderNumberList.some((n: unknown) => typeof n !== 'string' || !n)) {
    throw new Error('RMS searchOrders returned no valid orderNumberList; aggregation stopped.');
  }
  const orderNumbers = [...new Set(searched.orderNumberList as string[])];
  const totals = new Map<string, ProductTotal>(numbers.map(n => [n, {
    manage_number: n, matched_orders: 0, matched_item_lines: 0,
    sales_quantity: 0, sales_amount: 0, matched_order_numbers: [],
  }]));
  const fetched = new Set<string>();
  const matched = new Set<string>();
  const batches: string[][] = [];
  for (let offset = 0; offset < orderNumbers.length; offset += CHUNK_SIZE) {
    batches.push(orderNumbers.slice(offset, offset + CHUNK_SIZE));
  }
  let nextBatch = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
    while (true) {
      const batchIndex = nextBatch++;
      if (batchIndex >= batches.length) return;
      const expected = new Set(batches[batchIndex]);
      const response = await api.get(batches[batchIndex]);
      if (!isRecord(response)) throw new Error('Invalid RMS getOrderItem response.');
      assertNoErrors(response, 'RMS getOrderItem batch ' + (batchIndex + 1));
      if (!Array.isArray(response.OrderModelList)) throw new Error('RMS getOrderItem returned no OrderModelList.');
      for (const orderModel of response.OrderModelList) {
        if (!isRecord(orderModel) || typeof orderModel.orderNumber !== 'string' ||
            !expected.delete(orderModel.orderNumber) || fetched.has(orderModel.orderNumber)) {
          throw new Error('Unexpected or duplicate order in batch ' + (batchIndex + 1) + '; aggregation stopped.');
        }
        const orderNumber = orderModel.orderNumber;
        fetched.add(orderNumber);
        // A cancellation may occur between search and detail retrieval.
        if (!ACTIVE_PROGRESS.includes(nonnegativeInteger(orderModel.orderProgress, 'orderProgress'))) continue;
        if (!Array.isArray(orderModel.PackageModelList)) throw new Error('Missing PackageModelList.');
        const found = new Set<string>();
        for (const pkg of orderModel.PackageModelList) {
          if (!isRecord(pkg) || !Array.isArray(pkg.ItemModelList)) throw new Error('Missing ItemModelList.');
          for (const item of pkg.ItemModelList) {
            if (!isRecord(item) || typeof item.manageNumber !== 'string') throw new Error('Invalid RMS item manageNumber.');
            const total = totals.get(item.manageNumber);
            if (!total) continue;
            const quantity = nonnegativeInteger(item.units, 'units');
            const price = nonnegativeInteger(item.priceTaxIncl, 'priceTaxIncl');
            total.sales_quantity = safeAdd(total.sales_quantity, quantity);
            total.sales_amount = safeAdd(total.sales_amount, price * quantity);
            total.matched_item_lines++;
            found.add(item.manageNumber);
          }
        }
        for (const n of found) {
          const total = totals.get(n)!;
          total.matched_orders++;
          if (single) total.matched_order_numbers.push(orderNumber);
          matched.add(orderNumber);
        }
      }
      if (expected.size) throw new Error('Missing ' + expected.size + ' orders in batch ' + (batchIndex + 1) + '; aggregation stopped.');
    }
  });
  await Promise.all(workers);
  if (fetched.size !== orderNumbers.length) throw new Error('Incomplete RMS order aggregation.');
  const common = {
    period: { start_date: start, end_date: end }, searched_orders: orderNumbers.length,
    fetched_orders: fetched.size, progress_filter: ACTIVE_PROGRESS, complete: true,
    currency: 'JPY', sales_amount_basis: AMOUNT_BASIS,
  };
  if (single) return { ...common, ...totals.get(numbers[0])! };
  const products = [...totals.values()].map(({matched_order_numbers: _ids, ...total}) => total);
  return {
    ...common, manage_numbers: numbers, products, matched_orders: matched.size,
    matched_item_lines: products.reduce((sum, p) => safeAdd(sum, p.matched_item_lines), 0),
    sales_quantity: products.reduce((sum, p) => safeAdd(sum, p.sales_quantity), 0),
    sales_amount: products.reduce((sum, p) => safeAdd(sum, p.sales_amount), 0),
  };
}

export function registerProductSalesQuantityTool(server: McpServer): void {
  server.registerTool(
    'rms_get_product_sales_quantity',
    {
      title: 'Product sales quantity and amount',
      description: '単一または複数の商品管理番号の販売数量・税込商品小計（注文単位割引、送料、手数料は含まない）を一括集計（読み取り専用）。manage_number または manage_numbers のどちらか一方を指定。単品指定の既存出力を維持。',
      inputSchema: z.object({
        manage_number: z.string().min(1).optional().describe('単一RMS商品管理番号（完全一致）'),
        manage_numbers: z.array(z.string().min(1)).min(1).max(MAX_PRODUCTS).optional().describe('複数RMS商品管理番号（完全一致、最大100件）'),
        start_date: z.string().optional().describe('開始日 YYYY-MM-DD（省略時は今日-30日）'),
        end_date: z.string().optional().describe('終了日 YYYY-MM-DD（省略時は今日）'),
      }),
    },
    async (input) => {
      const { order, purchaseItem } = createApis();
      const result = await aggregateProductSales(input, {
        search: request => order.searchOrders(request),
        get: numbers => purchaseItem.getOrderItem({orderNumberList: numbers}),
      });
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    },
  );
}

export function registerProductSalesSnapshotJsonTool(server: McpServer): void {
  server.registerTool(
    'rms_get_product_sales_snapshot_json',
    {
      title: 'Product sales snapshot JSON (read-only)',
      description: '承認済みの商品管理番号1〜100件と期間を指定し、SKU別販売数量・税込商品小計・注文件数のみをJSONで返す読み取り専用ツール。注文番号・購入者情報・注文詳細は出力しない。商品単価×数量の小計であり、注文単位割引・送料・手数料は含まない。',
      inputSchema: z.object({
        manage_numbers: z.array(z.string().min(1)).min(1).max(MAX_PRODUCTS)
          .refine(numbers => new Set(numbers).size === numbers.length, '商品管理番号の重複は指定できません')
          .describe('承認済みRMS商品管理番号の完全一致リスト。最大100件。'),
        start_date: z.string().min(10).describe('開始日 YYYY-MM-DD。対象期間を限定すること。'),
        end_date: z.string().min(10).describe('終了日 YYYY-MM-DD。対象期間を限定すること。'),
      }),
    },
    async ({ manage_numbers, start_date, end_date }) => {
      try {
        const { order, purchaseItem } = createApis();
        const result = await aggregateProductSales({ manage_numbers, start_date, end_date }, {
          search: request => order.searchOrders(request),
          get: numbers => purchaseItem.getOrderItem({ orderNumberList: numbers }),
        });
        const aggregate = result as { complete: boolean; fetched_orders: number; searched_orders: number; products?: ProductTotal[]; period: { start_date: string; end_date: string }; currency: string; sales_amount_basis: string; progress_filter: number[] };
        if (aggregate.complete !== true || aggregate.fetched_orders !== aggregate.searched_orders || !Array.isArray(aggregate.products)) {
          throw new Error('商品別売上の集計が不完全です');
        }
        const snapshot = {
          source: 'rakuten-rms',
          shop: 'IWISS TOOLS',
          definitionId: 'rms-product-sales-v1',
          fetchedAt: new Date().toISOString(),
          period: { startDate: aggregate.period.start_date, endDate: aggregate.period.end_date },
          complete: true,
          currency: aggregate.currency,
          sales_amount_basis: aggregate.sales_amount_basis,
          progress_filter: aggregate.progress_filter,
          rows: aggregate.products.map(row => ({
            manageNumber: row.manage_number,
            salesQuantity: row.sales_quantity,
            salesAmount: row.sales_amount,
            matchedOrders: row.matched_orders,
            matchedItemLines: row.matched_item_lines,
          })),
        };
        return { content: [{ type: 'text' as const, text: JSON.stringify(snapshot) }] };
      } catch (e) {
        return { isError: true, content: [{ type: 'text' as const, text: '商品別売上スナップショット取得エラー。部分集計は出力していません。対象期間と取得状態を確認してください。' }] };
      }
    },
  );
}
