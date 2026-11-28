import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { resetOAuthStoreForTests } from '../src/oauth.js';
import { DANGEROUS_ENV } from '../src/dangerous.js';
import { CONTENTS_TOOL_NAMES } from '../src/contents/index.js';
import { assertRetryPatchApplied, installedClientPath } from '../src/core-patch.js';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Regression tests for the retry policy of the installed (patched)
 * rakuten-rms-mcp client, exercised through the host MCP server with fetch
 * stubbed. Nothing here reaches Rakuten.
 */

const KEY = 'static-key-retry';
const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;

type RpcResult = { tools?: { name: string }[]; isError?: boolean; content?: { type: string; text: string }[] };
type Rpc = (method: string, params?: unknown) => Promise<RpcResult>;
type Call = { url: string; method: string };

async function withServer<T>(fn: (rpc: Rpc) => Promise<T>) {
  const server = buildApp().listen(0);
  const { port } = server.address() as { port: number };
  let id = 0;
  const rpc: Rpc = async (method, params) => {
    const r = await realFetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${KEY}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    expect(r.status).toBe(200);
    const body = await r.text();
    const raw = body.trimStart().startsWith('{')
      ? body
      : (body.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
    const msg = JSON.parse(raw) as { result?: RpcResult; error?: unknown };
    expect(msg.error).toBeUndefined();
    return msg.result as RpcResult;
  };
  try {
    return await fn(rpc);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

type Respond = (n: number, c: Call) => Response | Promise<Response>;
/** Stubs fetch (except for the local test server) and collapses backoff sleeps, recording their length. */
function fakeRakuten(respond: Respond) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof URL ? input.toString() : input);
    if (url.includes('127.0.0.1')) return realFetch(input, init);
    const call = { url, method: init?.method ?? 'GET' };
    calls.push(call);
    return respond(calls.length, call);
  }) as typeof fetch);
  vi.stubGlobal('setTimeout', ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    // Only the core client's backoff sleep is collapsed; other timers (undici, http) are untouched.
    if (typeof ms === 'number' && ms >= 1000 && new Error().stack?.includes('client/rms-client')) {
      sleeps.push(ms);
      return realSetTimeout(fn, 0);
    }
    return realSetTimeout(fn, ms, ...rest);
  }) as typeof setTimeout);
  return { calls, sleeps };
}

const text = (r: RpcResult) => r.content?.[0]?.text ?? '';
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

type Failure = { label: string; respond: () => Response | never };
const FAILURES: Failure[] = [
  ...[429, 500, 502, 503, 504].map((status) => ({
    label: `HTTP ${status}`,
    respond: () => new Response('transient', { status }),
  })),
  {
    label: 'TypeError (network error)',
    respond: () => {
      throw new TypeError('fetch failed');
    },
  },
  {
    label: 'ECONNRESET error',
    respond: () => {
      throw new Error('read ECONNRESET');
    },
  },
];

type Case = { tool: string; args: Record<string, unknown>; method: string; path: string; dangerous?: boolean };

/** Every write reachable through the core tools; each must be sent exactly once. */
const WRITES: Case[] = [
  // orders
  { tool: 'rms_cancel_order', args: { order_number: '000000-00000000-000000' }, method: 'POST', path: '/es/2.0/order/cancelOrder/', dangerous: true },
  { tool: 'rms_cancel_order_after_shipping', args: { order_number: '000000-00000000-000000' }, method: 'POST', path: '/es/2.0/order/cancelOrderAfterShipping/', dangerous: true },
  { tool: 'rms_confirm_order', args: { order_numbers: ['o-1'] }, method: 'POST', path: '/es/2.0/order/confirmOrder/' },
  { tool: 'rms_update_shipping', args: { order_number: 'o-1', basket_id: 1, shipping_list: [{ shippingId: 1, shippingCompanyId: 1, shippingNumber: 'n' }] }, method: 'POST', path: '/es/2.0/order/updateOrderShipping/' },
  { tool: 'rms_update_shipping_async', args: { models: [{ orderNumber: 'o-1' }] }, method: 'POST', path: '/es/2.0/order/updateOrderShippingAsync/' },
  { tool: 'rms_update_sub_status', args: { order_status_list: [{ orderNumber: 'o-1' }] }, method: 'POST', path: '/es/2.0/order/updateOrderSubStatus/' },
  { tool: 'rms_update_memo', args: { order_number: 'o-1', memo: 'm' }, method: 'POST', path: '/es/2.0/order/updateOrderMemo/' },
  { tool: 'rms_update_remarks', args: { order_number: 'o-1', remarks: 'r' }, method: 'POST', path: '/es/2.0/order/updateOrderRemarks/' },
  { tool: 'rms_update_sender', args: { order_number: 'o-1', sender: {} }, method: 'POST', path: '/es/2.0/order/updateOrderSender/' },
  { tool: 'rms_update_orderer', args: { order_number: 'o-1', orderer: {} }, method: 'POST', path: '/es/2.0/order/updateOrderOrderer/' },
  { tool: 'rms_update_delivery', args: { order_number: 'o-1', delivery: {} }, method: 'POST', path: '/es/2.0/order/updateOrderDelivery/' },
  // products
  { tool: 'rms_update_price', args: { manage_number: 'm-1', variant_id: 'v-1', price: 1000 }, method: 'PATCH', path: '/es/2.0/items/manage-numbers/m-1' },
  { tool: 'rms_patch_product', args: { manage_number: 'm-1', patch_data: { title: 't' } }, method: 'PATCH', path: '/es/2.0/items/manage-numbers/m-1' },
  { tool: 'rms_upsert_product', args: { manage_number: 'm-1', title: 't' }, method: 'PUT', path: '/es/2.0/items/manage-numbers/m-1' },
  { tool: 'rms_delete_product', args: { manage_number: 'm-1' }, method: 'DELETE', path: '/es/2.0/items/manage-numbers/m-1', dangerous: true },
  { tool: 'rms_update_inventory_related_settings', args: { manage_number: 'm-1', settings: {} }, method: 'PUT', path: '/es/2.0/items/inventory-related-settings/manage-numbers/m-1' },
  // inventory
  { tool: 'rms_update_inventory', args: { updates: [{ manageNumber: 'm-1', variantId: 'v-1', quantity: 3 }] }, method: 'POST', path: '/es/2.1/inventories/bulk-upsert' },
  { tool: 'rms_upsert_variant_inventory', args: { manage_number: 'm-1', variant_id: 'v-1', quantity: 3 }, method: 'PUT', path: '/es/2.1/inventories/manage-numbers/m-1/variants/v-1' },
  { tool: 'rms_delete_variant_inventory', args: { manage_number: 'm-1', variant_id: 'v-1' }, method: 'DELETE', path: '/es/2.1/inventories/manage-numbers/m-1/variants/v-1', dangerous: true },
  // coupons (XML IF and ThanksCoupon JSON IF)
  { tool: 'rms_issue_coupon', args: { coupon_name: 'c', coupon_start_date: '2026-08-01T00:00:00+09:00', coupon_end_date: '2026-08-07T23:59:59+09:00', discount_type: 1, discount_factor: 100 }, method: 'POST', path: '/es/1.0/coupon/issue' },
  { tool: 'rms_update_coupon', args: { fields: { couponCode: 'C1' } }, method: 'POST', path: '/es/1.0/coupon/update' },
  { tool: 'rms_patch_coupon', args: { fields: { couponCode: 'C1' } }, method: 'PATCH', path: '/es/1.0/coupon/patch' },
  { tool: 'rms_delete_coupon', args: { coupon_code: 'C1' }, method: 'POST', path: '/es/1.0/coupon/delete', dangerous: true },
  { tool: 'rms_thanks_coupon_issue', args: { body: {} }, method: 'POST', path: '/es/1.0/thankscoupon' },
  { tool: 'rms_thanks_coupon_update', args: { thanks_coupon_id: 't1', body: {} }, method: 'PUT', path: '/es/1.0/thankscoupon/t1' },
  { tool: 'rms_thanks_coupon_stop', args: { thanks_coupon_id: 't1' }, method: 'PUT', path: '/es/1.0/thankscoupon/t1/issuestatus/stop' },
  // inquiries
  { tool: 'rms_inquiry_attachment_post', args: { body: {} }, method: 'POST', path: '/attachment' },
  { tool: 'rms_inquiries', args: { action: 'reply', inquiry_number: 'q1', message: 'hi', shop_id: 123 }, method: 'POST', path: '/inquiry/reply' },
  { tool: 'rms_inquiries', args: { action: 'mark_read', inquiry_numbers: ['q1'] }, method: 'PATCH', path: '/inquiries/read' },
  { tool: 'rms_inquiries', args: { action: 'mark_complete', inquiry_numbers: ['q1'] }, method: 'PATCH', path: '/inquiries/complete' },
  { tool: 'rms_inquiries', args: { action: 'mark_incomplete', inquiry_numbers: ['q1'] }, method: 'PATCH', path: '/inquiries/incomplete' },
];

/** Reads that must keep bounded exponential backoff: all GETs plus the explicitly classified read POSTs. */
const RETRIED_READS: Case[] = [
  { tool: 'rms_get_product', args: { manage_number: 'm-1' }, method: 'GET', path: '/es/2.0/items/manage-numbers/m-1' },
  { tool: 'rms_get_variant_inventory', args: { manage_number: 'm-1', variant_id: 'v-1' }, method: 'GET', path: '/es/2.1/inventories/manage-numbers/m-1/variants/v-1' },
  { tool: 'rms_bulk_get_inventory_range', args: {}, method: 'GET', path: '/es/2.1/inventories/bulk-get/range' },
  { tool: 'rms_thanks_coupon_get', args: { thanks_coupon_id: 't1' }, method: 'GET', path: '/es/1.0/thankscoupon/t1' },
  { tool: 'rms_inquiry_attachment_get', args: { path: 'p' }, method: 'GET', path: '/attachment' },
  // read endpoints implemented as POST
  { tool: 'rms_get_payment', args: { order_number: 'o-1' }, method: 'POST', path: '/es/2.0/order/getPayment/' },
  { tool: 'rms_get_sub_status_list', args: {}, method: 'POST', path: '/es/2.0/order/getSubStatusList/' },
  { tool: 'rms_search_orders', args: { start_date: '2026-01-01', end_date: '2026-01-02' }, method: 'POST', path: '/es/2.0/order/searchOrder/' },
  { tool: 'rms_order_detail', args: { order_numbers: ['o-1'] }, method: 'POST', path: '/es/2.0/order/getOrder/' },
  { tool: 'rms_get_shipping_async_result', args: { assertion_token: 'tok' }, method: 'POST', path: '/es/2.0/order/getResultUpdateOrderShippingAsync/' },
  { tool: 'rms_simulate_coupon_amount', args: { coupon_model: {} }, method: 'POST', path: '/es/2.0/order/simulateCouponAmount/' },
  { tool: 'rms_get_order_items', args: { body: {} }, method: 'POST', path: '/es/2.0/purchaseItem/getOrderItem/' },
  { tool: 'rms_search_order_items', args: {}, method: 'POST', path: '/es/2.0/purchaseItem/searchOrderItem/' },
  { tool: 'rms_bulk_get_products', args: { manage_numbers: ['m-1'] }, method: 'POST', path: '/es/2.0/items/bulk-get' },
  { tool: 'rms_bulk_get_inventory', args: { inventories: [{ manageNumber: 'm-1', variantId: 'v-1' }] }, method: 'POST', path: '/es/2.1/inventories/bulk-get' },
];

beforeEach(() => {
  resetOAuthStoreForTests();
  process.env.RMS_MCP_OAUTH_PASSCODE = 'test-pass-123';
  process.env.RMS_MCP_API_KEY = KEY;
  process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1';
  process.env.RMS_SERVICE_SECRET = 'sekret-retry';
  process.env.RMS_LICENSE_KEY = 'license-retry';
  process.env.RMS_SHOP_ID = '123';
  // Enable every dangerous tool so the retry policy itself is what is under test.
  process.env[DANGEROUS_ENV] = [
    'rms_cancel_order',
    'rms_cancel_order_after_shipping',
    'rms_delete_product',
    'rms_delete_variant_inventory',
    'rms_delete_coupon',
  ].join(',');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env[DANGEROUS_ENV];
  delete process.env.RMS_SHOP_ID;
});

describe('installed core client carries the pinned patch', () => {
  it('has the retry-policy marker and refuses an unpatched client', () => {
    expect(() => assertRetryPatchApplied()).not.toThrow();
    const dir = mkdtempSync(path.join(tmpdir(), 'rms-unpatched-'));
    const fake = path.join(dir, 'rms-client.js');
    writeFileSync(fake, 'export class RmsClient {}');
    expect(() => assertRetryPatchApplied(fake)).toThrow(/missing the read-only-retry patch/);
  });

  it('classifies methods and paths; unknown or unlisted requests are not read-only', async () => {
    const mod = (await import(pathToFileURL(installedClientPath()).href)) as {
      isReadOnlyRequest(method: string, path: string): boolean;
    };
    const ro = mod.isReadOnlyRequest;
    expect(ro('GET', '/es/2.0/items/search')).toBe(true);
    expect(ro('get', '/anything')).toBe(true);
    for (const p of [
      '/es/2.0/order/searchOrder/',
      '/es/2.0/order/getOrder',
      '/es/2.0/order/getPayment/?x=1',
      '/es/2.0/items/bulk-get',
      '/es/2.1/inventories/bulk-get',
      'https://api.rms.rakuten.co.jp/es/2.0/purchaseItem/getOrderItem/',
    ])
      expect(ro('POST', p), p).toBe(true);
    // Writes and unclassified POSTs
    for (const p of [
      '/es/2.0/order/cancelOrder/',
      '/es/2.0/order/updateOrderMemo/',
      '/es/2.1/inventories/bulk-upsert',
      '/es/1.0/coupon/issue',
      '/es/1.0/thankscoupon',
      '/attachment',
      '/inquiry/reply',
      '/es/2.0/order/getOrderEVIL/',
      '/es/2.0/order/getOrder/extra',
      '/some/new/unknown/endpoint',
      '',
    ])
      expect(ro('POST', p), p).toBe(false);
    for (const m of ['PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
      expect(ro(m, '/es/2.0/order/getOrder/'), m).toBe(false);
    // Even a read-looking path is not read-only under a write method
    expect(ro('PUT', '/es/2.0/items/bulk-get')).toBe(false);
  });
});

describe('writes are sent exactly once and never retried', () => {
  for (const c of WRITES) {
    for (const f of FAILURES) {
      it(`${c.tool} (${c.method}${c.args.action ? ` ${String(c.args.action)}` : ''}): one fetch on ${f.label}`, async () => {
        const { calls, sleeps } = fakeRakuten(() => f.respond());
        await withServer(async (rpc) => {
          const res = await rpc('tools/call', { name: c.tool, arguments: c.args });
          expect(res.isError, text(res)).toBe(true);
          expect(text(res)).toMatch(/result unknown/);
          expect(text(res)).toMatch(/Check the current state in RMS before manually retrying/);
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].method).toBe(c.method);
        expect(calls[0].url).toContain(c.path);
        expect(sleeps).toEqual([]);
      });
    }
  }

  it('a write that gets a definite client error (400) is also sent once, without the unknown-result note', async () => {
    const { calls } = fakeRakuten(() => new Response('bad', { status: 400 }));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'rms_update_price', arguments: { manage_number: 'm-1', variant_id: 'v-1', price: 1 } });
      expect(res.isError).toBe(true);
      expect(text(res)).toContain('400');
      expect(text(res)).not.toMatch(/result unknown/);
    });
    expect(calls).toHaveLength(1);
  });

  it('a successful write is still sent once and succeeds', async () => {
    const { calls } = fakeRakuten(() => new Response(null, { status: 204 }));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'rms_update_price', arguments: { manage_number: 'm-1', variant_id: 'v-1', price: 1 } });
      expect(res.isError, text(res)).toBeUndefined();
    });
    expect(calls).toHaveLength(1);
  });
});

describe('read-only requests keep bounded exponential backoff', () => {
  for (const c of RETRIED_READS) {
    it(`${c.tool} (${c.method} ${c.path}) retries 503 then succeeds`, async () => {
      const { calls, sleeps } = fakeRakuten((n) => (n < 3 ? new Response('busy', { status: 503 }) : json({})));
      await withServer(async (rpc) => {
        const res = await rpc('tools/call', { name: c.tool, arguments: c.args });
        expect(res.isError, text(res)).toBeUndefined();
      });
      expect(calls).toHaveLength(3);
      expect(calls.every((x) => x.method === c.method && x.url.includes(c.path))).toBe(true);
      expect(sleeps).toEqual([1000, 2000]);
    });
  }

  for (const f of FAILURES) {
    it(`GET retries ${f.label} up to 5 attempts, with exponential backoff, then gives up`, async () => {
      const { calls, sleeps } = fakeRakuten(() => f.respond());
      await withServer(async (rpc) => {
        const res = await rpc('tools/call', { name: 'rms_get_product', arguments: { manage_number: 'm-1' } });
        expect(res.isError).toBe(true);
        expect(text(res)).not.toMatch(/result unknown/);
      });
      expect(calls).toHaveLength(5);
      expect(sleeps).toEqual([1000, 2000, 4000, 8000]);
    });

    it(`classified read POST (getOrder) retries ${f.label} up to 5 attempts`, async () => {
      const { calls } = fakeRakuten(() => f.respond());
      await withServer(async (rpc) => {
        const res = await rpc('tools/call', { name: 'rms_order_detail', arguments: { order_numbers: ['o-1'] } });
        expect(res.isError).toBe(true);
      });
      expect(calls).toHaveLength(5);
      expect(calls.every((x) => x.method === 'POST')).toBe(true);
    });
  }

  it('does not retry a non-transient read error (404)', async () => {
    const { calls } = fakeRakuten(() => new Response('nope', { status: 404 }));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'rms_get_product', arguments: { manage_number: 'm-1' } });
      expect(res.isError).toBe(true);
    });
    expect(calls).toHaveLength(1);
  });
});

describe('tools/list keeps every expected tool registered', () => {
  it('lists dangerous RMS tools, write tools and Contents tools', async () => {
    await withServer(async (rpc) => {
      const names = ((await rpc('tools/list')).tools ?? []).map((t) => t.name);
      for (const n of [
        'rms_cancel_order',
        'rms_cancel_order_after_shipping',
        'rms_delete_product',
        'rms_delete_variant_inventory',
        'rms_delete_coupon',
        'rms_update_price',
        'rms_update_inventory',
        'rms_update_coupon',
      ])
        expect(names, n).toContain(n);
      for (const n of CONTENTS_TOOL_NAMES) expect(names, n).toContain(n);
    });
  });
});
