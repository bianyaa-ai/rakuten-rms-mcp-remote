import {describe,it,expect} from "vitest";
import {normalizeTracking,buildRequest,classify,TrackingBatcher} from "./yamato-tracking-core.js";
const creds={ip:"192.0.2.1",customerCode:"0000000000",password:"Mock1234"};
describe("Yamato offline core",()=>{
 it("normalizes and rejects malformed input",()=>{
  expect(normalizeTracking("0000-0000-0001")).toBe("000000000001");
  expect(()=>normalizeTracking("abc")).toThrow();
 });
 it("disables recipient data and rejects oversized requests",()=>{
  expect(buildRequest(creds,["000000000001"])).toContain("<届け先情報表示フラグ>0</届け先情報表示フラグ>");
  expect(()=>buildRequest(creds,Array(21).fill("000000000001"))).toThrow();
 });
 it("does not treat return completion or unknown codes as delivered",()=>{
  for(const code of ["12","21","27","67","90"]) expect(classify("000000000001",code).status).toBe("delivered");
  for(const code of ["83","95","99"]) expect(classify("000000000001",code).status).toBe("review");
 });
 it("splits, deduplicates, waits and preserves partial results",async()=>{
  let time=0; const sizes:number[]=[]; const waits:number[]=[];
  const batcher=new TrackingBatcher(async numbers=>{
   sizes.push(numbers.length);
   if(sizes.length===2) throw new Error("mock");
   return numbers.map(n=>classify(n,"12"));
  },()=>time,async ms=>{waits.push(ms);time+=ms;});
  const numbers=Array.from({length:21},(_,i)=>String(i).padStart(12,"0"));
  const result=await batcher.track([...numbers,numbers[0],"bad"]);
  expect(sizes).toEqual([20,1]);expect(waits).toEqual([5000]);
  expect(result.filter(r=>r.status==="delivered")).toHaveLength(20);
  expect(result.filter(r=>r.status==="error")).toHaveLength(2);
 });
 it("handles missing results and serializes concurrent calls",async()=>{
  let time=0;const waits:number[]=[];
  const b=new TrackingBatcher(async()=>[],()=>time,async ms=>{waits.push(ms);time+=ms;});
  const [a,c]=await Promise.all([b.track(["000000000001"]),b.track(["000000000002"])]);
  expect(a[0].error).toBe("MISSING_OR_DUPLICATE_RESPONSE");
  expect(c[0].status).toBe("error");expect(waits).toEqual([5000]);
 });
});
