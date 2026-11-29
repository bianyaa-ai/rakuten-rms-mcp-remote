import { inflateRawSync } from "node:zlib";
import { decodeCp932 } from "../../src/rpp/cp932.js";

/** Minimal in-memory ZIP reader (stored/deflate, no zip64, no encryption). Nothing is written to disk. */
export interface ZipEntry {
  name: string;
  data: Buffer;
}
export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
}
const DEFAULT_LIMITS: ZipLimits = { maxEntries: 20, maxEntryBytes: 20_000_000 };

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function readZip(buf: Buffer, limits: ZipLimits = DEFAULT_LIMITS): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error("ZIPの終端レコードが見つかりません");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error("zip64は未対応です");
  if (count > limits.maxEntries) throw new Error(`ZIPのエントリ数が多すぎます（上限 ${limits.maxEntries}）`);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("ZIPの中央ディレクトリが壊れています");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    const name = flags & 0x800 ? nameBytes.toString("utf8") : (decodeCp932(nameBytes) ?? nameBytes.toString("latin1"));
    if (flags & 1) throw new Error("暗号化されたZIPは未対応です");
    if (/(^|[\\/])\.\.([\\/]|$)|^[\\/]|^[A-Za-z]:/.test(name)) throw new Error(`危険なエントリ名です: ${name}`);
    if (usize > limits.maxEntryBytes) throw new Error(`ZIPエントリが大きすぎます: ${name}`);
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error("ZIPのローカルヘッダーが壊れています");
    const start = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: limits.maxEntryBytes });
    else throw new Error(`未対応の圧縮方式です: ${method}`);
    if (data.length !== usize || crc32(data) !== crc) throw new Error(`ZIPエントリの整合性検査に失敗: ${name}`);
    if (!name.endsWith("/")) out.push({ name, data });
  }
  return out;
}
