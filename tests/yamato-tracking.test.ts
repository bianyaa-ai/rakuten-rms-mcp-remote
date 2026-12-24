import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { TrackingCache } from '../src/yamato-tracking-cache.js';
import { buildRequest, emptyResult, escapeXml, estimateTimestamp, normalizeTracking } from '../src/yamato-tracking-core.js';
import { createYamatoTransport, maxResponseBytes, readSoapBinding, soapNamespace, type SoapBinding } from '../src/yamato-tracking-soap.js';
import { configureYamatoTracking, TrackingBatcher, trackingInput } from '../src/yamato-tracking-tool.js';

const a = '000000000001';
const b = '000000000002';
const c = '000000000003';
const fetched = new Date('2026-01-01T02:00:00Z');
const credentials = { ip: '192.0.2.1', customerCode: 'MockShop01', branch: '001', password: 'Mock1234' };
const binding: SoapBinding = {
  namespace: 'urn:synthetic-yamato-contract',
  parameter: { name: 'requestString', namespace: '' },
  responsePath: [{ name: 'TestResponse', namespace: 'urn:synthetic-yamato-contract' }, { name: 'testResult', namespace: '' }],
};
const input = (numbers: string[], overrides = {}) => trackingInput.parse({
  shipments: numbers.map(tracking_number => ({ carrier: 'yamato', tracking_number })), ...overrides,
});

const xml = (body: string, flag = '0') => '<?xml version="1.0" encoding="UTF-8"?>' +
  '<問合せ応答><ヘッダ情報><検索区分>01</検索区分>' +
  `<届け先情報表示フラグ>${flag}</届け先情報表示フラグ></ヘッダ情報>${body}</問合せ応答>`;
const envelope = (payload: string, namespace = soapNamespace) =>
  `<soap:Envelope xmlns:soap="${namespace}"><soap:Body>${payload}</soap:Body></soap:Envelope>`;
const wrap = (payload: string, cdata = false) =>
  envelope(`<m:TestResponse xmlns:m="${binding.namespace}"><testResult>` +
    (cdata ? `<![CDATA[${payload}]]>` : escapeXml(payload)) + '</testResult></m:TestResponse>');
const event = (group: string, code: string, date: string, time: string) =>
  `<${group}><宅急便情報><ステータス>${code}</ステータス><作業日付>${date}</作業日付>` +
  `<作業時間>${time}</作業時間><店名>PrivateLocationMarker</店名></宅急便情報></${group}>`;
const record = (number: string, code = '12', group = '', product = '01', tag = '宅急便データ') =>
  `<${tag}><問い合わせ情報><商品情報><商品種別>${product}</商品種別><伝票番号>${number}</伝票番号>` +
  `<最新ステータス>${code}</最新ステータス></商品情報>${group}</問い合わせ情報></${tag}>`;
const businessError = (code: string, number?: string) =>
  `<エラー情報><エラーコード>${code}</エラーコード>` +
  (number ? `<検索条件>${number}</検索条件>` : '') + '</エラー情報>';
const fetchMock = (body: string, status = 200, headers?: HeadersInit) =>
  vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status, headers }));
const transport = (send: typeof fetch, timeout?: number) =>
  createYamatoTransport(credentials, binding, send, () => fetched, timeout);

function scheduler(send: typeof fetch, cache?: TrackingCache) {
  let time = 0;
  const sleep = vi.fn(async (ms: number) => { time += ms; });
  const tracker = new TrackingBatcher({ transport: transport(send) }, cache, () => time, sleep, () => fetched);
  return { tracker };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Yamato requests and response mapping', () => {
  it.each([a, '0000-0000-0001', ' 0000-0000-0001 '])('normalizes %s', value => {
    expect(normalizeTracking(value)).toBe(a);
  });

  it.each(['bad', '00000000001', '0000--0000-0001', '0000 0000 0001', '０００００００００００１'])('rejects %s', value => {
    expect(normalizeTracking(value)).toBeNull();
  });

  it('posts a SOAP 1.2 String with escaped XML, UTF-8, search 01 and recipient information off', async () => {
    const send = fetchMock(wrap(xml(record(a))));
    await transport(send)([a]);
    const [url, options] = send.mock.calls[0];
    expect(url).toBe('https://inter-consistent2.kuronekoyamato.co.jp/consistent2/cts');
    expect(options).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/soap+xml; charset=UTF-8' } });
    expect(options?.body).toContain('<m:provideXMLTraceService');
    expect(options?.body).toContain('&lt;届け先情報表示フラグ&gt;0&lt;/届け先情報表示フラグ&gt;');
    expect(options?.body).toContain('&lt;検索区分&gt;01&lt;/検索区分&gt;');
    expect(() => buildRequest(credentials, Array(21).fill(a))).toThrow('INVALID_TRACKING_BATCH');
  });

  it.each(['12', '21', '27', '67', '90'])('marks supported code %s delivered', async code => {
    const result = await transport(fetchMock(wrap(xml(record(a, code)))))([a]);
    expect(result.results[0]).toMatchObject({ status: 'delivered', status_code: code, delivered: true, delivered_at: null });
  });

  it.each([
    ['03', '01', 'in_transit', false], ['56', '01', 'in_transit', false],
    ['83', '01', 'returned', null], ['95', '01', 'review', null],
    ['99', '01', 'unknown', null], ['12', '07', 'unknown', null], ['12', '02', 'unknown', null],
  ])('keeps code %s / product %s conservative', async (code, product, status, delivered) => {
    const result = await transport(fetchMock(wrap(xml(record(a, code, '', product)), true)))([a]);
    expect(result.results[0]).toMatchObject({ status, delivered });
  });

  it('uses arrival information for delivery, estimates the year in JST and includes other events', async () => {
    const events = event('発送店情報', '01', '1230', '1800') +
      event('到着店情報', '12', '1231', '0900') + event('作業情報', '03', '1231', '0815');
    const result = await transport(fetchMock(wrap(xml(record(a, '12', events)))))([a]);
    expect(result.results[0]).toMatchObject({
      delivered_at: '2025-12-31T09:00:00+09:00', status_updated_at: '2025-12-31T09:00:00+09:00',
      delivered_at_estimated: true, status_updated_at_estimated: true,
      history: [{ status_code: '01' }, { status_code: '12' }, { status_code: '03' }],
    });
  });

  it('does not attach an unrelated arrival timestamp or invent time for a blank arrival', async () => {
    const body = record(a, '12', event('到着店情報', '03', '1231', '0900')) +
      record(b, '21', event('到着店情報', '21', '1231', ''));
    const { results } = await transport(fetchMock(wrap(xml(body))))([a, b]);
    expect(results).toHaveLength(2);
    for (const result of results) expect(result).toMatchObject({ delivered: true, delivered_at: null, status_updated_at: null });
  });

  it('handles JST year rollover, out-of-window dates, invalid dates, and future events', () => {
    expect(estimateTimestamp('0101', '0040', new Date('2025-12-31T16:00:00Z'))).toBe('2026-01-01T00:40:00+09:00');
    expect(estimateTimestamp('1215', '1230', fetched)).toBe('2025-12-15T12:30:00+09:00');
    expect(estimateTimestamp('0601', '1000', fetched)).toBeNull();
    expect(estimateTimestamp('0230', '1000', fetched)).toBeNull();
    expect(estimateTimestamp('0101', '1200', fetched)).toBeNull();
    expect(estimateTimestamp('0101', '2400', fetched)).toBeNull();
  });
});

describe('Yamato failure handling', () => {
  it('isolates mixed success, not registered, and a response for an unrelated shipment', async () => {
    const send = fetchMock(wrap(xml(record(a) + record('000000000004') + businessError('02', b))));
    const { tracker } = scheduler(send);
    expect(await tracker.track(input([a, b, c]))).toMatchObject([
      { tracking_number: a, delivered: true },
      { tracking_number: b, status: 'not_found', delivered: null, error: { kind: 'business', carrier_code: '02' } },
      { tracking_number: c, delivered: null, error: { code: 'MISSING_OR_DUPLICATE_RESPONSE' } },
    ]);
  });

  it('isolates duplicate or malformed shipment records', async () => {
    const bad = record(b, '56').replace('</最新ステータス>', '</最新ステータス><最新ステータス>90</最新ステータス>');
    const { tracker } = scheduler(fetchMock(wrap(xml(record(a) + record(a) + bad + record(c)))));
    expect(await tracker.track(input([a, b, c]))).toMatchObject([
      { error: { code: 'MISSING_OR_DUPLICATE_RESPONSE' } },
      { error: { code: 'INVALID_SHIPMENT_RECORD' } },
      { delivered: true },
    ]);
  });

  it.each(['05', '06', '10'])('stops subsequent batches and sessions after auth error %s', async code => {
    const send = fetchMock(wrap(xml(businessError(code))));
    const { tracker } = scheduler(send);
    const numbers = Array.from({ length: 21 }, (_, i) => String(i + 1).padStart(12, '0'));
    const results = await tracker.track(input(numbers));
    expect(results).toHaveLength(21);
    expect(results.every(result => result.delivered === null && result.error?.kind === 'authentication')).toBe(true);
    await tracker.track(input([a], { force_refresh: true }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps SOAP Fault, HTTP error, HTTP authentication and redirect distinct', async () => {
    const fault = envelope('<soap:Fault><soap:Reason><soap:Text>PrivateFaultMessage</soap:Text></soap:Reason></soap:Fault>');
    expect((await transport(fetchMock(fault, 500))([a])).error).toMatchObject({ kind: 'soap_fault', http_status: 500 });
    expect((await transport(fetchMock('PrivateErrorMessage', 503))([a])).error).toMatchObject({ kind: 'http', http_status: 503 });
    expect((await transport(fetchMock('', 403))([a])).error).toMatchObject({ kind: 'authentication', http_status: 403 });
    expect((await transport(fetchMock('', 302, { location: 'https://example.invalid' }))([a])).error?.code).toBe('HTTP_REDIRECT');
  });

  it('times out while reading a stalled response body', async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          options?.signal?.addEventListener('abort', () => controller.error(options.signal?.reason), { once: true });
        },
      });
      return new Response(body);
    });
    expect((await transport(send, 10)([a])).error).toEqual({ kind: 'timeout', code: 'TIMEOUT' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['malformed SOAP', '<broken>'],
    ['malformed business XML', wrap('<問合せ応答>')],
    ['external entity declaration', wrap('<!DOCTYPE x SYSTEM "file:///nonexistent">' + xml(''))],
    ['outer DTD', '<!DOCTYPE x>' + wrap(xml(''))],
    ['processing instruction', wrap(xml('<?untrusted anything?>' + record(a)))],
    ['wrong SOAP namespace', envelope('<foo/>', 'urn:other')],
    ['wrong wrapper', envelope('<foo/>')],
    ['multiple roots', wrap(xml('') + xml(''))],
    ['recipient flag on', wrap(xml(record(a), '1'))],
  ])('rejects %s', async (_name, body) => {
    expect((await transport(fetchMock(body))([a])).error?.kind).toBe('invalid_response');
  });

  it('limits both streamed bytes and announced Content-Length', async () => {
    const streamed = fetchMock('x'.repeat(maxResponseBytes + 1));
    const announced = fetchMock('', 200, { 'content-length': String(maxResponseBytes + 1) });
    for (const send of [streamed, announced]) {
      expect((await transport(send)([a])).error?.code).toBe('RESPONSE_TOO_LARGE');
    }
  });

  it('never returns or logs raw errors, credentials, names, phone numbers or carrier XML', async () => {
    const logged = ['error', 'warn', 'info', 'log'].map(level =>
      vi.spyOn(console, level as 'error' | 'warn' | 'info' | 'log').mockImplementation(() => {}));
    const privateFields = '<届け先情報><住所>PrivateAddressMarker</住所><氏名>PrivatePersonMarker</氏名>' +
      '<電話番号>000-0000-0000</電話番号></届け先情報>';
    const success = record(a, '12', event('到着店情報', '12', '1231', '1100')).replace(
      '</宅急便データ>', privateFields + '</宅急便データ>');
    const { tracker } = scheduler(fetchMock(wrap(xml(success))));
    const [result] = await tracker.track(input([a], { include_history: true }));
    const [cached] = await tracker.track(input([a], { include_history: true }));
    const failed = await transport(vi.fn<typeof fetch>().mockRejectedValue(new Error(credentials.password)))([a]);
    const serialized = JSON.stringify([result, cached, failed]);
    for (const marker of [credentials.password, credentials.customerCode, credentials.ip, 'Private', '000-0000-0000', '問合せ応答']) {
      expect(serialized).not.toContain(marker);
    }
    for (const log of logged) expect(log).not.toHaveBeenCalled();
  });
});

describe('Yamato batching and cache', () => {
  it.each([20, 21, 42])('splits %d unique inputs with deduplication and 5 seconds from each end', async count => {
    const numbers = Array.from({ length: count }, (_, i) => String(i + 1).padStart(12, '0'));
    const requested = vi.fn(async (batch: readonly string[]) =>
      ({ results: batch.map(number => emptyResult(number, null, fetched.toISOString())) }));
    let time = 0;
    const sleep = vi.fn(async (ms: number) => { time += ms; });
    const tracker = new TrackingBatcher({ transport: requested }, undefined, () => time, sleep, () => fetched);
    expect(await tracker.track(input([...numbers, '0000-0000-0001', 'bad']))).toHaveLength(count + 1);
    const sizes = requested.mock.calls.map(([batch]) => batch.length);
    expect(sizes).toEqual(count === 20 ? [20] : count === 21 ? [20, 1] : [20, 20, 2]);
    expect(sleep.mock.calls).toEqual(sizes.slice(1).map(() => [5000]));
  });

  it('serializes concurrent callers and measures delay after completion', async () => {
    let time = 0;
    let resolveFirst!: () => void;
    const firstResponse = new Promise<void>(resolve => { resolveFirst = resolve; });
    const callTimes: number[] = [];
    const requested = vi.fn(async (batch: readonly string[]) => {
      callTimes.push(time);
      if (batch[0] === a) await firstResponse;
      return { results: batch.map(number => emptyResult(number, null)) };
    });
    const tracker = new TrackingBatcher({ transport: requested }, undefined, () => time, async ms => { time += ms; });
    const first = tracker.track(input([a]));
    const second = tracker.track(input([b]));
    await Promise.resolve();
    time = 12_000;
    expect(callTimes).toEqual([0]);
    resolveFirst();
    await Promise.all([first, second]);
    expect(callTimes).toEqual([0, 17_000]);
  });

  it('keeps a successful batch when a later batch fails without retry', async () => {
    const numbers = Array.from({ length: 21 }, (_, i) => String(i + 1).padStart(12, '0'));
    const send = fetchMock('', 503).mockResolvedValueOnce(new Response(wrap(xml(numbers.slice(0, 20).map(number => record(number)).join('')))));
    const { tracker } = scheduler(send);
    const results = await tracker.track(input(numbers));
    expect(results.slice(0, 20).every(result => result.delivered)).toBe(true);
    expect(results[20]).toMatchObject({ delivered: null, error: { kind: 'http' } });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('uses cached history on demand, expires by status and supports a forced refresh', async () => {
    let time = 0;
    const cache = new TrackingCache(() => time);
    const send = fetchMock(wrap(xml(record(a) + record(b, '56') + businessError('02', c))));
    const { tracker } = scheduler(send, cache);
    const live = await tracker.track(input([a, b, c]));
    expect(live[0]).not.toHaveProperty('history');
    time = 29 * 60_000;
    const cached = await tracker.track(input([a, b, c], { include_history: true }));
    expect(cached.every(result => result.cached && Array.isArray(result.history))).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    time = 30 * 60_000;
    expect((await tracker.track(input([b])))[0].cached).toBe(false);
    time = 60 * 60_000;
    expect((await tracker.track(input([c])))[0].cached).toBe(false);
    expect((await tracker.track(input([a], { force_refresh: true })))[0].cached).toBe(false);
    time += 24 * 60 * 60_000;
    expect((await tracker.track(input([a])))[0].cached).toBe(false);
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('bounds cache entries and does not cache failures', () => {
    const cache = new TrackingCache(() => 0, 1);
    cache.put(emptyResult(a, null));
    cache.put(emptyResult(b, { kind: 'authentication', code: 'TEST_ERROR' }));
    expect(cache.get(a)?.cached).toBe(true);
    expect(cache.get(b)).toBeUndefined();
    cache.put(emptyResult(c, null));
    expect(cache.get(a)).toBeUndefined();
    expect(cache.get(c)?.cached).toBe(true);
  });
});

const configuredEnv = {
  YAMATO_TRACKING_ENABLED: 'true', YAMATO_CUSTOMER_CODE: credentials.customerCode,
  YAMATO_CUSTOMER_BRANCH: credentials.branch, YAMATO_PASSWORD: credentials.password,
  YAMATO_CLIENT_IP: credentials.ip, YAMATO_TRACKING_SINGLE_PROCESS: 'true',
  YAMATO_SOAP_BINDING: JSON.stringify(binding),
};

describe('Yamato MCP configuration and integration', () => {
  it('does not access the network in disabled or incomplete configurations', async () => {
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', send);
    for (const [env, code] of [
      [{}, 'TRACKING_DISABLED'],
      [{ YAMATO_TRACKING_ENABLED: 'true' }, 'CREDENTIALS_MISSING_OR_INVALID'],
      [{ ...configuredEnv, YAMATO_SOAP_BINDING: '' }, 'SOAP_BINDING_UNCONFIRMED'],
      [{ ...configuredEnv, YAMATO_TRACKING_SINGLE_PROCESS: '' }, 'SINGLE_PROCESS_NOT_CONFIRMED'],
    ] as const) {
      const tracker = new TrackingBatcher(configureYamatoTracking(env));
      expect(await tracker.track(input([a]))).toMatchObject([{ delivered: null, fetched_at: null, error: { code } }]);
    }
    expect(readSoapBinding(JSON.stringify({ ...binding, parameter: { ...binding.parameter, name: '<bad>' } }))).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('registers a read-only tool, validates inputs and shares a cache across MCP requests', async () => {
    for (const [name, value] of Object.entries(configuredEnv)) vi.stubEnv(name, value);
    vi.stubEnv('RMS_MCP_API_KEY', 'synthetic-key');
    vi.stubEnv('ALLOWED_HOSTS', 'localhost,127.0.0.1');
    const listener = buildApp().listen(0);
    const { port } = listener.address() as { port: number };
    const upstream = fetchMock(wrap(xml(record(a))));
    const localFetch = fetch;
    vi.stubGlobal('fetch', (url: string, options: RequestInit) =>
      url.startsWith('https://inter-consistent2.') ? upstream(url, options) : localFetch(url, options));
    const rpc = async (method: string, params: unknown = {}) => {
      const response = await localFetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', accept: 'application/json, text/event-stream',
          authorization: 'Bearer synthetic-key',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const text = await response.text();
      const data = text.trimStart().startsWith('{') ? text : text.split('\n').find(line => line.startsWith('data:'))!.slice(5);
      return JSON.parse(data);
    };
    const args = (shipments: unknown) => ({ name: 'rms_track_shipments', arguments: { shipments } });
    try {
      const listed = (await rpc('tools/list')).result.tools;
      expect(listed).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'rms_health' }),
        expect.objectContaining({ name: 'rms_track_shipments', annotations: expect.objectContaining({ readOnlyHint: true, destructiveHint: false }) }),
      ]));
      for (const bad of [[], [null], [{ carrier: 'yamato', tracking_number: 1 }]]) {
        const invalid = await rpc('tools/call', args(bad));
        expect(invalid.result?.isError || invalid.error?.code).toBeTruthy();
      }
      const shipments = [
        { carrier: 'yamato', tracking_number: a }, { carrier: 'sagawa', tracking_number: b },
        { carrier: 'yamato', tracking_number: 'bad' },
      ];
      const results = await Promise.all([rpc('tools/call', args(shipments)), rpc('tools/call', args(shipments))]);
      const parsed = results.map(result => JSON.parse(result.result.content[0].text).results);
      for (const payload of parsed) expect(payload).toMatchObject([
        { tracking_number: a, delivered: true },
        { carrier: null, tracking_number: null, error: { code: 'UNSUPPORTED_CARRIER' } },
        { carrier: 'yamato', tracking_number: null, error: { code: 'INVALID_TRACKING_NUMBER' } },
      ]);
      expect(parsed.map(payload => payload[0].cached).sort()).toEqual([false, true]);
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>(resolve => listener.close(() => resolve()));
    }
  });
});
