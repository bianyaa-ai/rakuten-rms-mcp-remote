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
