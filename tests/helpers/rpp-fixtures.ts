import { deflateRawSync } from 'node:zlib';
import { encodeCp932 } from '../../src/rpp/cp932.js';
import { crc32 } from '../../local-tools/rpp-browser/zip.js';
import { type Kind } from '../../local-tools/rpp-browser/verify.js';

// Synthetic fixtures only (no private shop data).
// ---------- synthetic files ----------
export const PERIOD = { start: '2026-11-01', end: '2026-11-28' };
const METRICS = ['CTR(%)', 'クリック数(合計)', '実績額(合計)', 'CPC実績(合計)', '売上金額(合計720時間)', '売上件数(合計720時間)', '売上金額(合計12時間)', '売上件数(合計12時間)'];
const COMMON = ['コントロールカラム', '日付', '商品ページURL', '商品管理番号', '商品名'];
const q = (v: string) => `"${v}"`;
export function report(kind: 'item' | 'keyword', period = '2026-11-01 - 2026-11-28') {
  const head = kind === 'item' ? [...COMMON, '入札単価', '商品CPC', ...METRICS] : [...COMMON, 'キーワード', '一括キーワード運用機能', '目安CPC', 'キーワードCPC', ...METRICS];
  const row = head.map((h) => q(h === '日付' ? '2026年11月01日～2026年11月28日' : h === '商品管理番号' ? 'a1' : h === 'キーワード' ? 'ｼｭｰｽﾞ' : h === 'クリック数(合計)' ? '10' : h === '実績額(合計)' ? '1000' : '')).join(',');
  return [q('実行日時: 2026-11-29 09:01:14'), '', q('検索条件'), q(`集計単位: ${kind === 'item' ? '商品別' : 'キーワード'}`), q(`集計期間: 全期間で集計 ${period}`), q('■■■■■ここから上は行ごと削除してください■■■■■'), head.map(q).join(','), row].join('\r\n') + '\r\n';
}
export const FILES: Record<Kind, string> = {
  item_report: report('item'),
  keyword_report: report('keyword'),
  item_settings: 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,除外登録済み商品\r\n,a1,商品A,1000,https://i.example/a1,22,No\r\n',
  keyword_settings: 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,キーワード,キーワードCPC,目安CPC\r\n,a1,商品A,1000,https://i.example/a1,22,シューズ,40,55\r\n',
  exclusion_list: 'コントロールカラム,商品管理番号\r\n'
};
export const cp932 = (s: string) => {
  const e = encodeCp932(s);
  if (!e.ok) throw new Error('fixture not encodable');
  return Buffer.from(e.bytes);
};

export function makeZip(entries: { name: string; data: Buffer; method?: 0 | 8; flags?: number; badCrc?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const comp = method === 8 ? deflateRawSync(e.data) : e.data;
    const name = Buffer.from(e.name, 'utf8');
    const flags = 0x800 | (e.flags ?? 0);
    const crc = (crc32(e.data) ^ (e.badCrc ? 1 : 0)) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(e.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, comp);
    centrals.push(ch, name);
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
export const zipOf = (kind: Kind, text = FILES[kind]) => makeZip([{ name: `${kind}.csv`, data: cp932(text) }]);

