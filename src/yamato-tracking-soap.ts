import { z } from 'zod';
import { buildRequest, escapeXml, type TrackingError, type YamatoCredentials } from './yamato-tracking-core.js';
import { parseBusinessResponse, type BatchResponse } from './yamato-tracking-response.js';
import { childNamed, invalidXml, parseXml, type XmlElement } from './yamato-tracking-xml.js';

const endpoint = 'https://inter-consistent2.kuronekoyamato.co.jp/consistent2/cts';
export const soapNamespace = 'http://www.w3.org/2003/05/soap-envelope';
export const maxResponseBytes = 512 * 1024;
const contentType = 'application/soap+xml; charset=UTF-8';
const localName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/);
const namespace = z.string().max(256).regex(/^[^\s<>"'&]*$/);
const expandedName = z.strictObject({ name: localName, namespace });
const bindingSchema = z.strictObject({
  namespace: namespace.min(1),
  parameter: expandedName,
  responsePath: z.array(expandedName).max(4),
  action: z.string().max(256).regex(/^[!-~]+$/).refine(value => !/["\\]/.test(value)).optional(),
});

export type SoapBinding = z.infer<typeof bindingSchema>;

export function readSoapBinding(value: string): SoapBinding | undefined {
  try {
    const parsed = bindingSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function buildEnvelope(binding: SoapBinding, request: string): string {
  const parameter = binding.parameter;
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    `<s:Envelope xmlns:s="${soapNamespace}"><s:Body>` +
    `<m:provideXMLTraceService xmlns:m="${escapeXml(binding.namespace)}">` +
    `<${parameter.name} xmlns="${escapeXml(parameter.namespace)}">${escapeXml(request)}</${parameter.name}>` +
    '</m:provideXMLTraceService></s:Body></s:Envelope>';
}

function soapPayload(xml: string): XmlElement {
  const envelope = parseXml(xml);
  if (envelope.name !== 'Envelope' || envelope.namespace !== soapNamespace || envelope.text) return invalidXml();
  const body = childNamed(envelope, 'Body');
  if (!body || body.children.length !== 1 || body.text) return invalidXml();
  return body.children[0];
}

function responseXml(payload: XmlElement, binding: SoapBinding): XmlElement {
  let node = payload;
  for (const [index, expected] of binding.responsePath.entries()) {
    if (index > 0) {
      if (node.children.length !== 1 || node.text) return invalidXml();
      node = node.children[0];
    }
    if (node.name !== expected.name || node.namespace !== expected.namespace) return invalidXml();
  }
  if (!binding.responsePath.length) return node;
  if (node.children.length || !node.text) return invalidXml();
  return parseXml(node.text);
}

class ResponseTooLarge extends Error {}

async function boundedText(response: Response): Promise<string> {
  if (Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel();
    throw new ResponseTooLarge();
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: string[] = [];
  let length = 0;
  let completed = false;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        completed = true;
        break;
      }
      length += next.value.byteLength;
      if (length > maxResponseBytes) throw new ResponseTooLarge();
      parts.push(decoder.decode(next.value, { stream: true }));
    }
    return parts.join('') + decoder.decode();
  } finally {
    if (!completed) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function failure(kind: TrackingError['kind'], code: string, httpStatus?: number): BatchResponse {
  return { results: [], error: { kind, code, ...(httpStatus === undefined ? {} : { http_status: httpStatus }) } };
}

export function createYamatoTransport(
  credentials: YamatoCredentials,
  binding: SoapBinding,
  send: typeof fetch = fetch,
  clock = () => new Date(),
  timeoutMs = 15_000,
): (numbers: readonly string[]) => Promise<BatchResponse> {
  return async numbers => {
    const body = buildEnvelope(binding, buildRequest(credentials, numbers));
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response | undefined;
    try {
      response = await send(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': contentType + (binding.action ? `; action="${binding.action}"` : '') },
        body, signal, redirect: 'manual', cache: 'no-store',
      });
      if ([401, 403].includes(response.status)) {
        void response.body?.cancel().catch(() => {});
        return failure('authentication', 'HTTP_AUTHENTICATION_FAILED', response.status);
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {});
        return failure('http', 'HTTP_REDIRECT', response.status);
      }
      const payload = soapPayload(await boundedText(response));
      if (payload.name === 'Fault' && payload.namespace === soapNamespace) {
        return failure('soap_fault', 'SOAP_FAULT', response.status);
      }
      if (response.status !== 200) return failure('http', 'HTTP_ERROR', response.status);
      return parseBusinessResponse(responseXml(payload, binding), numbers, clock());
    } catch (error) {
      if (signal.aborted) return failure('timeout', 'TIMEOUT');
      if (!response) return failure('network', 'NETWORK_ERROR');
      if (response.status !== 200) return failure('http', 'HTTP_ERROR', response.status);
      if (error instanceof ResponseTooLarge) return failure('invalid_response', 'RESPONSE_TOO_LARGE');
      return failure('invalid_response', 'INVALID_XML_RESPONSE');
    }
  };
}
