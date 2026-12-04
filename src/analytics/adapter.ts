// Read-only transport injected from pinned RMS client.
export type ReadClient = { post<T=unknown>(path:string,options:{body:unknown}):Promise<T>; get<T=unknown>(path:string,options:{query:Record<string,string|number>}):Promise<T> };
type Obj=Record<string,unknown>;
export const active=[100,200,300,400,500,600,700] as const;
export const obj=(x:unknown):Obj=>{if(!x||typeof x!=='object'||Array.isArray(x))throw Error('INVALID_OBJECT');return x as Obj};
export const arr=(x:unknown):unknown[]=>{if(!Array.isArray(x))throw Error('MISSING_ARRAY');return x};
export const str=(x:unknown):string=>{if(typeof x!=='string'||!x.trim())throw Error('INVALID_STRING');return x};
export const int=(x:unknown):number=>{if(typeof x==='string'&&/^\d+$/.test(x))x=Number(x);if(typeof x!=='number'||!Number.isSafeInteger(x)||x<0)throw Error('INVALID_INTEGER');return x};
export const key=(...x:string[])=>JSON.stringify(x);
export const day=(x:string):string=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(x)||new Date(x+'T00:00:00Z').toISOString().slice(0,10)!==x)throw Error('INVALID_DATE');return x};
export const shift=(d:string,n:number)=>new Date(Date.parse(day(d)+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export const today=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);
export type SkuSale={manage:string;variant:string;qty:number;gross:number};
export type CouponSale={code:string;orders:number;amount:number};
export type DaySales={day:string;orders:number;total:number;shopCoupon:number;couponComplete:boolean;coupons:CouponSale[];skus:SkuSale[];searched:number;excluded:number;sourceAt:string};
export type Snapshot={manage:string;variant:string;stock:number;price:number;name:string;hidden:boolean|null};
export type SnapshotBatch={day:string;sourceAt:string;rows:Snapshot[]};
async function search(c:ReadClient,d:string,activeOnly:boolean){let ids=new Set<string>(), pages:number|undefined, count:number|undefined;for(let page=1;page<=100;page++){
 const res=obj(await c.post('/es/2.0/order/searchOrder/',{body:{dateType:1,startDatetime:d+'T00:00:00+0900',endDatetime:d+'T23:59:59+0900',orderProgressList:activeOnly?[...active]:[...active,800,900],PaginationRequestModel:{requestRecordsAmount:1000,requestPage:page}}}));
 const p=obj(res.PaginationResponseModel), n=int(p.totalPages), batch=arr(res.orderNumberList).map(str);if(pages!==undefined&&pages!==n)throw Error('PAGINATION_CHANGED');pages=n;if(n>100||page>Math.max(1,n))throw Error('PAGE_LIMIT');
 const t=int(p.totalRecordsAmount);if(count!==undefined&&count!==t)throw Error('PAGINATION_CHANGED');count=t;if(n!==Math.ceil(t/1000)&&!(t===0&&n===1))throw Error('PAGE_COUNT_MISMATCH');if(batch.length!==Math.min(1000,Math.max(0,t-(page-1)*1000)))throw Error('PAGE_SIZE_MISMATCH');
 for(const id of batch){if(ids.has(id))throw Error('DUPLICATE_SEARCH_ID');ids.add(id)}
 if(page>=n){if(count!==undefined&&ids.size!==count)throw Error('SEARCH_COUNT_MISMATCH');return ids;}if(!batch.length)throw Error('EMPTY_INTERMEDIATE_PAGE');
 }throw Error('PAGE_LIMIT')}
function deleted(x:unknown){if(x===undefined||x===null||x===0||x===false||x==='0')return false;if(x===1||x===true||x==='1')return true;throw Error('UNKNOWN_DELETE_FLAG')}
function jstDate(x:unknown){const t=str(x);if(!/(?:Z|[+-]\d{2}:?\d{2})$/.test(t))throw Error('DATE_ZONE_MISSING');const ms=Date.parse(t);if(!Number.isFinite(ms))throw Error('INVALID_ORDER_DATE');return new Date(ms+9*3600000).toISOString().slice(0,10)}
export type CouponMapper=(order:Obj)=>Array<{id:string;code:string;amount:number}>;
// Verified against RMS getOrder v7: capital 1=shop, 3=service.
export const mapRmsShopCoupons:CouponMapper=(order)=>{
 const raw=order.CouponModelList;
 const rows=raw==null?[]:arr(raw);
 let shop=0,other=0;
 const result:Array<{id:string;code:string;amount:number}>=[];
 const seen=new Set<string>();
 for(const entry of rows){const c=obj(entry),capital=int(c.couponCapitalCode),code=str(c.couponCode),amount=int(c.couponTotalPrice);
 const id=key(code,String(int(c.itemDetailId)));
 if(seen.has(id))throw Error('AMBIGUOUS_COUPON');seen.add(id);
 if(capital===1){shop=int(shop+amount);result.push({id,code,amount});}
 else if(capital===3)other=int(other+amount);
 else throw Error('UNKNOWN_COUPON_CAPITAL');
 }
 if(shop!==int(order.couponShopPrice)||other!==int(order.couponOtherPrice)||int(shop+other)!==int(order.couponAllTotalPrice))throw Error('COUPON_MISMATCH');
 return result;
};
export async function collectDay(c:ReadClient,d:string,mapCoupon?:CouponMapper):Promise<DaySales>{day(d);if(d>=today())throw Error('DAY_NOT_CLOSED');const ids=await search(c,d,false);const expectedActive=await search(c,d,true);const found=new Map<string,Obj>();
 for(const batch of chunks([...ids],100)){const r=obj(await c.post('/es/2.0/order/getOrder/',{body:{orderNumberList:batch,version:'7'}}));for(const raw of arr(r.OrderModelList)){const o=obj(raw),id=str(o.orderNumber);if(!batch.includes(id))throw Error('UNEXPECTED_ORDER');if(found.has(id)&&JSON.stringify(found.get(id))!==JSON.stringify(o))throw Error('CONFLICTING_ORDER');found.set(id,o)}}
 if(found.size!==ids.size)throw Error('MISSING_ORDER');let orders=0,total=0,shopCoupon=0,excluded=0,couponComplete=true;const skus=new Map<string,SkuSale>(), coupons=new Map<string,CouponSale>();const actualActive=new Set<string>();
 for(const [id,o] of found){if(jstDate(o.orderDatetime)!==d)throw Error('WRONG_ORDER_DAY');const status=int(o.orderProgress);if(status===800||status===900){excluded++;continue}if(!active.includes(status as typeof active[number]))throw Error('UNKNOWN_ORDER_STATUS');actualActive.add(id);orders++;total=int(total+int(o.totalPrice));const cp=int(o.couponShopPrice);shopCoupon=int(shopCoupon+cp);const lines=new Map<string,SkuSale>();
 for(const raw of arr(o.PackageModelList)){const p=obj(raw);if(deleted(p.packageDeleteFlag))continue;for(const rawLine of arr(p.ItemModelList)){const l=obj(rawLine);if(deleted(l.deleteItemFlag))continue;const variants=arr(l.SkuModelList);if(variants.length!==1)throw Error('UNRESOLVED_SKU');const lineId=String(int(l.itemDetailId));const qty=int(l.units);if(qty===0)throw Error('ZERO_QUANTITY');const row={manage:str(l.manageNumber),variant:str(obj(variants[0]).variantId),qty,gross:int(qty*int(l.priceTaxIncl))};if(lines.has(lineId)&&JSON.stringify(lines.get(lineId))!==JSON.stringify(row))throw Error('CONFLICTING_LINE');lines.set(lineId,row)}}
 if(!lines.size)throw Error('NO_ACTIVE_LINES');
 for(const row of lines.values()){const k=key(row.manage,row.variant),a=skus.get(k)??{...row,qty:0,gross:0};a.qty=int(a.qty+row.qty);a.gross=int(a.gross+row.gross);skus.set(k,a)}
 if(cp&&!mapCoupon){couponComplete=false;continue}if(mapCoupon){let sum=0;const used=new Set<string>(),codes=new Set<string>();for(const line of mapCoupon(o)){if(used.has(str(line.id)))throw Error('AMBIGUOUS_COUPON');used.add(line.id);const code=str(line.code),amount=int(line.amount),a=coupons.get(code)??{code,amount:0,orders:0};a.amount=int(a.amount+amount);if(!codes.has(code)){a.orders++;codes.add(code)}coupons.set(code,a);sum=int(sum+amount)}if(sum!==cp)throw Error('COUPON_MISMATCH')}
 }
 if(actualActive.size!==expectedActive.size||[...actualActive].some(x=>!expectedActive.has(x)))throw Error('ACTIVE_STATUS_MISMATCH');
 for(const [old,mode] of [[ids,false],[expectedActive,true]] as const){const again=await search(c,d,mode);if(again.size!==old.size||[...again].some(x=>!old.has(x)))throw Error('SEARCH_CHANGED')}
 return {day:d,orders,total,shopCoupon,couponComplete,coupons:couponComplete?[...coupons.values()]:[],skus:[...skus.values()],searched:ids.size,excluded,sourceAt:new Date().toISOString()};}
export function* chunks<T>(a:T[],size:number){for(let i=0;i<a.length;i+=size)yield a.slice(i,i+size)}
export async function collectSnapshot(c:ReadClient, pause=()=>new Promise<void>(r=>setTimeout(r,1000))):Promise<SnapshotBatch>{const d=today(),products=new Set<string>(),map=new Map<string,Omit<Snapshot,'stock'>>();let total:number|undefined;
 for(let offset=0;offset<100000;offset+=10){const r=obj(await c.get('/es/2.0/items/search',{query:{searchType:1,offset}}));const n=int(r.numFound);if(total!==undefined&&total!==n)throw Error('CATALOG_CHANGED');total=n;const items=arr(r.results);for(const raw of items){const it=obj(obj(raw).item),manage=str(it.manageNumber);if(products.has(manage))throw Error('DUPLICATE_PRODUCT');products.add(manage);const vs=obj(it.variants);if(!Object.keys(vs).length)throw Error('NO_VARIANTS');for(const [variant,rawV] of Object.entries(vs)){const v=obj(rawV);map.set(key(manage,variant),{manage,variant,price:int(v.standardPrice),name:str(it.title),hidden:typeof it.hideItem==='boolean'?it.hideItem:null})}}if(products.size===total)break;if(products.size>total||!items.length||items.length!==10)throw Error('CATALOG_INCOMPLETE');await pause();}
 if(total===undefined||products.size!==total)throw Error('CATALOG_LIMIT');const stock=new Map<string,number>();for(const batch of chunks([...map.values()],100)){const request=batch.map(v=>({manageNumber:v.manage,variantId:v.variant}));const expected=new Set(request.map(v=>key(v.manageNumber,v.variantId)));const r=obj(await c.post('/es/2.1/inventories/bulk-get',{body:{inventories:request}}));for(const raw of arr(r.inventories)){const v=obj(raw),k=key(str(v.manageNumber),str(v.variantId)),q=int(v.quantity);if(!expected.has(k)||stock.has(k))throw Error('INVENTORY_DUPLICATE_OR_EXTRA');stock.set(k,q)}await pause();}
 if(stock.size!==map.size)throw Error('INVENTORY_INCOMPLETE');if(today()!==d)throw Error('SNAPSHOT_DAY_CHANGED');return {day:d,sourceAt:new Date().toISOString(),rows:[...map.entries()].map(([k,v])=>({...v,stock:stock.get(k)!}))};}
