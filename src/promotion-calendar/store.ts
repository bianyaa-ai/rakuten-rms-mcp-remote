import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { mergeRecurring, type PromotionEvent } from "./model.js";
const timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/).refine(s=>{const t=Date.parse(s);return Number.isFinite(t)&&new Date(t+32400000).toISOString().slice(0,19)===s.slice(0,19)});
export const eventSchema = z.object({id:z.string().min(1).max(100),title:z.string().trim().min(1).max(200),start:timestamp,end:timestamp,status:z.enum(["planned","confirmed"]),notes:z.string().max(10000),checklist:z.array(z.object({id:z.string().min(1).max(100),label:z.string().trim().min(1).max(200),done:z.boolean()})).max(100)}).strict().refine(e=>Date.parse(e.start)<=Date.parse(e.end)&&new Set(e.checklist.map(i=>i.id)).size===e.checklist.length);
const stateSchema=z.array(eventSchema).max(10000).refine(es=>new Set(es.map(e=>e.id)).size===es.length);
export class CalendarStore {
 constructor(private readonly path:string){}
 list():PromotionEvent[]{try{return stateSchema.parse(JSON.parse(readFileSync(this.path,"utf8")))}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return [];throw e}}
 private save(events:PromotionEvent[]){const data=stateSchema.parse(events);mkdirSync(dirname(this.path),{recursive:true,mode:0o700});const temp=this.path+"."+randomUUID()+".tmp";writeFileSync(temp,JSON.stringify(data),{mode:0o600,flag:"wx"});renameSync(temp,this.path)}
 generate(year:number,month:number){const old=this.list(),next=mergeRecurring(old,year,month);if(next.length!==old.length)this.save(next);return next}
 create(input:unknown){const event=eventSchema.parse({...input as object,id:randomUUID()});this.save([...this.list(),event]);return event}
 update(id:string,input:unknown){const events=this.list(),index=events.findIndex(e=>e.id===id);if(index<0)throw new Error("Event not found");const event=eventSchema.parse({...input as object,id});events[index]=event;this.save(events);return event}
}
