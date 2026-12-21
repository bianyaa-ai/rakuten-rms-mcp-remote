import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createApis } from 'rakuten-rms-mcp';

const ACTIVE_PROGRESS = [100, 200, 300, 400, 500, 600, 700];
const CHUNK_SIZE = 100;\nconst CONCURRENCY = 3;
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
  return /^\\d{4}-\\d{2}-\\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}
function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function registerProductSalesQuantityTool(server: McpServer): void {
  server.registerTool(
    'rms_get_product_sales_quantity',
    {
      title: 'Product sales quantity',
      description: '指定した商品管理番号の期間内販売数量と注文件数をRMS購入商品APIから集計（読み取り専用）。',
      inputSchema: z.object({
        manage_number: z.string().min(1).describe('RMS商品管理番号（完全一致）'),
        start_date: z.string().optional().describe('開始日 YYYY-MM-DD（省略時は今日-30日）'),
        end_date: z.string().optional().describe('終了日 YYYY-MM-DD（省略時は今日）'),
      }),
    },
    async ({ manage_number, start_date, end_date }) => {
      const today = ymd(new Date());
      const start = start_date ?? shiftYmd(today, -30);
      const end = end_date ?? today;
      if (!validYmd(start) || !validYmd(end) || start > end) {
        throw new Error('start_date/end_date must be valid YYYY-MM-DD dates and start_date must be <= end_date');
      }

      const { order, purchaseItem } = createApis();
      const searched = await order.searchOrders({
        startDatetime: rmsDatetime(start, false),
        endDatetime: rmsDatetime(end, true),
        dateType: 1,
        progressList: ACTIVE_PROGRESS,
      });
      const orderNumbers = searched.orderNumberList ?? [];
      let fetchedOrders = 0;
      let matchedOrders = 0;
      let matchedLines = 0;
      let units = 0;
      const matchedOrderNumbers: string[] = [];

      const batches: string[][] = [];
      for (let offset = 0; offset < orderNumbers.length; offset += CHUNK_SIZE) {
        batches.push(orderNumbers.slice(offset, offset + CHUNK_SIZE));
      }
      let nextBatch = 0;
      const workers = Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
        while (true) {
          const batchIndex = nextBatch++;
          if (batchIndex >= batches.length) return;
          const response = await purchaseItem.getOrderItem({ orderNumberList: batches[batchIndex] }) as AnyRecord;
          const messages = Array.isArray(response?.MessageModelList) ? response.MessageModelList : [];
          const errors = messages.filter((m: AnyRecord) => m?.messageType === 'ERROR');
          if (errors.length) {
            throw new Error(`RMS getOrderItem failed for batch ${batchIndex + 1}: ${JSON.stringify(errors)}`);
          }
          if (!Array.isArray(response?.OrderModelList)) {
            throw new Error(`RMS getOrderItem returned no OrderModelList for batch ${batchIndex + 1}; aggregation stopped to avoid an incomplete total.`);
          }
          const orderModels = response.OrderModelList as unknown[];
          fetchedOrders += orderModels.length;

          for (const orderModel of orderModels) {
            if (!isRecord(orderModel)) continue;
            let orderMatched = false;
            for (const pkg of Array.isArray(orderModel.PackageModelList) ? orderModel.PackageModelList : []) {
              if (!isRecord(pkg)) continue;
              for (const item of Array.isArray(pkg.ItemModelList) ? pkg.ItemModelList : []) {
                if (!isRecord(item) || item.manageNumber !== manage_number) continue;
                const quantity = Number(item.units ?? 0);
                if (!Number.isFinite(quantity) || quantity < 0) {
                  throw new Error('RMS returned an invalid item quantity; aggregation stopped.');
                }
                units += quantity;
                matchedLines += 1;
                orderMatched = true;
              }
            }
            if (orderMatched) {
              matchedOrders += 1;
              if (typeof orderModel.orderNumber === 'string') matchedOrderNumbers.push(orderModel.orderNumber);
            }
          }
        }
      });
      await Promise.all(workers);

      const result = {
        manage_number,
        period: { start_date: start, end_date: end },
        searched_orders: orderNumbers.length,
        fetched_orders: fetchedOrders,
        matched_orders: matchedOrders,
        matched_item_lines: matchedLines,
        sales_quantity: units,
        progress_filter: ACTIVE_PROGRESS,
        complete: fetchedOrders === orderNumbers.length,
        matched_order_numbers: matchedOrderNumbers,
      };
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    },
  );
}
