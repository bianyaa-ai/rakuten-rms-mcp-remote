import { describe,it,expect } from 'vitest';
import { itemCouponSchema,previewItemCoupon,compareItemCoupon,ITEM_CAPTION,previewStockFiltered } from '../src/coupon-item.js';
const input={name:'【買い逃し応援！】対象ギア10％OFF',start:'2026-12-11T20:00:00+09:00',end:'2026-12-15T23:59:59+09:00',percent:10,count:500,manageNumbers:['bs-mt-2','bs-mt-2','bs-solo-a4','bs-p21'],excludeManageNumbers:['bs-p21']};
const p=previewItemCoupon(input);
const readback={...p.fields,shopId:'372464',items:JSON.stringify({item:p.manageNumbers.map(itemUrl=>({itemUrl}))})};
describe('item coupon',()=>{
 it('deduplicates and excludes explicitly',()=>{expect(p.manageNumbers).toEqual(['bs-mt-2','bs-solo-a4']);expect(p.duplicateCount).toBe(1);expect(p.excludedCount).toBe(1);});
 it('uses item percentage conditions and standard settings',()=>{expect(p.fields).toMatchObject({itemType:3,discountType:2,discountFactor:10,combineFlag:0,memberAvailMaxCount:1,couponCaption:ITEM_CAPTION});expect(p.xml).toContain('<items><item><itemUrl>bs-mt-2</itemUrl></item>');expect(p.xml).not.toContain('bs-p21');expect(p.liveIssueSupported).toBe(false);});
 it('rejects empty final list',()=>{expect(()=>previewItemCoupon({...input,excludeManageNumbers:input.manageNumbers})).toThrow('No target items');});
 it('rejects invalid identifiers',()=>{expect(itemCouponSchema.safeParse({...input,manageNumbers:['<bad>']}).success).toBe(false);});
 it('rejects more than 3000 input items',()=>{expect(itemCouponSchema.safeParse({...input,manageNumbers:Array.from({length:3001},(_,i)=>'id-'+i)}).success).toBe(false);});
 it('handles 1066 distinct identifiers',()=>{expect(previewItemCoupon({...input,manageNumbers:Array.from({length:1066},(_,i)=>'id-'+i),excludeManageNumbers:[]}).targetCount).toBe(1066);});
 it('validates dates and percentage',()=>{expect(itemCouponSchema.safeParse({...input,percent:100}).success).toBe(false);expect(itemCouponSchema.safeParse({...input,end:input.start}).success).toBe(false);});
 it('verifies full scope',()=>{expect(compareItemCoupon(input,readback).verified).toBe(true);});
 it('rejects missing and unexpected items',()=>{const r=compareItemCoupon(input,{...readback,items:{item:[{itemUrl:'bs-mt-2'},{itemUrl:'wrong'}]}});expect(r.verified).toBe(false);expect(r.missing).toEqual(['bs-solo-a4']);expect(r.unexpected).toEqual(['wrong']);});
 it('rejects duplicate readback and wrong shop',()=>{const r=compareItemCoupon(input,{...readback,shopId:'other',items:{item:[{itemUrl:'bs-mt-2'},{itemUrl:'bs-mt-2'}]}});expect(r.mismatch).toContain('duplicate items');expect(r.mismatch).toContain('shopId');});
 it('rejects all-products and stacking mismatch',()=>{expect(compareItemCoupon(input,{...readback,itemType:4,combineFlag:1}).mismatch).toEqual(expect.arrayContaining(['itemType','combineFlag']));});
 it('produces deterministic payload hash',()=>{expect(previewItemCoupon({...input,manageNumbers:[...input.manageNumbers].reverse()}).sha256).toBe(p.sha256);});
});

describe('stock evidence filtering',()=>{
 const evidence=[{manageNumber:'bs-mt-2',variantList:['a','b'],inventories:[{variantId:'a',quantity:0},{variantId:'b',quantity:7}]},{manageNumber:'bs-solo-a4',variantList:['c'],inventories:[{variantId:'c',quantity:0}]}];
 it('retains positive SKU and removes all-zero product',()=>{const r=previewStockFiltered(input,evidence);expect(r.eligible).toEqual(['bs-mt-2']);expect(r.outOfStock).toEqual(['bs-solo-a4']);expect(r.complete).toBe(true);});
 it('does not treat missing SKU as zero',()=>{const r=previewStockFiltered(input,[{...evidence[0]!,inventories:[{variantId:'a',quantity:0}]}]);expect(r.unknown).toEqual(['bs-mt-2','bs-solo-a4']);expect(r.preview).toBeNull();});
 it('rejects repeated evidence',()=>{expect(previewStockFiltered(input,[...evidence,evidence[0]!]).unknown).toContain('bs-mt-2');});
 it('rejects duplicate SKU data',()=>{expect(previewStockFiltered(input,[{...evidence[0]!,inventories:[{variantId:'a',quantity:1},{variantId:'a',quantity:2}]}]).unknown).toContain('bs-mt-2');});
 it('rejects unexpected SKU data',()=>{expect(previewStockFiltered(input,[{...evidence[0]!,inventories:[{variantId:'a',quantity:1},{variantId:'wrong',quantity:2}]}]).unknown).toContain('bs-mt-2');});
});
