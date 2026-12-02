import { describe,it,expect } from "vitest";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recurringEvents,mergeRecurring,eventsInRange,dateKey } from "../src/promotion-calendar/model.js";
import { CalendarStore } from "../src/promotion-calendar/store.js";
describe("promotion calendar",()=>{
 it("generates eight January events and seven in February",()=>{expect(recurringEvents(2027,1)).toHaveLength(8);expect(recurringEvents(2027,2)).toHaveLength(7)});
 it("validates leap dates",()=>{expect(dateKey(2028,2,29)).toBe("2028-02-29");expect(()=>dateKey(2027,2,29)).toThrow()});
 it("preserves existing recurring edits",()=>{const a=recurringEvents(2027,1);a[0].checklist[0].done=true;expect(mergeRecurring(a,2027,1)).toEqual(a)});
 it("filters inclusive JST intervals",()=>{expect(eventsInRange(recurringEvents(2027,1),"2027-01-05T00:00:00+09:00","2027-01-05T23:59:59+09:00")).toHaveLength(1)});
 it("persists changes across instances and rejects invalid dates",()=>{const dir=mkdtempSync(join(tmpdir(),"promo-"));try{const path=join(dir,"events.json"),store=new CalendarStore(path);const events=store.generate(2027,1);const e=events[0];e.checklist[0].done=true;store.update(e.id,e);expect(new CalendarStore(path).generate(2027,1)[0].checklist[0].done).toBe(true);expect(()=>store.create({...e,start:"2027-02-30T00:00:00+09:00"})).toThrow();expect(store.list()).toHaveLength(8)}finally{rmSync(dir,{recursive:true,force:true})}});
});
