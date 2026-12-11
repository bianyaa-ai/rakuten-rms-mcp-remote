import { describe,it,expect,vi } from 'vitest';
import { schema,xml,fields,verify,issue,CAPTION,IMAGE } from '../src/coupon-full.js';
const input={name:'【買い逃し応援！】8,000円以上300円OFF',start:'2099-12-11T20:00:00+09:00',end:'2099-12-15T23:59:59+09:00',minimum:8000,discount:300,count:200,confirmIssue:false};
const readback={...fields(input),shopId:'372464',otherConditions:{otherCondition:[{conditionTypeCode:'RS003',startValue:'8000'}]}};
describe('full coupon issue',()=>{
 it('reports the failing API operation and bounded error without retrying',async()=>{vi.stubEnv('RMS_COUPON_FULL_ISSUE_ENABLED','true');vi.stubEnv('RMS_SERVICE_SECRET','mock-secret');vi.stubEnv('RMS_LICENSE_KEY','mock-key');const mock=vi.fn().mockResolvedValue(new Response('<error>invalid request mock-secret</error>',{status:400}));try{await expect(issue({...input,confirmIssue:true},mock)).rejects.toThrow('RMS GET search HTTP 400: <error>invalid request [REDACTED]</error>');expect(mock).toHaveBeenCalledTimes(1);}finally{vi.unstubAllEnvs();}});
 it('uses the published issue request root and omits redirect URL',()=>{expect(xml(input)).toContain('<request><couponIssueRequest><coupon>');expect(xml(input)).toContain('</coupon></couponIssueRequest></request>');expect(xml(input)).not.toContain('pcRedirectUrl');});
 it('matches published serializer field order and rank condition',()=>{const body=xml(input);expect(body.indexOf('<couponImage>')).toBeLessThan(body.indexOf('<issueCount>'));expect(body).toContain('</memberAvailMaxCount><purchaseHistoryCond><type>0</type></purchaseHistoryCond><multiRankCond><rankCond>0</rankCond></multiRankCond><genderCond>NONE</genderCond><ageRangeCond><lowerBound>0</lowerBound><upperBound>0</upperBound></ageRangeCond><birthmonthCond>0</birthmonthCond><multiPrefectureCond><prefectureCond>NONE</prefectureCond></multiPrefectureCond><combineFlag>');});
 it('builds nested minimum condition',()=>{expect(xml(input)).toContain('<otherConditions><otherCondition><conditionTypeCode>RS003</conditionTypeCode><startValue>8000</startValue></otherCondition></otherConditions>');});
 it('sets standard fields',()=>{expect(fields(input)).toMatchObject({couponCaption:CAPTION,couponImage:IMAGE,combineFlag:0,displayFlag:1,itemType:4,memberAvailMaxCount:1,issueCount:200});});
 it('escapes XML',()=>{expect(xml({...input,name:'A<&'})).toContain('A&lt;&amp;');});
 it('rejects unsafe discounts',()=>{expect(schema.safeParse({...input,minimum:0}).success).toBe(false);expect(schema.safeParse({...input,discount:8000}).success).toBe(false);});
 it('rejects reversed period',()=>{expect(schema.safeParse({...input,end:input.start}).success).toBe(false);});
 it('preview never calls network',async()=>{const mock=vi.fn();expect(await issue(input,mock)).toMatchObject({preview:true,minimum:8000});expect(mock).not.toHaveBeenCalled();});
 it('checks exact readback',()=>{expect(verify(input,readback)).toEqual([]);expect(verify(input,{...readback,combineFlag:1})).toContain('combineFlag');expect(verify(input,{...readback,otherConditions:{}})).toContain('minimum');});
 it('rejects wrong amount',()=>{expect(verify(input,{...readback,otherConditions:{otherCondition:{conditionTypeCode:'RS003',startValue:'3000'}}})).toContain('minimum');});
 it('rejects wrong shop',()=>{expect(verify(input,{...readback,shopId:'123'})).toContain('shopId');});
 it('blocks live issuance by default',async()=>{vi.stubEnv('RMS_COUPON_FULL_ISSUE_ENABLED','false');const mock=vi.fn();try{await expect(issue({...input,confirmIssue:true},mock)).rejects.toThrow('disabled');expect(mock).not.toHaveBeenCalled();}finally{vi.unstubAllEnvs();}});
});
