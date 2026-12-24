import {normalizeTracking, type TrackingResult} from "./yamato-tracking-core.js";
export class TrackingCache {
  private entries = new Map<string,{value:TrackingResult; expires:number}>();
  constructor(private readonly now=()=>Date.now(), private readonly maxEntries=1000) {}
  get(number:string):TrackingResult|undefined {
    const key=normalizeTracking(number);
    const entry=this.entries.get(key);
    if(!entry) return;
    if(entry.expires<=this.now()){this.entries.delete(key);return;}
    return {...entry.value};
  }
  put(value:TrackingResult):void {
    if(value.status==="error") return;
    const key=normalizeTracking(value.number);
    const ttl=value.status==="delivered"?24*60*60*1000:30*60*1000;
    this.entries.delete(key);
    this.entries.set(key,{value:{...value,number:key},expires:this.now()+ttl});
    while(this.entries.size>this.maxEntries){
      const first=this.entries.keys().next();
      if(first.done) break;
      this.entries.delete(first.value);
    }
  }
}
