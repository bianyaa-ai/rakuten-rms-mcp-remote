import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createApis } from 'rakuten-rms-mcp';
import { ACTIVE_PROGRESS } from 'rakuten-rms-mcp/dist/apis/order.js';
import { toRmsDatetime } from 'rakuten-rms-mcp/dist/utils/dates.js';
import { formatYmd, nowJst, addDaysYmd, parseYmdOrDefault } from 'rakuten-rms-mcp/dist/utils/dates.js';
import { jsonResult, textResult } from 'rakuten-rms-mcp/dist/utils/result.js';

const CHUNK_SIZE = 100;

type AnyRecord = Record<string, any>;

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
      const today = formatYmd(nowJst());
      const start = parseYmdOrDefault(start_date, addDaysYmd(today, -30));
      const end = parseYmdOrDefault(end_date, today);
      if (start > end) throw new Error('start_date must be on or before end_date');

      const { order, purchaseItem } = createApis();
      const searched = await order.searchOrders({
        startDatetime: toRmsDatetime(start, false),
        endDatetime: toRmsDatetime(end, true),
        dateType: 1,
        progressList: ACTIVE_PROGRESS,
      });
      const orderNumbers = searched.orderNumberList ?? [];
      let fetchedOrders = 0;
      let matchedOrders = 0;
      let matchedLines = 0;
      let units = 0;
      const matchedOrderNumbers: string[] = [];

      for (let offset = 0; offset < orderNumbers.length; offset += CHUNK_SIZE) {
        const batch = orderNumbers.slice(offset, offset + CHUNK_SIZE);
        const response = await purchaseItem.getOrderItem({ orderNumberList: batch });
        const orderModels = Array.isArray((response as AnyRecord)?.OrderModelList)
          ? (response as AnyRecord).OrderModelList as unknown[]
          : [];
        fetchedOrders += orderModels.length;

        for (const orderModel of orderModels) {
          if (!isRecord(orderModel)) continue;
          let orderMatched = false;
          for (const pkg of Array.isArray(orderModel.PackageModelList) ? orderModel.PackageModelList : []) {
            if (!isRecord(pkg)) continue;
            for (const item of Array.isArray(pkg.ItemModelList) ? pkg.ItemModelList : []) {
              if (!isRecord(item)) continue;
              if (item.manageNumber !== manage_number) continue;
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

      return jsonResult({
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
      });
    },
  );
}
