import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

const id = z.string().min(1).max(32).regex(/^[a-zA-Z0-9_-]+$/);
const image = z.object({type:z.literal('CABINET'),location:z.string().max(255).regex(/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:jpe?g|png|gif)$/i),alt:z.string().max(255).optional()}).strict();
const html = z.string().refine(v=>Buffer.byteLength(v,'utf8')<=10240,'HTML exceeds 10240 UTF-8 bytes');
const attribute = z.object({name:z.string().min(1).max(100),values:z.array(z.string().min(1).max(100)).min(1),unit:z.string().optional()}).strict();
const variant = z.object({
  standardPrice:z.string().regex(/^[1-9][0-9]*$/),
  articleNumber:z.union([z.object({value:z.string().regex(/^\d{8,14}$/)}).strict(),z.object({exemptionReason:z.number().int().min(1).max(5)}).strict()]),
  attributes:z.array(attribute).min(2).refine(a=>['ブランド名','メーカー型番'].every(n=>a.some(x=>x.name===n)),'Mandatory attributes missing'),
  specs:z.array(z.object({label:z.string().min(1).max(40),value:z.string().min(1).max(140)}).strict()).max(5).optional(),
  shipping:z.object({shippingMethodGroup:z.string().min(1),postageIncluded:z.boolean(),singleItemShipping:z.number().int(),okihaiSetting:z.boolean()}).strict(),
  normalDeliveryDateId:z.number().int().positive(),
  restockOnCancel:z.boolean(),backOrderFlag:z.boolean(),hidden:z.boolean().optional()
}).strict();
export const createProductSchema=z.object({
  manageNumber:id, itemNumber:z.string().min(1).max(32),itemType:z.literal('NORMAL'),
  title:z.string().min(1).max(127),tagline:z.string().max(87).optional(),
  genreId:z.string().regex(/^\d+$/),
  hideItem:z.boolean(),unlimitedInventoryFlag:z.literal(false),
  images:z.array(image).min(1).max(20).refine(a=>new Set(a.map(x=>x.location)).size===a.length,'Duplicate images'),
  whiteBgImage:image.optional(),
  productDescription:z.object({pc:html,sp:html}).strict(),salesDescription:html.optional(),
  payment:z.object({taxIncluded:z.boolean(),taxRate:z.enum(['0.1','0.08','0']),cashOnDeliveryFeeIncluded:z.boolean()}).strict(),
  features:z.object({inventoryDisplay:z.enum(['HIDDEN_STOCK','DISPLAY_STOCK'])}).strict(),
  variants:z.record(id,variant).refine(v=>Object.keys(v).length===1,'One SKU only'),
  confirmCreate:z.literal(true),confirmPublic:z.boolean().default(false)
}).strict().refine(v=>v.hideItem||v.confirmPublic,'Explicit public approval required');

type Input=z.infer<typeof createProductSchema>;
const pending=new Set<string>();
const base='https://api.rms.rakuten.co.jp/es/2.0/items/manage-numbers/';
function headers():Record<string,string>{
  const s=process.env.RMS_SERVICE_SECRET?.trim(),k=process.env.RMS_LICENSE_KEY?.trim();
  if(!s||!k)throw new Error('RMS credentials missing');
  return {Authorization:'ESA '+Buffer.from(s+':'+k).toString('base64'),Accept:'application/json','Content-Type':'application/json; charset=UTF-8'};
}
export async function createProduct(raw:Input,request:typeof fetch=fetch){
  const input=createProductSchema.parse(raw);
  const {manageNumber,confirmCreate,confirmPublic,...payload}=input;
  const url=base+encodeURIComponent(manageNumber);
  if(pending.has(manageNumber))throw new Error('Creation in progress');
  pending.add(manageNumber);
  try{
    const h=headers();
    const get=()=>request(url,{method:'GET',headers:h,redirect:'error',signal:AbortSignal.timeout(15000)});
    const existing=await get();
    if(existing.status!==404)throw new Error(existing.ok?'Existing product: no overwrite':'Duplicate check failed: HTTP '+existing.status);
    const missing=await existing.json();
    if(!Array.isArray(missing.errors)||!missing.errors.some((e:{code?:string})=>e.code==='GE0014'))throw new Error('Unverified not-found response');
    let result:Response;
    try{result=await request(url,{method:'PUT',headers:h,body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(30000)});}
    catch{throw new Error('Write outcome unknown. Read RMS before retrying. No automatic retry.');}
    if(!result.ok)throw new Error('RMS PUT HTTP '+result.status+': '+(await result.text()).slice(0,8000)+'; read RMS before any retry');
    const verified=await get();
    if(!verified.ok)throw new Error('PUT accepted; readback failed. Do not recreate.');
    const data=await verified.json();
    return {created:true,manageNumber,verified:data.manageNumber===manageNumber&&data.hideItem===payload.hideItem&&data.title===payload.title,readback:data};
  }finally{pending.delete(manageNumber);}
}
export function registerProductTools(server:McpServer):void{
  server.registerTool('rms_create_product_full',{
    description:'新規単一SKU商品を登録。必須属性・JAN免除・画像・HTML・送料・納期・公開設定を指定。既存商品上書き禁止。公開には明示承認必須。在庫数量は別ツールで設定。',
    inputSchema:createProductSchema,
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}
  },async input=>{
    try{return {content:[{type:'text' as const,text:JSON.stringify(await createProduct(input))}]};}
    catch(e){return {isError:true,content:[{type:'text' as const,text:e instanceof Error?e.message:String(e)}]};}
  });
}
