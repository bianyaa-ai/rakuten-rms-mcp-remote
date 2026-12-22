import { describe, it, expect, vi } from 'vitest';
import { resolveInventory } from '../src/inventory-fix.js';
const product = (manageNumber: string, ids: string[]) => ({manageNumber, variants:Object.fromEntries(ids.map(k=>[k,{}]))});
const mock = (products: unknown[], quantities: Record<string, number>, fail=false) => ({
 bulkGetProducts: vi.fn(async()=>({results:products})),
 getProduct: vi.fn(async(_mn: string): Promise<unknown> => {throw new Error('unexpected fallback')}),
 bulkGetInventory: vi.fn(async(pairs: Array<{manageNumber:string;variantId:string}>)=>{
   if(fail) throw new Error('503 upstream');
   return {inventories:pairs.map(p=>({ ...p,quantity:quantities[p.manageNumber+'/'+p.variantId] }))};
 })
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
});
