import { describe,it,expect } from 'vitest';
import { aggregateLines, comparePeriods, exportSalesCsv, splitPeriod, csvCell } from './sku-sales-core.js';
describe('SKU sales core',()=>{
 const a={manage_number:'p',sku_manage_number:'s',quantity:2,amount:100};
 it('counts each SKU once per order and preserves missing SKU',()=>{
  const rows=aggregateLines([[a,a,{...a,sku_manage_number:null}],[a]]);
  expect(rows).toEqual([{...a,quantity:6,amount:300,orders:2},{...a,sku_manage_number:null,orders:1}]);
 });
 it('compares union of keys with zero for absent periods',()=>{
  expect(comparePeriods([aggregateLines([[a]]),[]])[0].periods).toEqual([{quantity:2,amount:100,orders:1},{quantity:0,amount:0,orders:0}]);
 });
 it('splits inclusive dates without overlaps',()=>{
  expect(splitPeriod({start_date:'2026-12-01',end_date:'2026-12-09'})).toEqual([{start_date:'2026-12-01',end_date:'2026-12-07'},{start_date:'2026-12-08',end_date:'2026-12-09'}]);
  expect(()=>splitPeriod({start_date:'2026-02-30',end_date:'2026-03-01'})).toThrow();
 });
 it('escapes CSV and marks unresolved rows',()=>{
  expect(csvCell('=1+1')).toBe('"\'=1+1"');
  expect(csvCell('a"b')).toBe('"a""b"');
  expect(exportSalesCsv(aggregateLines([[{...a,sku_manage_number:null}]]))).toContain('"unresolved"');
 });
 it('rejects invalid quantity',()=>expect(()=>aggregateLines([[{...a,quantity:-1}]])).toThrow());
});
