import { describe, it, expect, vi } from 'vitest';
import { aggregateProductSales, registerProductSalesSnapshotJsonTool } from '../src/product-sales-quantity.js';

const dates = {start_date:'2026-11-21',end_date:'2026-12-21'};
const item = (manageNumber:string, units:number, priceTaxIncl:number) => ({manageNumber,units,priceTaxIncl});
const row = (orderNumber:string, items:unknown[], orderProgress=600) => ({orderNumber,orderProgress,PackageModelList:[{ItemModelList:items}]});
function fake(rows:ReturnType<typeof row>[], ids=rows.map(r=>r.orderNumber)) {
  return {
    search:vi.fn(async()=>({orderNumberList:ids})),
    get:vi.fn(async(numbers:string[])=>({OrderModelList:rows.filter(r=>numbers.includes(r.orderNumber))})),
  };
}
describe('rms_get_product_sales_snapshot_json registration',()=>{
  it('registers a bounded aggregate-only JSON tool without calling RMS',()=>{
    const registerTool=vi.fn();
    registerProductSalesSnapshotJsonTool({registerTool} as never);
    expect(registerTool).toHaveBeenCalledTimes(1);
    expect(registerTool.mock.calls[0][0]).toBe('rms_get_product_sales_snapshot_json');
    expect(registerTool.mock.calls[0][1].description).toContain('読み取り専用');
    expect(registerTool.mock.calls[0][1].description).toContain('注文番号');
    const schema=registerTool.mock.calls[0][1].inputSchema;
    expect(schema.safeParse({manage_numbers:['SKU-1','SKU-1'],start_date:'2026-12-01',end_date:'2026-12-02'}).success).toBe(false);
    expect(schema.safeParse({manage_numbers:['SKU-1'],start_date:'2026-12-01',end_date:'2026-12-02'}).success).toBe(true);
  });
});
describe('aggregateProductSales',()=>{
  it('maintains legacy single result and adds tax-inclusive amount',async()=>{
    const api=fake([row('1',[item('a',2,2180),item('b',1,300)])]);
    expect(await aggregateProductSales({...dates,manage_number:'a'},api)).toMatchObject({
      manage_number:'a',sales_quantity:2,sales_amount:4360,matched_orders:1,matched_item_lines:1,
      searched_orders:1,fetched_orders:1,complete:true,matched_order_numbers:['1'],currency:'JPY',period:dates,
    });
  });
  it('aggregates multiple products in one pass, including zero sales and repeated lines',async()=>{
    const rows=[row('1',[item('a',2,100),item('b',3,50),item('a',1,120)]),
      row('2',[item('b',1,60)]),row('3',[item('a',99,100)],800)];
    for(let i=4;i<=101;i++) rows.push(row(String(i),[item('other',1,1)]));
    const api=fake(rows);
    const result=await aggregateProductSales({...dates,manage_numbers:['a','b','zero','a']},api);
    expect(result).toMatchObject({
      searched_orders:101,fetched_orders:101,matched_orders:2,matched_item_lines:4,
      sales_quantity:7,sales_amount:530,complete:true,
      products:[
        {manage_number:'a',sales_quantity:3,sales_amount:320,matched_orders:1,matched_item_lines:2},
        {manage_number:'b',sales_quantity:4,sales_amount:210,matched_orders:2,matched_item_lines:2},
        {manage_number:'zero',sales_quantity:0,sales_amount:0,matched_orders:0,matched_item_lines:0},
      ],
    });
    expect(JSON.stringify(result)).not.toContain('matched_order_numbers');
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.get.mock.calls.map(([ids])=>ids.length)).toEqual([100,1]);
  });
  it('returns zero for no orders',async()=>{
    const api=fake([]);
    expect(await aggregateProductSales({...dates,manage_number:'a'},api)).toMatchObject({sales_quantity:0,sales_amount:0,complete:true});
    expect(api.get).not.toHaveBeenCalled();
  });
  it('deduplicates search order IDs',async()=>{
    const api=fake([row('1',[item('a',1,10)])],['1','1']);
    expect(await aggregateProductSales({...dates,manage_number:'a'},api)).toMatchObject({searched_orders:1,sales_quantity:1});
  });
  it('rejects missing order details',async()=>{
    await expect(aggregateProductSales({...dates,manage_numbers:['a']},fake([],['1']))).rejects.toThrow(/Missing/);
  });
  it('rejects duplicate returned order IDs',async()=>{
    await expect(aggregateProductSales({...dates,manage_number:'a'},fake([row('1',[]),row('1',[])]))).rejects.toThrow(/duplicate/);
  });
  it('rejects invalid amount or quantity rather than undercount',async()=>{
    for(const entry of [{manageNumber:'a',units:1},{manageNumber:'a',units:null,priceTaxIncl:10}]){
      await expect(aggregateProductSales({...dates,manage_number:'a'},fake([row('1',[entry])]))).rejects.toThrow(/invalid/);
    }
  });
  it('rejects ambiguous or absent product parameters before API calls',async()=>{
    const api=fake([]);
    for(const input of [{...dates},{...dates,manage_number:'a',manage_numbers:['b']},{...dates,manage_numbers:[]}]){
      await expect(aggregateProductSales(input,api)).rejects.toThrow();
    }
    expect(api.search).not.toHaveBeenCalled();
  });
  it('rejects an invalid calendar date',async()=>{
    const api=fake([]);
    await expect(aggregateProductSales({manage_number:'a',start_date:'2026-02-30',end_date:'2026-03-01'},api)).rejects.toThrow(/valid/);
    expect(api.search).not.toHaveBeenCalled();
  });
  it('rejects RMS search errors and missing lists',async()=>{
    for(const response of [{MessageModelList:[{messageType:'ERROR'}],orderNumberList:[]},{}]){
      const api={...fake([]), search:async()=>response};
      await expect(aggregateProductSales({...dates,manage_number:'a'},api)).rejects.toThrow();
    }
  });
});
