import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { resetOAuthStoreForTests } from '../src/oauth.js';
import { draftChangeCsv } from '../src/rpp/csvdraft.js';
import { decodeCp932, encodeCp932 } from '../src/rpp/cp932.js';
import type { Operation } from '../src/rpp/preview.js';

// Synthetic fixtures only. No network.
const ITEM_HEAD = 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,除外登録済み商品';
const KW_HEAD = 'コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,キーワード,キーワードCPC,目安CPC';
const il = (id: string, cpc: string, flag: string) => `,${id},n-${id},1000,https://i.example/${id},${cpc},${flag}`;
const kl = (id: string, itemCpc: string, kw: string, kwCpc: string) => `,${id},n-${id},1000,https://i.example/${id},${itemCpc},${kw},${kwCpc},`;
const texts = {
  itemSettingsCsv: [ITEM_HEAD, il('a1', '22', 'No'), il('a2', '', 'No'), il('a3', '21', 'No'), il('a4', '23', 'Yes')].join('\n') + '\n',
  keywordSettingsCsv: [KW_HEAD, kl('a1', '22', 'shoes', '40'), kl('a1', '22', 'boots', ''), kl('a3', '21', 'sock', '50')].join('\n') + '\n',
  exclusionListCsv: 'コントロールカラム,商品管理番号\n,a4\n'
};
const bounds = { min: 10, max: 100 };
const run = (ops: Operation[], b: { min?: number; max?: number } | null = bounds) =>
  draftChangeCsv({ ...texts, proposedOperations: ops, cpcBounds: b ?? undefined }) as Record<string, any>;
const codes = (d: Record<string, any>) => d.reasons.map((r: any) => r.code);

const GOOD: Operation[] = [
  { op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 25 },
  { op: 'set_keyword_cpc', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40, proposedCpc: 45 },
  { op: 'add_manual_keyword', productId: 'a3', keyword: 'ランニング,シューズ "赤"', proposedCpc: 55 },
  { op: 'register_exclusion', productId: 'a2', expectedCurrentlyExcluded: false },
  { op: 'remove_exclusion', productId: 'a4', expectedCurrentlyExcluded: true }
];

describe('rpp_change_csv_draft (NON-VERIFIED candidates)', () => {
  it('generates separate labeled CSVs by operation type with exact headers and n/u/d', () => {
    const j = run(GOOD);
    expect(j).toMatchObject({
      ok: true, generated: true, failClosed: false, status: 'NON_VERIFIED_CANDIDATE',
      uploadReady: false, verifiedAgainstOfficialUploadDialog: false, uploadFile: null, mutation: false, rakutenApiCalled: false
    });
    expect(j.csv.itemCpc.csvText).toBe('コントロールカラム,商品管理番号,商品CPC\r\nu,a1,25\r\n');
    expect(j.csv.keyword.csvText).toBe(
      'コントロールカラム,商品管理番号,キーワード,キーワードCPC\r\nu,a1,shoes,45\r\nn,a3,"ランニング,シューズ ""赤""",55\r\n'
    );
    expect(j.csv.exclusion.csvText).toBe('コントロールカラム,商品管理番号\r\nn,a2\r\nd,a4\r\n');
    for (const k of ['itemCpc', 'keyword', 'exclusion']) {
      expect(j.csv[k].label).toContain('NON-VERIFIED');
      expect(j.csv[k].selfCheckParsesBack).toBe(true);
    }
    expect(j.formatBasis.sources).toEqual([
      'https://navi-manual.faq.rakuten.net/promotion/000037907',
      'https://navi-manual.faq.rakuten.net/promotion/000039061',
    ]);
    expect(j.formatBasis.caveat).toContain('未検証');
    expect(j.summary).toMatchObject({ operations: 5, included: 5, blocked: 0, unsupported: 0 });
  });

  it('CP932 bytes round-trip back to the same text', () => {
    const j = run(GOOD);
    for (const k of ['itemCpc', 'keyword', 'exclusion']) {
      const enc = j.csv[k].encoding;
      expect(enc).toMatchObject({ target: 'CP932', feasible: true, roundtripVerified: true });
      const bytes = Uint8Array.from(Buffer.from(enc.cp932Base64, 'base64'));
      expect(decodeCp932(bytes)).toBe(j.csv[k].csvText);
    }
  });

  it('omits CSVs with no rows (only the used operation types are returned)', () => {
    const j = run([{ op: 'register_exclusion', productId: 'a2', expectedCurrentlyExcluded: false }], null);
    expect(j.generated).toBe(true); // exclusion needs no CPC bounds
    expect(j.csv.itemCpc).toBeNull();
    expect(j.csv.keyword).toBeNull();
    expect(j.csv.exclusion.rowCount).toBe(1);
  });

  it('fails closed on unsupported operations, producing no CSV and listing every request', () => {
    const j = run([
      GOOD[0],
      { op: 'clear_item_cpc', productId: 'a3', expectedCurrentCpc: 21 },
      { op: 'clear_keyword_cpc', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40 },
      { op: 'remove_manual_keyword', productId: 'a3', keyword: 'sock', expectedCurrentCpc: 50 }
    ]);
    expect(j).toMatchObject({ generated: false, failClosed: true, csv: null });
    expect(j.dispositions).toHaveLength(4);
    expect(j.dispositions.map((d: any) => d.status)).toEqual(['included', 'unsupported', 'unsupported', 'unsupported']);
  });

  it('unsupported: clear/remove ops, blank current CPC, blank proposed row', () => {
    const j = run([
      { op: 'clear_item_cpc', productId: 'a1', expectedCurrentCpc: 22 },
      { op: 'remove_manual_keyword', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40 },
      { op: 'set_item_cpc', productId: 'a2', expectedCurrentCpc: null, proposedCpc: 30 },
      { op: 'set_keyword_cpc', productId: 'a1', keyword: 'boots', expectedCurrentCpc: null, proposedCpc: 30 },
      { op: 'add_manual_keyword', productId: 'a1', keyword: 'blank-row', proposedCpc: null }
    ]);
    expect(j.generated).toBe(false);
    expect(j.dispositions.map((d: any) => codes(d)[0])).toEqual([
      'UNSUPPORTED_OPERATION', 'UNSUPPORTED_OPERATION', 'BLANK_CPC_SEMANTICS_UNKNOWN', 'BLANK_CPC_SEMANTICS_UNKNOWN', 'BLANK_CPC_SEMANTICS_UNKNOWN'
    ]);
    expect(j.dispositions[0].reasons[0].message).toContain('連動');
  });

  it('requires explicit min AND max bounds for CPC changes and claims no official range', () => {
    for (const b of [null, { min: 10 }, { max: 100 }]) {
      const j = run([GOOD[0]], b);
      expect(codes(j.dispositions[0])).toEqual(['CPC_BOUNDS_REQUIRED']);
      expect(j.generated).toBe(false);
    }
    const out = run([{ op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 22, proposedCpc: 500 }]);
    expect(codes(out.dispositions[0])).toContain('CPC_OUT_OF_BOUNDS');
    expect(out.cpcBounds.note).toContain('公式の上限・下限ではない');
  });

  it('re-validates from the snapshots: stale expectation, unknown id, duplicate; no-ops are listed', () => {
    const j = run([
      { op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 99, proposedCpc: 25 },
      { op: 'set_item_cpc', productId: 'ghost', expectedCurrentCpc: 1, proposedCpc: 25 },
      { op: 'set_keyword_cpc', productId: 'a1', keyword: 'shoes', expectedCurrentCpc: 40, proposedCpc: 40 },
      { op: 'register_exclusion', productId: 'a2', expectedCurrentlyExcluded: false },
      { op: 'register_exclusion', productId: 'a2', expectedCurrentlyExcluded: false }
    ]);
    expect(j.dispositions.map((d: any) => d.status)).toEqual(['blocked', 'blocked', 'noop', 'blocked', 'blocked']);
    expect(codes(j.dispositions[0])).toContain('STALE_EXPECTED_VALUE');
    expect(codes(j.dispositions[1])).toContain('UNKNOWN_PRODUCT_ID');
    expect(codes(j.dispositions[3])).toContain('DUPLICATE_OPERATION');
    expect(j.csv).toBeNull();
  });

  it('ignores any user-supplied preview and re-runs validation', () => {
    const j = draftChangeCsv({
      ...texts,
      cpcBounds: bounds,
      proposedOperations: [{ op: 'set_item_cpc', productId: 'a1', expectedCurrentCpc: 99, proposedCpc: 25 }],
      // @ts-expect-error extra key must not be trusted
      preview: { allValid: true, draftRows: [{ rowType: 'item_settings' }] }
    }) as Record<string, any>;
    expect(j.generated).toBe(false);
  });

  it('rejects formula / control-character injection in IDs and keywords', () => {
    for (const kw of ['=HYPERLINK("x")', '+1+1', '-2', '@SUM(A1)', 'a\nb', 'a\tb', 'a\rb', 'a\u0000b']) {
      const j = run([{ op: 'add_manual_keyword', productId: 'a1', keyword: kw, proposedCpc: 30 }]);
      expect(j.generated, JSON.stringify(kw)).toBe(false);
      expect(codes(j.dispositions[0])).toContain('UNSAFE_CELL');
    }
    // safe: contains but does not start with an operator
    expect(run([{ op: 'add_manual_keyword', productId: 'a1', keyword: 'a-b=c', proposedCpc: 30 }]).generated).toBe(true);
  });

  it('blocks characters CP932 cannot represent (wave dash U+301C, emoji) and accepts Japanese text', () => {
    for (const kw of ['〜', '😀']) {
      const j = run([{ op: 'add_manual_keyword', productId: 'a1', keyword: `x${kw}`, proposedCpc: 30 }]);
      expect(j.generated).toBe(false);
      expect(codes(j.dispositions[0])).toContain('NOT_ENCODABLE_CP932');
    }
    expect(run([{ op: 'add_manual_keyword', productId: 'a1', keyword: 'ランニングシューズ～', proposedCpc: 30 }]).generated).toBe(true);
  });

  it('cp932 helpers encode, round-trip and report unencodable characters', () => {
    const e = encodeCp932('商品CPC,ｱｲｳ,①');
    expect(e.ok).toBe(true);
    if (e.ok) expect(decodeCp932(e.bytes)).toBe('商品CPC,ｱｲｳ,①');
    expect(encodeCp932('😀')).toMatchObject({ ok: false, reason: 'unencodable' });
    expect(decodeCp932(Uint8Array.from([0x81]))).toBeNull(); // truncated double-byte
  });

  it('invalid snapshots fail with ok:false and no csv', () => {
    const j = draftChangeCsv({ ...texts, itemSettingsCsv: 'a,b\n1,2\n', proposedOperations: [GOOD[0]], cpcBounds: bounds }) as Record<string, any>;
    expect(j).toMatchObject({ ok: false, generated: false, csv: null });
  });
});

// ---------------- protocol level ----------------
const KEY = 'static-key-rpp-csvdraft';
const realFetch = globalThis.fetch;
type RpcResult = { tools?: { name: string; annotations?: any; inputSchema?: any }[]; isError?: boolean; content?: { text: string }[] };
async function withServer<T>(fn: (rpc: (m: string, p?: unknown) => Promise<RpcResult>) => Promise<T>) {
  const server = buildApp().listen(0);
  const { port } = server.address() as { port: number };
  let id = 0;
  const rpc = async (method: string, params?: unknown): Promise<RpcResult> => {
    const res = await realFetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
    });
    const text = await res.text();
    const json = text.trimStart().startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
    const msg = JSON.parse(json) as { result?: RpcResult; error?: unknown };
    expect(msg.error).toBeUndefined();
    return msg.result as RpcResult;
  };
  try {
    return await fn(rpc);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

describe('rpp_change_csv_draft over MCP', () => {
  beforeEach(() => {
    resetOAuthStoreForTests();
    process.env.RMS_MCP_OAUTH_PASSCODE = 'test-pass-123';
    process.env.RMS_MCP_API_KEY = KEY;
    process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('tools/list: read-only, preview-shaped input, cpcBounds optional in schema; tools/call works with no network', async () => {
    const spy = vi.fn(async () => {
      throw new Error('network must not be used');
    });
    await withServer(async (rpc) => {
      const tools = (await rpc('tools/list')).tools!;
      const t = tools.find((x) => x.name === 'rpp_change_csv_draft')!;
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      expect(t.inputSchema.required).toEqual(expect.arrayContaining(['itemSettingsCsv', 'keywordSettingsCsv', 'exclusionListCsv', 'proposedOperations']));
      expect(t.inputSchema.required).not.toContain('cpcBounds');
      expect(t.inputSchema.properties.proposedOperations.maxItems).toBe(200);
      // the existing tools are still registered
      for (const n of ['rpp_capabilities', 'rpp_csv_analyze', 'rpp_settings_reconcile', 'rpp_change_preview']) expect(tools.map((x) => x.name)).toContain(n);

      vi.stubGlobal('fetch', spy);
      const ok = JSON.parse((await rpc('tools/call', { name: 'rpp_change_csv_draft', arguments: { ...texts, cpcBounds: bounds, proposedOperations: GOOD } })).content![0].text);
      expect(ok).toMatchObject({ ok: true, generated: true, uploadReady: false, status: 'NON_VERIFIED_CANDIDATE' });
      expect(ok.csv.exclusion.csvText).toBe('コントロールカラム,商品管理番号\r\nn,a2\r\nd,a4\r\n');
      const closed = JSON.parse((await rpc('tools/call', { name: 'rpp_change_csv_draft', arguments: { ...texts, cpcBounds: bounds, proposedOperations: [{ op: 'clear_item_cpc', productId: 'a1', expectedCurrentCpc: 22 }] } })).content![0].text);
      expect(closed).toMatchObject({ generated: false, failClosed: true, csv: null });
      const bad = await rpc('tools/call', { name: 'rpp_change_csv_draft', arguments: { ...texts, proposedOperations: [{ op: 'set_item_cpc', productId: 'a1', proposedCpc: 25 }] } });
      expect(bad.isError).toBe(true);
    });
    expect(spy).not.toHaveBeenCalled();
  });
});
