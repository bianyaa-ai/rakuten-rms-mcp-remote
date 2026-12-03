import { readFile,lstat } from "node:fs/promises";
import { join,resolve } from "node:path";
import { SNAPSHOT_KINDS,prepareSnapshot,type SnapshotInput } from "../../src/rpp/snapshot.js";
const endpoint="https://rakuten-rms-mcp-remote-production-d136cebe.up.railway.app/rpp/snapshots";
const MAX_BYTES=32*1024*1024;
async function main(){
  const args=process.argv.slice(2);
  if(args.length!==2||!["--dry-run","--send"].includes(args[0])) throw new Error("Usage: snapshot-upload.ts --dry-run|--send <capture-manifest.json>");
  const path=resolve(args[1]), stat=await lstat(path);
  if(!stat.isFile()||stat.size>65536)throw new Error("invalid_manifest");
  const m=JSON.parse(await readFile(path,"utf8"));
  const root=resolve(path,"..");
  const files={} as SnapshotInput["files"];
  for(const kind of SNAPSHOT_KINDS){
    const p=join(root,kind+".csv"), s=await lstat(p);
    if(!s.isFile()||s.size>MAX_BYTES)throw new Error("invalid_file:"+kind);
    files[kind]={csvText:new TextDecoder("utf-8",{fatal:true}).decode(await readFile(p)),sourceExportedAt:m.sourceExportedAt[kind]};
  }
  const input:SnapshotInput={shop:m.shop,acquiredAt:m.acquiredAt,period:m.period,files};
  const verified=prepareSnapshot(input,"IWISS TOOLs 楽天市場店");
  const body=JSON.stringify(input);
  if(Buffer.byteLength(body)>MAX_BYTES)throw new Error("payload_too_large");
  if(args[0]==="--dry-run"){
    console.log(JSON.stringify({ok:true,dryRun:true,id:verified.id,period:input.period,files:SNAPSHOT_KINDS.map(k=>({kind:k,sha256:verified.payload.files[k].sha256}))}));return;
  }
  const token=process.env.RPP_SNAPSHOT_INGEST_TOKEN;
  if(!token||!/^[a-f0-9]{64}$/.test(token))throw new Error("missing_ingest_token");
  const response=await fetch(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(60000),
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/octet-stream"},body});
  const result=await response.json() as {ok?:boolean;id?:string;duplicate?:boolean};
  if(!response.ok||result.ok!==true||typeof result.id!=="string"||!/^[a-f0-9]{64}$/.test(result.id))throw new Error("upload_failed_http_"+response.status);
  console.log(JSON.stringify({ok:true,id:result.id,duplicate:result.duplicate===true}));
}
main().catch(()=>{console.error("Snapshot operation failed. Inspect input, configuration and HTTP status locally; no automatic retry.");process.exitCode=1;});
