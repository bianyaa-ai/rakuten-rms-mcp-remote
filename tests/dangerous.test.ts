import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { resetOAuthStoreForTests } from '../src/oauth.js';
import { DANGEROUS_ENV, isDangerousRmsTool } from '../src/dangerous.js';

const KEY = 'static-key-xyz';
const realFetch = globalThis.fetch;

const DANGEROUS = [
  'rms_cancel_order',
  'rms_cancel_order_after_shipping',
  'rms_delete_coupon',
  'rms_delete_product',
  'rms_delete_variant_inventory',
];

const DANGEROUS_ARGS: Record<string, Record<string, unknown>> = {
  rms_cancel_order: { order_number: '000000-00000000-000000' },
  rms_cancel_order_after_shipping: { order_number: '000000-00000000-000000' },
  rms_delete_coupon: { coupon_code: 'CODE1' },
  rms_delete_product: { manage_number: 'm-1' },
  rms_delete_variant_inventory: { manage_number: 'm-1', variant_id: 'v-1' },
};

type Rpc = (method: string, params?: unknown) => Promise<RpcResult>;
type RpcResult = { tools?: { name: string }[]; isError?: boolean; content?: { type: string; text: string }[] };
type Call = { url: string; method: string; body?: unknown };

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
    const text = await r.text();
    const json = text.trimStart().startsWith('{')
      ? text
      : (text.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
    const msg = JSON.parse(json) as { result?: RpcResult; error?: unknown };
    expect(msg.error).toBeUndefined();
    return msg.result as RpcResult;
  };
  try {
    return await fn(rpc);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Replace global fetch for everything except the local test server. Never reaches Rakuten. */
function fakeRakuten(respond: (c: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof URL ? input.toString() : input);
    if (url.includes('127.0.0.1')) return realFetch(input, init);
    const call: Call = { url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined };
    calls.push(call);
    return respond(call);
  }) as typeof fetch);
  return calls;
}

const text = (r: RpcResult) => r.content?.[0]?.text ?? '';
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

beforeEach(() => {
  resetOAuthStoreForTests();
  process.env.RMS_MCP_OAUTH_PASSCODE = 'test-pass-123';
  process.env.RMS_MCP_API_KEY = KEY;
  process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1';
  process.env.RMS_SERVICE_SECRET = 'sekret-d';
  process.env.RMS_LICENSE_KEY = 'license-d';
  delete process.env[DANGEROUS_ENV];
  delete process.env.RMS_CONTENTS_ENABLE_WRITE;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env[DANGEROUS_ENV];
});

describe('dangerous RMS tools are blocked by default', () => {
  it('classifies exactly the cancel tools and rms_delete_* as dangerous', async () => {
    expect(isDangerousRmsTool('rms_cancel_order')).toBe(true);
    expect(isDangerousRmsTool('rms_cancel_order_after_shipping')).toBe(true);
    expect(isDangerousRmsTool('rms_delete_anything')).toBe(true);
    expect(isDangerousRmsTool('rms_update_price')).toBe(false);
    expect(isDangerousRmsTool('cabinet_upload_image')).toBe(false);
    await withServer(async (rpc) => {
      const names = ((await rpc('tools/list')).tools ?? []).map((t) => t.name);
      expect(names.filter(isDangerousRmsTool).sort()).toEqual([...DANGEROUS].sort());
    });
  });

  for (const name of DANGEROUS) {
    it(`${name} is blocked with no Rakuten request when nothing is enabled`, async () => {
      const calls = fakeRakuten(() => json({}));
      await withServer(async (rpc) => {
        const res = await rpc('tools/call', { name, arguments: DANGEROUS_ARGS[name] });
        expect(res.isError).toBe(true);
        expect(text(res)).toContain('ブロック');
        expect(text(res)).toContain(DANGEROUS_ENV);
      });
      expect(calls).toHaveLength(0);
    });
  }

  it('stays blocked for empty, wildcard, or unrelated values', async () => {
    const calls = fakeRakuten(() => json({}));
    for (const value of ['', ' , ', 'rms_delete_*', '*', 'true', 'rms_update_price']) {
      process.env[DANGEROUS_ENV] = value;
      await withServer(async (rpc) => {
        for (const name of DANGEROUS) {
          const res = await rpc('tools/call', { name, arguments: DANGEROUS_ARGS[name] });
          expect(res.isError, `${name} with "${value}"`).toBe(true);
          expect(text(res)).toContain('ブロック');
        }
      });
    }
    expect(calls).toHaveLength(0);
  });

  it('tools remain listed so clients can see them', async () => {
    await withServer(async (rpc) => {
      const names = ((await rpc('tools/list')).tools ?? []).map((t) => t.name);
      for (const n of DANGEROUS) expect(names).toContain(n);
    });
  });
});

describe('RMS_ENABLE_DANGEROUS_TOOLS enables tools one by one', () => {
  it('enabling rms_cancel_order runs only that tool', async () => {
    process.env[DANGEROUS_ENV] = 'rms_cancel_order';
    const calls = fakeRakuten(() => json({ resultCode: 'ok' }));
    await withServer(async (rpc) => {
      const ok = await rpc('tools/call', { name: 'rms_cancel_order', arguments: DANGEROUS_ARGS.rms_cancel_order });
      expect(ok.isError).toBeUndefined();
      for (const name of DANGEROUS.filter((n) => n !== 'rms_cancel_order')) {
        const res = await rpc('tools/call', { name, arguments: DANGEROUS_ARGS[name] });
        expect(res.isError, name).toBe(true);
        expect(text(res)).toContain('ブロック');
      }
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'POST' });
    expect(calls[0].url).toContain('/es/2.0/order/cancelOrder/');
  });

  it('each dangerous tool runs when, and only when, its exact name is listed', async () => {
    process.env[DANGEROUS_ENV] = ` ${DANGEROUS.join(' , ')} `;
    const calls = fakeRakuten(() => json({}));
    await withServer(async (rpc) => {
      for (const name of DANGEROUS) {
        const before = calls.length;
        const res = await rpc('tools/call', { name, arguments: DANGEROUS_ARGS[name] });
        expect(res.isError, `${name}: ${text(res)}`).toBeUndefined();
        expect(calls.length, name).toBe(before + 1);
      }
    });
  });

  it('the setting is read per call, so removing a name blocks the tool again', async () => {
    const calls = fakeRakuten(() => json({}));
    await withServer(async (rpc) => {
      process.env[DANGEROUS_ENV] = 'rms_delete_product';
      const on = await rpc('tools/call', { name: 'rms_delete_product', arguments: DANGEROUS_ARGS.rms_delete_product });
      expect(on.isError).toBeUndefined();
      delete process.env[DANGEROUS_ENV];
      const off = await rpc('tools/call', { name: 'rms_delete_product', arguments: DANGEROUS_ARGS.rms_delete_product });
      expect(off.isError).toBe(true);
    });
    expect(calls).toHaveLength(1);
  });
});

describe('ordinary RMS writes are not affected by the guard', () => {
  it('price and inventory updates reach Rakuten with nothing enabled', async () => {
    const calls = fakeRakuten(() => new Response(null, { status: 204 }));
    await withServer(async (rpc) => {
      const price = await rpc('tools/call', {
        name: 'rms_update_price',
        arguments: { manage_number: 'm-1', variant_id: 'v-1', price: 1000 },
      });
      expect(price.isError, text(price)).toBeUndefined();
      const inv = await rpc('tools/call', {
        name: 'rms_update_inventory',
        arguments: { updates: [{ manageNumber: 'm-1', variantId: 'v-1', quantity: 3 }] },
      });
      expect(inv.isError, text(inv)).toBeUndefined();
    });
    expect(calls.map((c) => c.method)).toEqual(['PATCH', 'POST']);
    expect(calls[0].url).toContain('/es/2.0/items/manage-numbers/m-1');
    expect(calls[1].url).toContain('/inventories/bulk-upsert');
  });

  it('coupon update is not blocked by the guard', async () => {
    const calls = fakeRakuten(() => new Response('<result/>', { status: 200 }));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'rms_update_coupon', arguments: { fields: { couponCode: 'C1' } } });
      expect(text(res)).not.toContain('ブロック');
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/coupon/update');
  });
});

// ---------------------------------------------------------------------------
// R-Contents / R-Cabinet writes: success paths and no automatic retry
// ---------------------------------------------------------------------------

const LAYOUTS = 'https://api.rms.rakuten.co.jp/es/1.0/shop-page/layouts';
const CAB = 'https://api.rms.rakuten.co.jp/es/1.0/cabinet';
const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const LAYOUT_ID = '33333333-3333-4333-8333-333333333333';
const REV1 = '44444444-4444-4444-8444-444444444444';
const REV2 = '55555555-5555-4555-8555-555555555555';
const MOD = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'];

const meta = {
  title: 't',
  location: 'loc',
  visibility: 'NOT_VISIBLE',
  searchable: false,
  thumbnail: { imageType: 'CABINET', imagePath: '/ai-contents/a.jpg' },
  displayInTopics: { displayControlType: 'NOT_DISPLAY' },
};
const layoutWith = (widgetIds: string[], revisionId: string) => ({
  layoutId: LAYOUT_ID,
  revisionId,
  type: 'CONTENTS',
  meta,
  modules: [
    { moduleId: MOD[0], type: 'HEADER' },
    { moduleId: MOD[1], type: 'WIDGET', details: { widgets: widgetIds.map((widgetId) => ({ widgetId })) } },
    { moduleId: MOD[2], type: 'FOOTER' },
  ],
});

const createArgs = {
  title: 't',
  location: 'loc',
  thumbnailPath: '/ai-contents/a.jpg',
  widgetIds: [W1],
  confirmCreate: true,
};
const updateArgs = {
  layoutId: LAYOUT_ID,
  location: 'loc',
  widgetIds: [W1, W2],
  expectedRevisionId: REV1,
  confirmUpdate: true,
};

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const cabinetXml = (inner: string, result: string) =>
  `<?xml version="1.0"?><result><status><systemStatus>OK</systemStatus></status>` +
  `<${result}><resultCode>0</resultCode>${inner}</${result}></result>`;
const emptyFiles = cabinetXml('<fileCount>0</fileCount><fileAllCount>0</fileAllCount>', 'cabinetFolderFilesGetResult');

describe('cabinet_upload_image', () => {
  const args = { imageUrl: 'https://www.iwiss.co.jp/wp-content/uploads/a.jpg', confirmUpload: true };
  const router = (insert: () => Response) => (c: Call) => {
    if (c.url.startsWith('https://www.iwiss.co.jp/')) return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
    if (c.url.startsWith(`${CAB}/folder/files/get`)) return new Response(emptyFiles);
    if (c.url === `${CAB}/file/insert`) return insert();
    throw new Error(`unexpected ${c.method} ${c.url}`);
  };

  it('uploads a new image with exactly one insert POST and no overwrite', async () => {
    const calls = fakeRakuten(
      router(() => new Response(cabinetXml('<FileId>777</FileId>', 'cabinetFileInsertResult'))),
    );
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'cabinet_upload_image', arguments: args });
      expect(res.isError, text(res)).toBeUndefined();
      expect(JSON.parse(text(res))).toMatchObject({ ok: true, fileId: '777', reused: false, overwrite: false, uploadResult: 'success' });
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('reuses an identical existing image without any insert POST (deduplication)', async () => {
    let name = '';
    const calls = fakeRakuten((c) => {
      if (c.url.startsWith('https://www.iwiss.co.jp/')) return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
      if (c.url.startsWith(`${CAB}/folder/files/get`)) {
        
        name = `ai-${createHash('sha256').update(JPEG).digest('hex').slice(0, 12)}.jpg`;
        return new Response(
          cabinetXml(
            `<fileCount>1</fileCount><fileAllCount>1</fileAllCount><files><file><FileId>555</FileId><FilePath>${name}</FilePath></file></files>`,
            'cabinetFolderFilesGetResult',
          ),
        );
      }
      throw new Error(`unexpected ${c.method} ${c.url}`);
    });
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'cabinet_upload_image', arguments: args });
      expect(res.isError, text(res)).toBeUndefined();
      expect(JSON.parse(text(res))).toMatchObject({ fileId: '555', reused: true, uploadResult: 'reused' });
    });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('does not re-send the insert after an HTTP 500', async () => {
    const calls = fakeRakuten(router(() => new Response('boom', { status: 500 })));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'cabinet_upload_image', arguments: args });
      expect(res.isError).toBe(true);
      expect(text(res)).toContain('自動再登録は禁止');
    });
    expect(calls.filter((c) => c.url === `${CAB}/file/insert`)).toHaveLength(1);
  });

  it('does not re-send the insert after a network failure', async () => {
    const calls = fakeRakuten(
      router(() => {
        throw new TypeError('fetch failed');
      }),
    );
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'cabinet_upload_image', arguments: args });
      expect(res.isError).toBe(true);
    });
    expect(calls.filter((c) => c.url === `${CAB}/file/insert`)).toHaveLength(1);
  });

  it('is available with no write-enable variable set', async () => {
    expect(process.env.RMS_CONTENTS_ENABLE_WRITE).toBeUndefined();
    expect(process.env[DANGEROUS_ENV]).toBeUndefined();
  });
});

describe('contents_create', () => {
  const router = (post: () => Response, verifyWidgets = [W1]) => (c: Call) => {
    if (c.method === 'POST' && c.url === LAYOUTS) return post();
    if (c.method === 'GET' && c.url.includes('expandWithModules=true')) return json({ result: [layoutWith(verifyWidgets, REV1)] });
    if (c.method === 'GET') return json({ result: [] });
    throw new Error(`unexpected ${c.method} ${c.url}`);
  };

  it('creates a private page with one POST and verifies it by GET', async () => {
    const calls = fakeRakuten(router(() => json({ layoutId: LAYOUT_ID }, 201)));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'contents_create', arguments: createArgs });
      expect(res.isError, text(res)).toBeUndefined();
      expect(JSON.parse(text(res))).toMatchObject({
        ok: true,
        created: true,
        layoutId: LAYOUT_ID,
        requestedVisibility: 'NOT_VISIBLE',
        requestedSearchable: false,
        publicationRequested: false,
        verified: true,
        autoRetry: false,
      });
    });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body as string).meta).toMatchObject({ visibility: 'NOT_VISIBLE', searchable: false });
  });

  it('refuses a duplicate title or location before any POST', async () => {
    const calls = fakeRakuten((c) => {
      if (c.method === 'GET') return json({ result: [layoutWith([W1], REV1)] });
      throw new Error('POST must not happen');
    });
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'contents_create', arguments: createArgs });
      expect(res.isError).toBe(true);
      expect(text(res)).toContain('既に存在');
    });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  for (const [label, post] of [
    ['HTTP 500', () => json({ errors: [{ code: 'E' }] }, 500)],
    ['unparseable body', () => new Response('<html>', { status: 504 })],
    ['network failure', () => { throw new TypeError('fetch failed'); }],
  ] as const) {
    it(`does not re-send the create POST after ${label}`, async () => {
      const calls = fakeRakuten(router(post));
      await withServer(async (rpc) => {
        const res = await rpc('tools/call', { name: 'contents_create', arguments: createArgs });
        expect(res.isError).toBe(true);
      });
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    });
  }
});

describe('contents_update', () => {
  const router = (put: () => Response) => {
    let updated = false;
    return (c: Call) => {
      if (c.method === 'PUT' && c.url === `${LAYOUTS}/${LAYOUT_ID}`) {
        updated = true;
        return put();
      }
      if (c.method === 'GET') {
        return json({ result: [updated && put().status === 204 ? layoutWith([W1, W2], REV2) : layoutWith([W1], REV1)] });
      }
      throw new Error(`unexpected ${c.method} ${c.url}`);
    };
  };

  it('updates with one PUT after a matching revision check and verifies by GET', async () => {
    const calls = fakeRakuten(router(() => new Response(null, { status: 204 })));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', { name: 'contents_update', arguments: updateArgs });
      expect(res.isError, text(res)).toBeUndefined();
      expect(JSON.parse(text(res))).toMatchObject({
        ok: true,
        updated: true,
        previousRevisionId: REV1,
        revisionId: REV2,
        publicationRequested: false,
        verified: true,
        autoRetry: false,
      });
    });
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0].body as string).meta).toMatchObject({ visibility: 'NOT_VISIBLE', searchable: false });
  });

  it('rejects a stale expectedRevisionId without any PUT', async () => {
    const calls = fakeRakuten(router(() => new Response(null, { status: 204 })));
    await withServer(async (rpc) => {
      const res = await rpc('tools/call', {
        name: 'contents_update',
        arguments: { ...updateArgs, expectedRevisionId: REV2 },
      });
      expect(res.isError).toBe(true);
      expect(text(res)).toContain('revisionId');
    });
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  for (const [label, put] of [
    ['HTTP 500', () => json({ errors: [] }, 500)],
    ['network failure', () => { throw new TypeError('fetch failed'); }],
  ] as const) {
    it(`does not re-send the PUT after ${label}`, async () => {
      const calls = fakeRakuten(router(put));
      await withServer(async (rpc) => {
        const res = await rpc('tools/call', { name: 'contents_update', arguments: updateArgs });
        expect(res.isError).toBe(true);
      });
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    });
  }
});

describe('Contents writes are independent of the dangerous-tool setting', () => {
  it('a contents write works while every dangerous RMS tool is blocked', async () => {
    const calls = fakeRakuten((c) => {
      if (c.method === 'POST' && c.url === LAYOUTS) return json({ layoutId: LAYOUT_ID }, 201);
      if (c.url.includes('expandWithModules=true')) return json({ result: [layoutWith([W1], REV1)] });
      return json({ result: [] });
    });
    await withServer(async (rpc) => {
      const created = await rpc('tools/call', { name: 'contents_create', arguments: createArgs });
      expect(created.isError, text(created)).toBeUndefined();
      const blocked = await rpc('tools/call', { name: 'rms_cancel_order', arguments: DANGEROUS_ARGS.rms_cancel_order });
      expect(blocked.isError).toBe(true);
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});
