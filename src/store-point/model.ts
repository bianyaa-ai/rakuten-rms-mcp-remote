// Native RMS campaign timestamps are hour-aligned and inclusive.
export type PointPlan = {name:string; multiplier:number; startAt:string; endAt:string};
export function validatePlan(plan:PointPlan, now=Date.now()) {
 const start=/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\+09:00$/;
 const end=/^\d{4}-\d{2}-\d{2}T\d{2}:59:59\+09:00$/;
 const parse=(s:string,re:RegExp)=>{
  if(!re.test(s)) throw new Error('JST・開始毎時00:00・終了毎時59:59必須');
  const ms=Date.parse(s);
  if(!Number.isFinite(ms)||new Date(ms+9*3600000).toISOString().slice(0,19)!==s.slice(0,19)) throw new Error('不正な日時');
  return ms;
 };
 if(!Number.isInteger(plan.multiplier)||plan.multiplier<2||plan.multiplier>20) throw new Error('倍率は2～20の整数');
 if(!plan.name.trim()||plan.name.length>60) throw new Error('名称が不正です（安全上60文字以内）');
 const a=parse(plan.startAt,start), b=parse(plan.endAt,end);
 if(a<=now||b<=a) throw new Error('過去・終了前開始不可');
 return {...plan, timezone:'Asia/Tokyo', writeEnabled:false, overlapChecked:false, status:'preview_only', warning:'RMS実予約の年・期間・重複・受付条件は別途確認必須。書込みは未実装。'};
}
export type CampaignRow={id:string;name:string;statusClass:string};
export function validateRows(rows:CampaignRow[],total:number) {
 if(!Number.isInteger(total)||total<0||total>300||rows.length!==total||new Set(rows.map(r=>r.id)).size!==total||rows.some(r=>!/^\d+$/.test(r.id)||!r.name||!r.statusClass)) throw new Error('一覧不完全またはID不一致');
 return rows;
}

/** Only checks proposed plans; this must never be represented as authoritative RMS availability. */
export function checkPlanBatch(plans:PointPlan[],now=Date.now()){
 if(!plans.length||plans.length>50)throw new Error('1〜50件の計画を指定');
 const checked=plans.map(p=>validatePlan(p,now));
 const conflicts:{first:number;second:number}[]=[];
 for(let i=0;i<checked.length;i++)for(let j=i+1;j<checked.length;j++){
  const a=checked[i],b=checked[j];
  if(Date.parse(a.startAt)<=Date.parse(b.endAt)&&Date.parse(b.startAt)<=Date.parse(a.endAt))conflicts.push({first:i+1,second:j+1});
 }
 return {ok:!conflicts.length,plans:checked,conflicts,rmsOverlapChecked:false,writeEnabled:false,warning:'入力した計画同士のみ比較。実予約との重複は別途RMSで確認必須。'};
}
export function compareDetail(plan:PointPlan,detail:{name:string;multiplier:number;startMonthDayHour:string;endMonthDayHour:string|null;yearVerified:false}){
 const matches={name:plan.name===detail.name,multiplier:plan.multiplier===detail.multiplier,start:plan.startAt.slice(5,13)===detail.startMonthDayHour,end:plan.endAt.slice(5,13)===detail.endMonthDayHour};
 return {matches,fieldsMatch:Object.values(matches).every(Boolean),verified:false,yearVerified:false,message:'年月日の年が表示されないため完全照合ではありません。'};
}
