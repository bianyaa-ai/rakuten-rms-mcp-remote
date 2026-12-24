import { classify, emptyResult, estimateTimestamp, type TrackingError, type TrackingEvent, type TrackingResult } from './yamato-tracking-core.js';
import { childNamed, childrenNamed, field, invalidXml, type XmlElement } from './yamato-tracking-xml.js';

export type BatchResponse = { results: TrackingResult[]; error?: TrackingError };

const parcelTypes = new Set(['01', '03', '08']);
const businessErrors = new Map([
  ['01', 'TRACKING_NUMBER_REQUIRED'], ['02', 'TRACKING_NUMBER_NOT_REGISTERED'],
  ['03', 'TRACKING_NUMBER_REJECTED'], ['04', 'TRACKING_NUMBER_UNSUPPORTED'],
  ['05', 'CARRIER_AUTHENTICATION_FAILED'], ['06', 'CARRIER_IP_REJECTED'],
  ['07', 'CARRIER_SEARCH_OPTIONS_REJECTED'], ['08', 'CARRIER_LIMIT_EXCEEDED'],
  ['09', 'CARRIER_SEARCH_CRITERIA_REJECTED'], ['10', 'CARRIER_PASSWORD_REJECTED'],
  ['11', 'CARRIER_OUTSIDE_SERVICE_HOURS'], ['51', 'CARRIER_REQUEST_XML_REJECTED'],
]);

function businessError(carrierCode: string): TrackingError {
  return {
    kind: ['05', '06', '10'].includes(carrierCode) ? 'authentication' : 'business',
    code: businessErrors.get(carrierCode) ?? (/^[789]/.test(carrierCode) ? 'CARRIER_SYSTEM_ERROR' : 'CARRIER_UNKNOWN_ERROR'),
    carrier_code: carrierCode,
  };
}

function statusCode(value: string | null): string | null {
  return value && /^(?:[0-9]{2}|[0-9]{4})$/.test(value) ? value : null;
}

function event(node: XmlElement, now: Date): TrackingEvent | null {
  const code = statusCode(field(node, 'ステータス'));
  if (!code) return null;
  const at = estimateTimestamp(field(node, '作業日付'), field(node, '作業時間'), now);
  return {
    status_code: code, status_label: classify(code).status_label, occurred_at: at,
    occurred_at_estimated: at ? true : null,
  };
}

function matchedTime(events: TrackingEvent[], code: string | null): string | null {
  const candidates = events.filter(item => item.status_code === code);
  if (!candidates.length || candidates.some(item => !item.occurred_at)) return null;
  return candidates.map(item => item.occurred_at!).sort().at(-1) ?? null;
}

function normalizeRecord(
  record: XmlElement, inquiry: XmlElement, product: XmlElement, number: string, now: Date,
): TrackingResult {
  const result = emptyResult(number, null, now.toISOString());
  const code = statusCode(field(product, '最新ステータス'));
  result.status_code = code;
  if (record.name !== '宅急便データ' || !parcelTypes.has(field(product, '商品種別') ?? '')) {
    result.error = { kind: 'business', code: 'UNSUPPORTED_PRODUCT_TYPE' };
    return result;
  }

  Object.assign(result, classify(code));
  const groups = inquiry.children.filter(node =>
    node.namespace === inquiry.namespace && ['発送店情報', '到着店情報', '作業情報'].includes(node.name));
  const events = groups.flatMap(group => {
    const info = childNamed(group, '宅急便情報');
    const item = info && event(info, now);
    return item ? [{ group: group.name, item }] : [];
  });
  result.history = events.map(({ item }) => item);

  // The parcel status table places all supported delivery-completion codes in 到着店情報.
  // Match the latest product status. An older completion or an unrelated event is insufficient.
  const eligible = result.delivered ? events.filter(({ group }) => group === '到着店情報') : events;
  const at = matchedTime(eligible.map(({ item }) => item), code);
  result.status_updated_at = at;
  result.status_updated_at_estimated = at ? true : null;
  if (result.delivered) {
    result.delivered_at = at;
    result.delivered_at_estimated = at ? true : null;
  }
  return result;
}

export function parseBusinessResponse(root: XmlElement, requested: readonly string[], now: Date): BatchResponse {
  if (root.name !== '問合せ応答' || root.namespace || root.text) return invalidXml();
  const header = childNamed(root, 'ヘッダ情報');
  if (!header || field(header, '検索区分') !== '01' || field(header, '届け先情報表示フラグ') !== '0') {
    return invalidXml();
  }
  const expected = new Set(requested);
  const results: TrackingResult[] = [];
  let batchError: TrackingError | undefined;
  for (const item of childrenNamed(root, 'エラー情報')) {
    const code = field(item, 'エラーコード');
    if (!code || !/^[0-9]{2}$/.test(code)) return invalidXml();
    const error = businessError(code);
    const number = field(item, '検索条件');
    if (error.kind === 'authentication') return { results: [], error };
    if (!number) {
      batchError ??= error;
    } else if (expected.has(number)) {
      const result = emptyResult(number, error, now.toISOString());
      if (code === '02') result.status = 'not_found';
      results.push(result);
    }
  }
  for (const record of root.children) {
    if (record.namespace || !record.name.endsWith('データ')) continue;
    const inquiries = childrenNamed(record, '問い合わせ情報');
    if (inquiries.length !== 1) continue;
    const inquiry = inquiries[0];
    const products = childrenNamed(inquiry, '商品情報');
    const matches = products.flatMap(product => {
      const identifiers = childrenNamed(product, '伝票番号');
      if (identifiers.length !== 1 || identifiers[0].children.length) return [];
      const number = identifiers[0].text;
      return number && expected.has(number) ? [{ product, number }] : [];
    });
    for (const { product, number } of matches) {
      try {
        results.push(normalizeRecord(record, inquiry, product, number, now));
      } catch {
        results.push(emptyResult(number, { kind: 'invalid_response', code: 'INVALID_SHIPMENT_RECORD' }, now.toISOString()));
      }
    }
  }
  return { results, error: batchError };
}
