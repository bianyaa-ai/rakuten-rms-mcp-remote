import { isIPv4 } from 'node:net';

export interface YamatoCredentials {
  ip: string;
  customerCode: string;
  branch?: string;
  password: string;
}

export const MAX_BATCH = 20;

export function normalizeTracking(value: string): string | null {
  const number = value.trim();
  if (!/^(?:[0-9]{12}|[0-9]{4}-[0-9]{4}-[0-9]{4})$/.test(number)) return null;
  return number.replaceAll('-', '');
}

export function validCredentials({ ip, customerCode, branch, password }: YamatoCredentials): boolean {
  return isIPv4(ip) && /^[A-Za-z0-9]{1,12}$/.test(customerCode) &&
    (!branch || /^[A-Za-z0-9]{3}$/.test(branch)) &&
    /^(?=.*[A-Za-z])[A-Za-z0-9]{4,12}$/.test(password);
}

export function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

export function buildRequest(credentials: YamatoCredentials, numbers: readonly string[]): string {
  if (!validCredentials(credentials)) throw new Error('INVALID_CREDENTIAL_FORMAT');
  const normalized = numbers.map(normalizeTracking);
  if (!normalized.length || normalized.length > MAX_BATCH || normalized.includes(null)) {
    throw new Error('INVALID_TRACKING_BATCH');
  }
  const { ip, customerCode, branch, password } = credentials;
  const tag = (name: string, value: string) => `<${name}>${escapeXml(value)}</${name}>`;
  return '<?xml version="1.0" encoding="UTF-8"?><問合せ要求><基本情報>' +
    tag('IPアドレス', ip) + tag('顧客コード', customerCode) +
    (branch ? tag('顧客コード枝番', branch) : '') + tag('パスワード', password) +
    '</基本情報><検索オプション><検索区分>01</検索区分><届け先情報表示フラグ>0</届け先情報表示フラグ>' +
    '</検索オプション><検索条件>' + normalized.map(number => tag('伝票番号', number!)).join('') +
    '</検索条件></問合せ要求>';
}

export type Status = 'delivered' | 'in_transit' | 'returned' | 'review' | 'unknown' | 'not_found' | 'error';
export type TrackingError = {
  kind: 'input' | 'configuration' | 'authentication' | 'business' | 'soap_fault' | 'http' |
    'timeout' | 'invalid_response' | 'network';
  code: string;
  carrier_code?: string;
  http_status?: number;
};

export type TrackingEvent = {
  status_code: string;
  status_label: string | null;
  occurred_at: string | null;
  occurred_at_estimated: true | null;
};

export type TrackingResult = {
  carrier: 'yamato' | null;
  tracking_number: string | null;
  status: Status;
  status_code: string | null;
  status_label: string | null;
  status_updated_at: string | null;
  status_updated_at_estimated: true | null;
  delivered: boolean | null;
  delivered_at: string | null;
  delivered_at_estimated: true | null;
  history?: TrackingEvent[];
  fetched_at: string | null;
  source: 'yamato_xml' | null;
  cached: boolean;
  error: TrackingError | null;
};

export function emptyResult(
  number: string | null, error: TrackingError | null, fetchedAt: string | null = null,
): TrackingResult {
  return {
    carrier: 'yamato', tracking_number: number, status: error ? 'error' : 'unknown',
    status_code: null, status_label: null, status_updated_at: null, status_updated_at_estimated: null,
    delivered: null, delivered_at: null, delivered_at_estimated: null, fetched_at: fetchedAt,
    source: fetchedAt ? 'yamato_xml' : null, cached: false, error,
  };
}

const deliveredCodes = new Set(['12', '21', '27', '67', '90']);
const transitLabels = new Map([
  ['01', '発送済み'], ['02', '発送'], ['03', '配達中'], ['14', '配達準備中'],
  ['22', '配達店到着'], ['23', '作業店通過'], ['29', '作業店通過'], ['30', '作業店通過'],
  ['31', '発送'], ['32', '発送'], ['46', '発送'], ['47', '発送'], ['48', '発送'], ['49', '発送'],
  ['56', '輸送中'], ['57', '荷物受付'], ['58', '配達予定'], ['61', '荷物受付'],
  ['69', '作業店到着'], ['72', '荷物受付'], ['73', '配達店到着'], ['98', '持ち出し中'],
]);
const reviewLabels = new Map([
  ['04', '持戻（ご不在）'], ['05', '持戻（休業）'], ['06', '持戻（住所不明）'],
  ['07', '持戻（転居）'], ['08', '持戻（受取ご辞退）'], ['09', '調査中'], ['10', '発送中止'],
  ['11', '持戻（その他）'], ['13', '調査中'], ['15', '調査中'], ['16', '調査中'], ['17', '調査中'],
  ['18', '配達担当店保管中'], ['19', '一時保管中'], ['20', '引渡'], ['24', '保管中'], ['25', '保管中'],
  ['26', '返品'], ['28', '通関完了'], ['33', '保管中'], ['45', '調査中'], ['50', '転送／返品'],
  ['51', '調査中'], ['52', '調査中'], ['55', '調査中'], ['59', 'ご来店予定（保管中）'],
  ['60', '配達日・時間帯指定（保管中）'], ['63', '保管中（ご指定店）'], ['64', '返品（持戻保管中）'],
  ['65', '返品（持戻保管中）'], ['66', '返品（持戻保管中）'], ['68', '持戻（ご不在）'],
  ['70', '溶解完了'], ['71', '調査中'], ['76', '調査中'], ['77', '調査中（住所不明）'],
  ['78', '調査中（転居先不明）'], ['79', '調査中（受取ご辞退）'], ['81', '転送'], ['82', '返品'],
  ['89', '宅配ボックスお届け準備'], ['91', '持戻（宅配BOX不可）'], ['92', '持戻（宅配BOX不可）'],
  ['95', 'お客様引渡完了'], ['96', '持戻（ポスト投函不可）'], ['97', '持戻'],
]);

// Only the 宅急便 records for products 01, 03 and 08 use this classification.
export function classify(code: string | null): Pick<TrackingResult, 'status' | 'status_label' | 'delivered'> {
  if (code && deliveredCodes.has(code)) {
    return { status: 'delivered', status_label: code === '90' ? '配達完了（宅配ボックス）' : '配達完了', delivered: true };
  }
  const transitLabel = code && transitLabels.get(code);
  if (transitLabel) return { status: 'in_transit', status_label: transitLabel, delivered: false };
  if (code === '83') return { status: 'returned', status_label: '返品完了', delivered: null };
  const reviewLabel = code && reviewLabels.get(code);
  if (reviewLabel) return { status: 'review', status_label: reviewLabel, delivered: null };
  return { status: 'unknown', status_label: null, delivered: null };
}

// Carrier supplies MMDD and HHMM. The published 90-day window bounds the
// candidate year, but any reconstructed timestamp is still marked estimated.
export function estimateTimestamp(mmdd: string | null, hhmm: string | null, fetchedAt: Date): string | null {
  if (!mmdd || !hhmm || !/^[0-9]{4}$/.test(mmdd) || !/^[0-9]{4}$/.test(hhmm)) return null;
  const month = Number(mmdd.slice(0, 2));
  const day = Number(mmdd.slice(2));
  const hour = Number(hhmm.slice(0, 2));
  const minute = Number(hhmm.slice(2));
  const jstOffset = 9 * 60 * 60 * 1000;
  const now = fetchedAt.getTime();
  const currentYear = new Date(now + jstOffset).getUTCFullYear();
  if (hour > 23 || minute > 59 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  for (const year of [currentYear, currentYear - 1]) {
    const local = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) continue;
    const age = now - (local.getTime() - jstOffset);
    if (age >= 0 && age <= 90 * 24 * 60 * 60 * 1000) {
      return `${local.toISOString().slice(0, 19)}+09:00`;
    }
  }
  return null;
}
