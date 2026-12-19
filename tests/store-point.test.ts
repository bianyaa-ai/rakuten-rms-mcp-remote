import {describe,it,expect} from 'vitest';
import {validatePlan,validateRows,checkPlanBatch,compareDetail} from '../src/store-point/model.js';
const plan={name:'Test',multiplier:3,startAt:'2027-01-01T20:00:00+09:00',endAt:'2027-01-01T23:59:59+09:00'};
describe('store point read-only safety',()=>{
 it('valid exact JST, never enables writing',()=>expect(validatePlan(plan,0)).toMatchObject({writeEnabled:false,overlapChecked:false}));
 it.each([{multiplier:1},{multiplier:21},{multiplier:2.5},{startAt:'2027-01-01T20:30:00+09:00'},{startAt:'2027-02-30T20:00:00+09:00'},{endAt:'2027-01-01T23:00:00+09:00'},{endAt:'2026-12-31T23:59:59+09:00'}])('rejects invalid plan %j',patch=>expect(()=>validatePlan({...plan,...patch},0)).toThrow());
 it('rejects past start',()=>expect(()=>validatePlan(plan,Date.parse(plan.startAt))).toThrow());
 const row={id:'1',name:'test',statusClass:'ganttview-block campaign_entry'};
 it('accepts complete list',()=>expect(validateRows([row],1)).toEqual([row]));
 it('rejects partial or duplicate list',()=>{expect(()=>validateRows([row],2)).toThrow();expect(()=>validateRows([row,row],2)).toThrow();});
});

describe('plan batch and partial verification',()=>{
 it('rejects overlapping plans',()=>expect(checkPlanBatch([plan,{...plan,name:'Second'}],0)).toMatchObject({ok:false,conflicts:[{first:1,second:2}],rmsOverlapChecked:false}));
 it('permits adjacent hours and year crossover',()=>expect(checkPlanBatch([{...plan,startAt:'2026-12-31T23:00:00+09:00',endAt:'2026-12-31T23:59:59+09:00'},{...plan,startAt:'2027-01-01T00:00:00+09:00',endAt:'2027-01-01T00:59:59+09:00'}],0).ok).toBe(true));
 it('does not claim verified when year is unknown',()=>expect(compareDetail(plan,{name:plan.name,multiplier:3,startMonthDayHour:'01-01T20',endMonthDayHour:'01-01T23',yearVerified:false})).toMatchObject({fieldsMatch:true,verified:false}));
 it('reports mismatch',()=>expect(compareDetail(plan,{name:plan.name,multiplier:2,startMonthDayHour:'01-01T20',endMonthDayHour:'01-01T23',yearVerified:false})).toMatchObject({fieldsMatch:false,verified:false}));
});
