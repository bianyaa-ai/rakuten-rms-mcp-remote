import {it} from 'vitest';
import assert from 'node:assert/strict';
import {auditPointSnapshot,type AuditInput} from '../src/store-point/audit.js';
const plan={name:'Test',multiplier:3,startAt:'2027-01-01T20:00:00+09:00',endAt:'2027-01-01T23:59:59+09:00'};
const observedAt='2027-01-01T21:00:00+09:00';
const now=Date.parse(observedAt);
const row={id:'1',name:'Test',statusClass:'unmapped',detail:{multiplier:3,startMonthDayHour:'01-01T20',endMonthDayHour:'01-01T23'},confirmed:{startAt:plan.startAt,endAt:plan.endAt,state:'registered' as const,evidence:'Explicit RMS year and registered state'}};
const sample:AuditInput={shop:'test',observedAt,completeOwnCampaigns:true,campaigns:[row],plans:[plan],titles:[{item:'a',title:'【本日P5倍】商品'},{item:'b',title:'【本日P3倍】商品'},{item:'c',title:'【最大P5倍】商品'}]};
it('reports confirmed snapshot and title discordance',()=>{const r=auditPointSnapshot(sample,now);assert.equal(r.current.multiplier,3);assert.equal(r.plans[0].status,'matched');assert.deepEqual(r.titles.map(t=>t.status),['mismatch','matched','unknown']);assert.equal(r.writeEnabled,false);});
it('never infers year or registered state',()=>{const r=auditPointSnapshot({...sample,campaigns:[{...row,confirmed:undefined}]},now);assert.equal(r.current.multiplier,null);assert.equal(r.plans[0].status,'partial_year_or_status_unknown');assert.deepEqual(r.unresolvedIds,['1']);});
it('does not infer missing from partial collection',()=>{const r=auditPointSnapshot({...sample,completeOwnCampaigns:false,campaigns:[]},now);assert.equal(r.plans[0].status,'unknown');assert.equal(r.current.multiplier,null);});
it('missing from complete fresh list; no P1 assumption',()=>{const r=auditPointSnapshot({...sample,campaigns:[]},now);assert.equal(r.plans[0].status,'missing');assert.equal(r.current.status,'no_active_own_campaign');assert.equal(r.current.multiplier,null);});
it('stale or future data fails closed',()=>{for(const t of [now+600001,now-1]){const r=auditPointSnapshot(sample,t);assert.equal(r.current.multiplier,null);assert.equal(r.plans[0].status,'unknown');}});
it('detects overlap without choosing a multiplier',()=>{const r=auditPointSnapshot({...sample,campaigns:[row,{...row,id:'2'}]},now);assert.equal(r.current.multiplier,null);assert.equal(r.current.status,'overlap');assert.equal(r.overlaps.length,1);assert.equal(r.plans[0].status,'duplicate');});
it('rejects duplicate IDs and contradictions',()=>{assert.throws(()=>auditPointSnapshot({...sample,campaigns:[row,row]},now));assert.throws(()=>auditPointSnapshot({...sample,campaigns:[{...row,confirmed:{...row.confirmed,startAt:'2027-01-02T20:00:00+09:00'}}]},now));});
it('handles upcoming inclusive boundary and cancellation',()=>{const r=auditPointSnapshot({...sample,observedAt:'2027-01-01T19:59:59+09:00'},now-3601000);assert.equal(r.upcoming.length,1);const atEnd=Date.parse(plan.endAt);assert.equal(auditPointSnapshot({...sample,observedAt:plan.endAt},atEnd).current.multiplier,3);const cancelled={...row,confirmed:{...row.confirmed,state:'cancelled' as const}};assert.equal(auditPointSnapshot({...sample,campaigns:[cancelled]},now).plans[0].status,'missing');});

it('suppresses stale upcoming and overlap results',()=>{const r=auditPointSnapshot({...sample,campaigns:[row,{...row,id:'2'}],observedAt:'2027-01-01T19:59:59+09:00'},now);assert.equal(r.fresh,false);assert.deepEqual(r.upcoming,[]);assert.deepEqual(r.overlaps,[]);});
it('does not compare conditional or unspecified title rates',()=>{const r=auditPointSnapshot({...sample,titles:[{item:'a',title:'【会員P5倍】商品'},{item:'b',title:'【P5倍】商品'},{item:'c',title:'【本日P3倍】商品'}]},now);assert.deepEqual(r.titles.map(t=>t.status),['unknown','unknown','matched']);});
