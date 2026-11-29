/**
 * CP932 (Windows-31J) encoding feasibility without a dependency.
 *
 * Node ships a CP932-compatible DECODER (TextDecoder "shift_jis", WHATWG) but
 * no encoder. A reverse table is built lazily by decoding every single-byte and
 * double-byte sequence. encodeCp932 returns bytes only if every character is
 * representable AND decoding the bytes reproduces the input exactly.
 * If the runtime has no shift_jis decoder, encoding is reported as infeasible
 * and callers must fall back to UTF-8 text with an explicit limitation.
 */
let table: Map<string, number[]> | null | undefined;
let decoder: TextDecoder | null = null;

function build(): Map<string, number[]> | null {
  try {
    decoder = new TextDecoder("shift_jis", { fatal: true });
  } catch {
    return null;
  }
  const dec = decoder;
  const m = new Map<string, number[]>();
  const add = (bytes: number[]) => {
    try {
      const s = dec.decode(Uint8Array.from(bytes));
      if (s.length === 1 && s !== "\uFFFD" && !m.has(s)) m.set(s, bytes);
    } catch {
      /* invalid sequence */
    }
  };
  for (let b = 0x00; b <= 0x7f; b++) add([b]);
  for (let b = 0xa1; b <= 0xdf; b++) add([b]);
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    if (lead > 0x9f && lead < 0xe0) continue;
    for (let trail = 0x40; trail <= 0xfc; trail++) if (trail !== 0x7f) add([lead, trail]);
  }
  return m;
}

export function cp932Available(): boolean {
  if (table === undefined) table = build();
  return table !== null;
}

export type Cp932Result =
  | { ok: true; bytes: Uint8Array; roundtripVerified: true }
  | { ok: false; reason: "decoder_unavailable" | "unencodable" | "roundtrip_mismatch"; unencodable: string[] };

export function encodeCp932(text: string): Cp932Result {
  if (!cp932Available() || !table || !decoder) return { ok: false, reason: "decoder_unavailable", unencodable: [] };
  const out: number[] = [];
  const bad = new Set<string>();
  for (const ch of text) {
    const b = table.get(ch);
    if (!b) bad.add(ch);
    else out.push(...b);
  }
  if (bad.size > 0) return { ok: false, reason: "unencodable", unencodable: [...bad] };
  const bytes = Uint8Array.from(out);
  if (decoder.decode(bytes) !== text) return { ok: false, reason: "roundtrip_mismatch", unencodable: [] };
  return { ok: true, bytes, roundtripVerified: true };
}

/** Strict CP932 decode (fatal on invalid bytes). Returns null if undecodable or unavailable. */
export function decodeCp932(bytes: Uint8Array): string | null {
  if (!cp932Available() || !decoder) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}
