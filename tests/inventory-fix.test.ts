import { describe, it, expect, vi } from 'vitest';
import { createInventoryApis, resolveInventory, registerInventoryJsonTool } from '../src/inventory-fix.js';
const product = (manageNumber: string, ids: string[]) => ({manageNumber, variants:Object.fromEntries(ids.map(k=>[k,{}]))});
const mock = (products: unknown[], quantities: Record<string, number>, fail=false) => ({
 bulkGetProducts: vi.fn(async()=>({results:products})),
 getProduct: vi.fn(async(_mn: string): Promise<unknown> => {throw new Error('unexpected fallback')}),
 bulkGetInventory: vi.fn(async(pairs: Array<{manageNumber:string;variantId:string}>)=>{
   if(fail) throw new Error('503 upstream');
   return {inventories:pairs.map(p=>({ ...p,quantity:quantities[p.manageNumber+'/'+p.variantId] }))};
 })
});
describe('rms_get_inventory_snapshot_json registration',()=>{
 it('registers a bounded read-only JSON tool without invoking RMS',()=>{
  const registerTool=vi.fn();
  registerInventoryJsonTool({registerTool} as never);
  expect(registerTool).toHaveBeenCalledTimes(1);
  expect(registerTool.mock.calls[0][0]).toBe('rms_get_inventory_snapshot_json');
  expect(registerTool.mock.calls[0][1].description).toContain('読み取り専用');
  expect(registerTool.mock.calls[0][1].description).toContain('complete=false');
  const schema=registerTool.mock.calls[0][1].inputSchema;
  expect(schema.safeParse({item_urls:['SKU-1']}).success).toBe(true);
  expect(schema.safeParse({item_urls:['SKU-1','SKU-1']}).success).toBe(false);
  expect(schema.safeParse({item_urls:[]}).success).toBe(false);
  expect(schema.safeParse({item_urls:Array.from({length:101},(_,i)=>'SKU-'+i)}).success).toBe(false);
 });
});
describe('rms_get_inventory fix',()=>{
 it('reads authoritative variants, not unrelated SKU from search',async()=>{
  const api=mock([product('bs-h-1313',['h-1313'])],{'bs-h-1313/h-1313':29});
  const result=await resolveInventory(['bs-h-1313'],api);
  expect(result.rows).toMatchObject([{variantId:'h-1313',quantity:29,status:'IN_STOCK'}]);
  expect(api.bulkGetInventory).toHaveBeenCalledTimes(1);
  expect(api.getProduct).not.toHaveBeenCalled();
 });
 it('supports multiple SKUs with one bulk inventory call',async()=>{
  const api=mock([product('bs-bkz18-c',['z18','bkz18'])],{'bs-bkz18-c/z18':9,'bs-bkz18-c/bkz18':21});
  const result=await resolveInventory(['bs-bkz18-c'],api);
  expect(result.rows.map(r=>r.quantity)).toEqual([9,21]);
  expect(api.bulkGetInventory).toHaveBeenCalledTimes(1);
 });
 it('distinguishes zero inventory from missing or failed inventory',async()=>{
  const api=mock([product('out',['zero'])],{'out/zero':0});
  expect((await resolveInventory(['out'],api)).rows[0]).toMatchObject({quantity:0,status:'OUT_OF_STOCK'});
  const failed=mock([product('out',['zero'])],{},true);
  const result=await resolveInventory(['out'],failed);
  expect(result.rows[0]).toMatchObject({quantity:null,status:'ERROR'});
  expect(failed.bulkGetInventory).toHaveBeenCalledTimes(1);
 });
 it('never uses partial or unrelated returned product',async()=>{
  const api=mock([product('unrelated',['wrong'])],{});
  api.getProduct=vi.fn(async()=>product('missing',['valid']));
  const result=await resolveInventory(['missing'],api);
  expect(result.rows[0].variantId).toBe('valid');
  expect(api.bulkGetInventory).toHaveBeenCalledTimes(1);
 });
 it('reports missing SKU as unknown rather than zero',async()=>{
  const api=mock([product('empty',[])],{});
  const result=await resolveInventory(['empty'],api);
  expect(result.rows[0].status).toBe('ERROR');
  expect(api.bulkGetInventory).not.toHaveBeenCalled();
 });

  it.each([401,403,429])('stops after product bulk HTTP %s without fallback or inventory calls',async(status)=>{
    const api=mock([], {});
    api.bulkGetProducts=vi.fn(async()=>{throw new Error('RMS API failed ('+status+')');});
    const result=await resolveInventory(['a','b'],api);
    expect(api.bulkGetProducts).toHaveBeenCalledTimes(1);
    expect(api.getProduct).not.toHaveBeenCalled();
    expect(api.bulkGetInventory).not.toHaveBeenCalled();
    expect(result.rows).toHaveLength(2);
    expect(result.rows.every(r=>r.status==='ERROR' && r.quantity===null)).toBe(true);
  });
  it('stops all calls after an exact fallback fails',async()=>{
    const api=mock([product('present',['x'])], {});
    api.getProduct=vi.fn(async()=>{throw new Error('429');});
    const result=await resolveInventory(['present','missing','another'],api);
    expect(api.getProduct).toHaveBeenCalledTimes(1);
    expect(api.bulkGetInventory).not.toHaveBeenCalled();
    expect(result.rows.every(r=>r.status==='ERROR' && r.quantity===null)).toBe(true);
  });
  it('does not send further inventory chunks when the first one fails',async()=>{
    const api=mock([product('multi',Array.from({length:101},(_,i)=>'v'+i))],{},true);
    const result=await resolveInventory(['multi'],api);
    expect(api.bulkGetInventory).toHaveBeenCalledTimes(1);
    expect(result.rows).toHaveLength(101);
    expect(result.rows.every(r=>r.status==='ERROR' && r.quantity===null)).toBe(true);
  });
  it.each([401,403,429])('dedicated client sends HTTP %s only once',async(status)=>{
    vi.stubEnv('RMS_SERVICE_SECRET','test-secret');
    vi.stubEnv('RMS_LICENSE_KEY','test-key');
    const fetchMock=vi.fn(async()=>new Response('{}',{status}));
    vi.stubGlobal('fetch',fetchMock);
    try {
      const {client}=createInventoryApis();
      await expect(client.post('/es/2.0/items/bulk-get',{body:{}})).rejects.toThrow(String(status));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
