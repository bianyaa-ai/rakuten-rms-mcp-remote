export interface ChecklistItem { id: string; label: string; done: boolean }
export interface PromotionEvent { id: string; title: string; start: string; end: string; status: "planned" | "confirmed"; notes: string; checklist: ChecklistItem[] }
export function dateKey(year: number, month: number, day: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) throw new Error("Invalid date");
  return [year, String(month).padStart(2,"0"), String(day).padStart(2,"0")].join("-");
}
export function recurringEvents(year: number, month: number): PromotionEvent[] {
  dateKey(year, month, 1);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return [1,5,10,15,18,20,25,30].filter(d => d <= last).map(d => {
    const date = dateKey(year, month, d);
    return { id: "recurring-" + date, title: d === 1 ? "ワンダフルデー" : d === 18 ? "ご愛顧感謝デー" : "5と0のつく日", start: date+"T00:00:00+09:00", end: date+"T23:59:59+09:00", status:"planned", notes:"定例予定・公式条件未確認", checklist: ["クーポン確認","RPP予算確認","販促内容確認"].map((label,i)=>({id:String(i),label,done:false})) };
  });
}
export function mergeRecurring(events: PromotionEvent[], year: number, month: number): PromotionEvent[] {
  const ids = new Set(events.map(e=>e.id));
  return [...events,...recurringEvents(year,month).filter(e=>!ids.has(e.id))];
}
export function eventsInRange(events: PromotionEvent[], start: string, end: string): PromotionEvent[] {
  const a=Date.parse(start), b=Date.parse(end);
  if (!Number.isFinite(a)||!Number.isFinite(b)||a>b) throw new Error("Invalid range");
  return events.filter(e=>Date.parse(e.start)<=b && Date.parse(e.end)>=a).sort((x,y)=>Date.parse(x.start)-Date.parse(y.start));
}
