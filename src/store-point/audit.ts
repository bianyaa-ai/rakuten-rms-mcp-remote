import {validatePlan,compareDetail,type PointPlan} from './model.js';

export type Observation = {
 id:string; name:string; statusClass:string;
 detail?: {multiplier:number;startMonthDayHour:string;endMonthDayHour:string|null};
 // Only populate from explicitly confirmed RMS evidence, never from current year or class names.
 confirmed?: {startAt:string;endAt:string;state:'registered'|'cancelled';evidence:string};
};
export type AuditInput = {
 shop:string; observedAt:string; completeOwnCampaigns:boolean;
 campaigns:Observation[]; plans:PointPlan[];
 titles:{item:string;title:string}[];
};
const jst=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
function time(s:string){
 const n=Date.parse(s);
 if(!jst.test(s)||!Number.isFinite(n)||new Date(n+32400000).toISOString().slice(0,19)!==s.slice(0,19))throw new Error('Invalid JST timestamp');
 return n;
}
export function auditPointSnapshot(input:AuditInput,now=Date.now()){
 const observed=time(input.observedAt);
 const fresh=observed<=now&&now-observed<=600000;
 if(!input.shop.trim()||input.campaigns.length>300||input.plans.length>50||input.titles.length>300)throw new Error('Invalid audit scope');
 if(new Set(input.campaigns.map(c=>c.id)).size!==input.campaigns.length)throw new Error('Duplicate campaign IDs');
 const planned=input.plans.map(p=>{validatePlan(p,0);return p;});
 const records:(Observation & {state:'unknown'|'registered'|'cancelled';startAt?:string;endAt?:string;multiplier?:number})[]=input.campaigns.map(c=>{
  if(!/^\d+$/.test(c.id)||!c.name.trim()||!c.statusClass.trim())throw new Error('Invalid campaign row');
  const d=c.detail, proof=c.confirmed;
  if(!proof||!d||!proof.evidence.trim())return {...c,state:'unknown' as const};
  const p={name:c.name,multiplier:d.multiplier,startAt:proof.startAt,endAt:proof.endAt};
  validatePlan(p,0);
  if(!compareDetail(p,{...d,name:c.name,yearVerified:false}).fieldsMatch)throw new Error('Confirmed dates conflict with detail');
  return {...c,state:proof.state,startAt:proof.startAt,endAt:proof.endAt,multiplier:d.multiplier};
 });
 const complete=fresh&&input.completeOwnCampaigns&&records.every(c=>c.state!=='unknown');
 const registered=records.filter(c=>c.state==='registered'&&'startAt' in c);
 const active=registered.filter(c=>Date.parse(c.startAt!)<=observed&&observed<=Date.parse(c.endAt!));
 const upcoming=(fresh?registered:[]).filter(c=>Date.parse(c.startAt!)>observed).map(c=>({id:c.id,name:c.name,multiplier:c.multiplier,startAt:c.startAt,endAt:c.endAt}));
 const overlaps:{first:string;second:string}[]=[];
 for(let i=0;fresh&&i<registered.length;i++)for(let k=i+1;k<registered.length;k++){
  const a=registered[i],b=registered[k];
  if(Date.parse(a.startAt!)<=Date.parse(b.endAt!)&&Date.parse(b.startAt!)<=Date.parse(a.endAt!))overlaps.push({first:a.id,second:b.id});
 }
 const current=complete&&active.length===1?{status:'confirmed_from_snapshot',multiplier:active[0].multiplier,id:active[0].id,startAt:active[0].startAt,endAt:active[0].endAt}: {status:complete&&active.length===0?'no_active_own_campaign':fresh&&active.length>1?'overlap':'unknown',multiplier:null};
 const plans=planned.map(p=>{
  const exact=registered.filter(c=>c.name===p.name&&c.multiplier===p.multiplier&&c.startAt===p.startAt&&c.endAt===p.endAt);
  const candidates=records.filter(c=>c.name===p.name&&c.state!=='cancelled');
  const partial=candidates.filter(c=>c.state==='unknown'&&c.detail&&compareDetail(p,{...c.detail,name:c.name,yearVerified:false}).fieldsMatch);
  const status=!fresh?'unknown':exact.length===1&&complete?'matched':exact.length>1?'duplicate':partial.length?'partial_year_or_status_unknown':!complete?'unknown':candidates.length?'mismatch':'missing';
  return {name:p.name,startAt:p.startAt,endAt:p.endAt,multiplier:p.multiplier,status,candidateIds:candidates.map(c=>c.id)};
 });
 const titles=input.titles.map(t=>{
  // Only a leading promotional label that explicitly advertises one store-wide point multiplier.
  const prefix=t.title.normalize('NFKC').match(/^[【\[]([^\]】]{1,100})[】\]]/)?.[1]??'';
  const rates=[...prefix.matchAll(/(?:P|ポイント)\s*(\d{1,2})\s*倍/gi)].map(m=>Number(m[1]));
  const ambiguous=/最大|対象|限定商品|商品別|エントリー|抽選|還元|アップ|会員|条件/.test(prefix)||rates.length!==1||!/(?:本日|全品|店内全品|店舗)/.test(prefix);
  const status=current.multiplier===null||ambiguous?'unknown':rates[0]===current.multiplier?'matched':'mismatch';
  return {item:t.item,advertisedMultiplier:ambiguous?null:rates[0],status};
 });
 return {source:'supplied_snapshot_not_live',shop:input.shop,observedAt:input.observedAt,fresh,complete,writeEnabled:false,current,upcoming,overlaps,plans,titles,unresolvedIds:records.filter(c=>c.state==='unknown').map(c=>c.id),warning:'年・状態・一覧範囲が未確定なら未設定や現在倍率を断定しない。公式・商品別ポイントは対象外。'};
}
