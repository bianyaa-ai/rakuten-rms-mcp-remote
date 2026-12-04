import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import type { Server } from "node:http";
import { CalendarStore } from "../src/promotion-calendar/store.js";
import { calendarApi } from "../src/promotion-calendar/api.js";
const token="test-token-not-for-production-123456789";
let server:Server|undefined, dir:string|undefined;
afterEach(async()=>{if(server){const s=server;server=undefined;await new Promise<void>((resolve,reject)=>s.close(e=>e?reject(e):resolve()))}if(dir){rmSync(dir,{recursive:true,force:true});dir=undefined}});
async function setup(){
 dir=mkdtempSync(join(tmpdir(),"calendar-api-"));const path=join(dir,"events.json");
 const app=express();app.use("/api",calendarApi(new CalendarStore(path),token));
 server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();if(!addr||typeof addr==="string")throw Error("No port");
 const request=(route:string,method="GET",body?:unknown,auth=token)=>fetch("http://127.0.0.1:"+addr.port+"/api/"+route,{method,headers:{"Authorization":"Bearer "+auth,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
 return {request,path};
}
describe("calendar HTTP API",()=>{
 it("rejects unauthorized reads and writes",async()=>{const {request,path}=await setup();expect((await request("events","GET",undefined,"wrong")).status).toBe(401);expect((await request("generate","POST",{year:2027,month:1},"wrong")).status).toBe(401);expect(new CalendarStore(path).list()).toEqual([])});
 it("generates without duplicates and persists checklist edits",async()=>{const {request,path}=await setup();const first=await request("generate","POST",{year:2027,month:1});expect(first.status).toBe(200);const events=await first.json();expect(events).toHaveLength(8);events[0].checklist[0].done=true;expect((await request("events/"+events[0].id,"PUT",events[0])).status).toBe(200);expect((await request("generate","POST",{year:2027,month:1})).status).toBe(200);const saved=new CalendarStore(path).list();expect(saved).toHaveLength(8);expect(saved[0].checklist[0].done).toBe(true)});
 it("rejects invalid input without changing saved data",async()=>{const {request,path}=await setup();expect((await request("generate","POST",{year:2027,month:13})).status).toBe(400);expect((await request("events","POST",{title:"invalid"})).status).toBe(400);expect(new CalendarStore(path).list()).toEqual([])});
});
