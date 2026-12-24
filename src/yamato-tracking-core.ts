// Offline foundation. No network transport or MCP registration.
export interface YamatoCredentials {
  ip: string; customerCode: string; branch?: string; password: string;
}
export function normalizeTracking(value: string): string {
  const n = value.replace(/[-\s]/g, "");
  if (!/^\d{12}$/.test(n)) throw new Error("INVALID_TRACKING_NUMBER");
  return n;
}
const escapeXml = (s: string) => s.replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"
}[c] ?? c));
export function buildRequest(c: YamatoCredentials, numbers: string[]): string {
  if (!numbers.length || numbers.length > 20) throw new Error("INVALID_BATCH_SIZE");
  if (!/^\d{1,12}$/.test(c.customerCode) || !/^[A-Za-z][A-Za-z0-9]{3,11}$|^[A-Za-z0-9]{4,12}$/.test(c.password) || !/[A-Za-z]/.test(c.password)) throw new Error("INVALID_CREDENTIAL_FORMAT");
  if (c.branch && !/^\d{3}$/.test(c.branch)) throw new Error("INVALID_BRANCH");
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(c.ip) || c.ip.split(".").some(v => Number(v)>255)) throw new Error("INVALID_IP");
  const tag = (k: string, v: string) => "<"+k+">"+escapeXml(v)+"</"+k+">";
  return '<?xml version="1.0" encoding="UTF-8"?><問合せ要求><基本情報>'+
    tag("IPアドレス",c.ip)+tag("顧客コード",c.customerCode)+
    (c.branch ? tag("顧客コード枝番",c.branch):"")+tag("パスワード",c.password)+
    '</基本情報><検索オプション><検索区分>01</検索区分><届け先情報表示フラグ>0</届け先情報表示フラグ></検索オプション><検索条件>'+
    numbers.map(n=>tag("伝票番号",normalizeTracking(n))).join("")+"</検索条件></問合せ要求>";
}
export type TrackingResult = {number:string; status:"delivered"|"in_transit"|"review"|"error"; code?:string; error?:string};
export function classify(number:string, code:string):TrackingResult {
  const status = ["12","21","27","67","90"].includes(code) ? "delivered" :
    ["01","02","03","14","22","23","29","30","31","32","46","47","48","49","56","57","58","61","69","72","73","98"].includes(code) ? "in_transit" : "review";
  return {number,status,code};
}
// One instance serializes all requests, including concurrent callers.
// Transport is injected; only mock transport is intended at this stage.
export class TrackingBatcher {
  private tail: Promise<unknown> = Promise.resolve();
  private lastResponse: number | undefined;
  constructor(private readonly transport:(numbers:string[])=>Promise<TrackingResult[]>,
    private readonly now=()=>Date.now(),
    private readonly sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))) {}
  track(inputs:string[]):Promise<TrackingResult[]> {
    const run=this.tail.then(()=>this.run(inputs));
    this.tail=run.catch(()=>undefined);
    return run;
  }
  private async run(inputs:string[]):Promise<TrackingResult[]> {
    const results:TrackingResult[]=[];
    const valid=new Set<string>();
    for(const input of inputs) {
      try {valid.add(normalizeTracking(input));}
      catch {results.push({number:input,status:"error",error:"INVALID_TRACKING_NUMBER"});}
    }
    const numbers=[...valid];
    for(let i=0;i<numbers.length;i+=20) {
      const batch=numbers.slice(i,i+20);
      if(this.lastResponse!==undefined) {
        const wait=5000-(this.now()-this.lastResponse);
        if(wait>0) await this.sleep(wait);
      }
      try {
        const response=await this.transport(batch);
        for(const number of batch) {
          const matches=response.filter(r=>r.number===number);
          results.push(matches.length===1?matches[0]:{number,status:"error",error:"MISSING_OR_DUPLICATE_RESPONSE"});
        }
      } catch {
        results.push(...batch.map(number=>({number,status:"error" as const,error:"TRANSPORT_ERROR"})));
      } finally {this.lastResponse=this.now();}
    }
    return results;
  }
}
