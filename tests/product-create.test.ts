import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProduct, createProductSchema } from '../src/product-create.js';

const input = () => ({
  manageNumber:'test-item', itemNumber:'TEST', itemType:'NORMAL' as const,
  title:'Test',genreId:'401778',hideItem:true,unlimitedInventoryFlag:false as const,
  images:[{type:'CABINET' as const,location:'/iws/mcp/test.jpg'}],
  productDescription:{pc:'test',sp:'test'},
  payment:{taxIncluded:true,taxRate:'0.1' as const,cashOnDeliveryFeeIncluded:false},
  features:{inventoryDisplay:'HIDDEN_STOCK' as const},
  variants:{test:{standardPrice:'2830',articleNumber:{exemptionReason:3},attributes:[{name:'ブランド名',values:['test']},{name:'メーカー型番',values:['TEST']}],shipping:{shippingMethodGroup:'1',postageIncluded:true,singleItemShipping:0,okihaiSetting:true},normalDeliveryDateId:2,restockOnCancel:false,backOrderFlag:false}},
  confirmCreate:true as const,confirmPublic:false
});
const missing=()=>new Response(JSON.stringify({errors:[{code:'GE0014'}]}),{status:404});
describe('guarded product creation',()=>{
 beforeEach(()=>{vi.stubEnv('RMS_SERVICE_SECRET','test');vi.stubEnv('RMS_LICENSE_KEY','test');});
 afterEach(()=>vi.unstubAllEnvs());
 it('rejects public without approval',()=>expect(createProductSchema.safeParse({...input(),hideItem:false}).success).toBe(false));
 it('rejects missing attributes',()=>{const i=input();i.variants.test.attributes=[];expect(createProductSchema.safeParse(i).success).toBe(false);});
 it('rejects duplicate image paths',()=>{const i=input();i.images.push(i.images[0]);expect(createProductSchema.safeParse(i).success).toBe(false);});
 it('rejects overlong HTML',()=>expect(createProductSchema.safeParse({...input(),productDescription:{pc:'あ'.repeat(4000),sp:''}}).success).toBe(false));
 it('never overwrites an existing product',async()=>{const f=vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));await expect(createProduct(input(),f)).rejects.toThrow('no overwrite');expect(f).toHaveBeenCalledTimes(1);});
 it('fails closed when lookup fails',async()=>{const f=vi.fn<typeof fetch>().mockResolvedValue(new Response('{}',{status:503}));await expect(createProduct(input(),f)).rejects.toThrow('Duplicate check failed');expect(f).toHaveBeenCalledTimes(1);});
 it('does not retry ambiguous writes',async()=>{const f=vi.fn<typeof fetch>().mockResolvedValueOnce(missing()).mockRejectedValueOnce(new Error('timeout'));await expect(createProduct(input(),f)).rejects.toThrow('outcome unknown');expect(f).toHaveBeenCalledTimes(2);});
 it('writes once and reads back',async()=>{const f=vi.fn<typeof fetch>().mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response(null,{status:204})).mockResolvedValueOnce(new Response(JSON.stringify({manageNumber:'test-item',title:'Test',hideItem:true})));const result=await createProduct(input(),f);expect(result.verified).toBe(true);expect(f).toHaveBeenCalledTimes(3);const args=f.mock.calls[1][1]!;expect(args.method).toBe('PUT');const body=JSON.parse(String(args.body));expect(body.variants.test.articleNumber.exemptionReason).toBe(3);expect(body.confirmCreate).toBeUndefined();});
});
