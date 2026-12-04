import * as z from 'zod/v4';
import {createApis} from 'rakuten-rms-mcp';
export const validationSchema=z.strictObject({
 scheduledAt:z.string().datetime({offset:true}),
 eventStart:z.string().datetime({offset:true}),
 eventEnd:z.string().datetime({offset:true}),
 products:z.array(z.strictObject({manageNumber:z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),variantId:z.string().min(1).max(100),price:z.number().int().positive(),url:z.string().url(),couponCode:z.string().optional()})).min(1).max(30)
});
type Input=z.infer<typeof validationSchema>;
export async function validateNewsletter(input:Input,api= createApis()){
 const t=Date.parse(input.scheduledAt), start=Date.parse(input.eventStart), end=Date.parse(input.eventEnd);
 const issues:string[]=[];
 if(!(start<=t&&t<=end))issues.push('配信日時がイベント期間外');
 const results=[];
 for(const p of input.products){
  const errors:string[]=[];
  try{
   const product=await api.item.get(p.manageNumber) as any;
   const variant=product?.variants?.[p.variantId];
   const inventory=await api.inventory.getVariant(p.manageNumber,p.variantId) as any;
   if(product?.manageNumber!==p.manageNumber||product.hideItem!==false||!variant||variant.hidden===true)errors.push('商品・SKU公開状態未確認');
   if(!variant||Number(variant.standardPrice)!==p.price)errors.push('価格不一致');
   if(!Number.isFinite(inventory?.quantity)||inventory.quantity<=0)errors.push('在庫なしまたは未取得');
   if(product?.purchasablePeriod&&!(Date.parse(product.purchasablePeriod.start)<=t&&t<=Date.parse(product.purchasablePeriod.end)))errors.push('販売期間外');
   const u=new URL(p.url);
   if(u.origin!=='https://item.rakuten.co.jp'||u.pathname.replace(/\/$/,'')!=='/iwiss/'+p.manageNumber||u.username||u.password)errors.push('商品URL不一致');
   if(p.couponCode){
    const c=await api.coupon.get(p.couponCode);
    if(c.couponCode!==p.couponCode||c.shopId!=='372464'||!(Date.parse(c.couponStartDate)<=t&&t<=Date.parse(c.couponEndDate)))errors.push('クーポン期限・店舗不一致');
    if(c.itemType==='3'){
     const rows=JSON.parse(c.items??'{}').item;
     if(!Array.isArray(rows)||!rows.some((i:any)=>i.itemUrl===p.manageNumber))errors.push('クーポン対象外');
    }else if(c.itemType!=='4')errors.push('対象条件未確認');
    // Coupon status, remaining quota and actual eligibility require separate verification.
    errors.push('クーポン利用条件・残枚数の最終確認が必要');
   }
  }catch{errors.push('RMSデータ取得・解析失敗');}
  results.push({manageNumber:p.manageNumber,variantId:p.variantId,errors});
 }
 return {dataChecksPassed:issues.length===0&&results.every(r=>r.errors.length===0),issues,results,observedAt:new Date().toISOString(),readyToSend:false,remaining:['リンク到達確認','画像内文字','PC・スマートフォン表示','重複・配信実績確認']};
}
