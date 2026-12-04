import {describe,it,expect,vi} from 'vitest';
import {validateNewsletter,validationSchema} from '../src/rmail/validate.js';
import type {createApis} from 'rakuten-rms-mcp';
const input={scheduledAt:'2026-12-06T12:00:00+09:00',eventStart:'2026-12-03T20:00:00+09:00',eventEnd:'2026-12-11T01:59:59+09:00',products:[{manageNumber:'bs-mk-4',variantId:'bs-mk-4',price:7180,url:'https://item.rakuten.co.jp/iwiss/bs-mk-4/'}]};
function api(price=7180,quantity=12){
 return {item:{get:vi.fn(async()=>({manageNumber:'bs-mk-4',hideItem:false,variants:{'bs-mk-4':{standardPrice:String(price)}}}))},inventory:{getVariant:vi.fn(async()=>({quantity}))},coupon:{get:vi.fn(async()=>({couponCode:'ABC',shopId:'372464',couponStartDate:input.eventStart,couponEndDate:input.eventEnd,itemType:'3',items:'{"item":[]}'}))}} as unknown as ReturnType<typeof createApis>;
}
describe('newsletter validation',()=>{
 it('checks price and stock but never claims send readiness',async()=>expect(await validateNewsletter(input,api())).toMatchObject({dataChecksPassed:true,readyToSend:false}));
 it('rejects wrong price, zero stock and external product URL',async()=>{
 const r=await validateNewsletter({...input,products:[{...input.products[0],url:'https://example.com/'}]},api(1,0));
 expect(r.dataChecksPassed).toBe(false);expect(r.results[0].errors).toHaveLength(3);
 });
 it('rejects out-of-window date',async()=>expect(await validateNewsletter({...input,scheduledAt:'2026-12-12T12:00:00+09:00'},api())).toMatchObject({dataChecksPassed:false}));
 it('rejects coupon not targeting product',async()=>{
 const r=await validateNewsletter({...input,products:[{...input.products[0],couponCode:'ABC'}]},api());expect(r.results[0].errors).toContain('クーポン対象外');
 });
 it('requires timezone',()=>expect(validationSchema.safeParse({...input,scheduledAt:'2026-12-06T12:00:00'}).success).toBe(false));
});
