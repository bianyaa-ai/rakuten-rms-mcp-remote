import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { TrackingCache } from './yamato-tracking-cache.js';
import {
  emptyResult, MAX_BATCH, normalizeTracking, validCredentials,
  type TrackingError, type TrackingResult, type YamatoCredentials,
} from './yamato-tracking-core.js';
import type { BatchResponse } from './yamato-tracking-response.js';
import { createYamatoTransport, readSoapBinding } from './yamato-tracking-soap.js';

export const trackingInput = z.strictObject({
  shipments: z.array(z.strictObject({
    carrier: z.string().min(1).max(32).describe('配送会社。現在は yamato に対応'),
    tracking_number: z.string().min(1).max(32).describe('12桁または4桁ずつハイフンで区切った伝票番号'),
  })).min(1).max(100),
  include_history: z.boolean().default(false),
  force_refresh: z.boolean().default(false),
});
type TrackingInput = z.output<typeof trackingInput>;

function configurationError(code: string): TrackingError {
  return { kind: 'configuration', code };
}

export function configureYamatoTracking(env: NodeJS.ProcessEnv): { transport: Transport } | { error: TrackingError } {
  if (env.YAMATO_TRACKING_ENABLED !== 'true') return { error: configurationError('TRACKING_DISABLED') };
  const credentials: YamatoCredentials = {
    ip: env.YAMATO_CLIENT_IP ?? '',
    customerCode: env.YAMATO_CUSTOMER_CODE ?? '',
    branch: env.YAMATO_CUSTOMER_BRANCH,
    password: env.YAMATO_PASSWORD ?? '',
  };
  if (!validCredentials(credentials)) return { error: configurationError('CREDENTIALS_MISSING_OR_INVALID') };
  const binding = readSoapBinding(env.YAMATO_SOAP_BINDING ?? '');
  if (!binding) return { error: configurationError('SOAP_BINDING_UNCONFIRMED') };
  if (env.YAMATO_TRACKING_SINGLE_PROCESS !== 'true') {
    return { error: configurationError('SINGLE_PROCESS_NOT_CONFIRMED') };
  }
  return { transport: createYamatoTransport(credentials, binding) };
}

type Transport = (numbers: readonly string[]) => Promise<BatchResponse>;
const intervalMs = 5_000;

export class TrackingBatcher {
  private tail: Promise<unknown> = Promise.resolve();
  private lastResponse: number | undefined;
  private authError: TrackingError | undefined;

  constructor(
    private readonly config: { transport: Transport } | { error: TrackingError },
    private readonly cache = new TrackingCache(),
    private readonly monotonic = () => performance.now(),
    private readonly sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
    private readonly now = () => new Date(),
  ) {}

  track(input: TrackingInput): Promise<TrackingResult[]> {
    const run = this.tail.then(() => this.run(input));
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async run(input: TrackingInput): Promise<TrackingResult[]> {
    const results = new Map<string | number, TrackingResult>();
    const pending: string[] = [];
    const seen = new Set<string>();
    for (const [index, shipment] of input.shipments.entries()) {
      if (shipment.carrier !== 'yamato') {
        results.set(index, { ...emptyResult(null, { kind: 'input', code: 'UNSUPPORTED_CARRIER' }), carrier: null });
        continue;
      }
      const number = normalizeTracking(shipment.tracking_number);
      if (!number) {
        results.set(index, emptyResult(null, { kind: 'input', code: 'INVALID_TRACKING_NUMBER' }));
        continue;
      }
      if (seen.has(number)) continue;
      seen.add(number);
      const cached = !input.force_refresh && this.cache.get(number);
      if (cached) results.set(number, cached);
      else pending.push(number);
    }

    for (let offset = 0; offset < pending.length; offset += MAX_BATCH) {
      const batch = pending.slice(offset, offset + MAX_BATCH);
      const config = this.config;
      if ('error' in config || this.authError) {
        const error = 'error' in config ? config.error : this.authError!;
        for (const number of batch) results.set(number, emptyResult(number, error));
        continue;
      }
      if (this.lastResponse !== undefined) {
        let remaining = intervalMs - (this.monotonic() - this.lastResponse);
        while (remaining > 0) {
          await this.sleep(Math.ceil(remaining));
          remaining = intervalMs - (this.monotonic() - this.lastResponse);
        }
      }
      let response: BatchResponse;
      try {
        response = await config.transport(batch);
      } catch {
        response = { results: [], error: { kind: 'network', code: 'TRANSPORT_ERROR' } };
      } finally {
        this.lastResponse = this.monotonic();
      }
      const fetchedAt = this.now().toISOString();
      if (response.error?.kind === 'authentication') this.authError = response.error;
      for (const number of batch) {
        const matches = response.results.filter(result => result.tracking_number === number);
        const result = matches.length === 1 ? matches[0] : emptyResult(number,
          (matches.length === 0 && response.error) || {
            kind: 'invalid_response', code: 'MISSING_OR_DUPLICATE_RESPONSE',
          }, fetchedAt);
        this.cache.put(result);
        results.set(number, result);
      }
    }

    const output = new Set<string | number>();
    return input.shipments.flatMap((shipment, index) => {
      const key = (shipment.carrier === 'yamato' && normalizeTracking(shipment.tracking_number)) || index;
      const result = results.get(key);
      if (!result || output.has(key)) return [];
      output.add(key);
      const copy = { ...result };
      if (input.include_history) copy.history ??= [];
      else delete copy.history;
      return [copy];
    });
  }
}

// MCP sessions construct separate servers. Share one scheduler, cache and auth circuit per process.
let processTracker: TrackingBatcher | undefined;

export function registerTrackingTool(server: McpServer): void {
  server.registerTool('rms_track_shipments', {
    title: 'ヤマト運輸 配送追跡',
    description: '送り状番号で最新の配送状況と配達完了日時をまとめて照会します。対応はヤマト運輸のみ。注文や配送内容を変更しません。',
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: trackingInput,
  }, async input => {
    processTracker ??= new TrackingBatcher(configureYamatoTracking(process.env));
    const results = await processTracker.track(input);
    return { content: [{ type: 'text' as const, text: JSON.stringify({ results }) }] };
  });
}
