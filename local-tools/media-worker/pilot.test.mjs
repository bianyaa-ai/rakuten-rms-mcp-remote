import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseConnectorResult, runSmallPilot, SMALL_CAP } from './pilot.mjs';
const host='test.oss-cn-hangzhou.aliyuncs.com',hosts=[host];
const envelope=(size=100)=>({success:true,result:{fileId:'test',version:1,fileSize:size,
  downloadUrlExpireTime:Date.now()+600000,downloadUrl:'https://'+host+'/sample?token=secret'}});
test('connector envelope is converted without exposing signed URL in source metadata',()=>{
  const out=parseConnectorResult(envelope(),hosts);
  assert.deepEqual(out.source,{fileId:'test',version:'1',sizeBytes:100});
});
test('pilot rejects expired, malformed, disallowed, oversized and signed-header inputs',()=>{
  for(const [patch,error] of [
    [{downloadUrlExpireTime:0},/SIGNED_URL_EXPIRED/],[{downloadUrl:'not a url'},/INVALID_URL/],
    [{downloadUrl:'https://example.com/test?x=y'},/HOST_NOT_ALLOWED/],
    [{fileSize:SMALL_CAP+1},/SMALL_PILOT_SIZE_CAP/],[{headers:{Authorization:'secret'}},/SIGNATURE_HEADERS_UNSUPPORTED/]
  ]) {const e=envelope();Object.assign(e.result,patch);assert.throws(()=>parseConnectorResult(e,hosts),error);}
});
test('end-to-end local pilot: simulated HTTP, actual FFmpeg, one transfer and secret-free result',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pilot-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'fixture.mp4');
  await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=160x120:rate=25','-t','4','-c:v','libx264','-threads','2',file]);
  const bytes=await readFile(file);let calls=0;
  const res=await runSmallPilot(root,envelope(bytes.length),hosts,{fetcher:async()=>{calls++;return new Response(bytes,{headers:{etag:'"one"'}});}});
  assert.equal(calls,1);assert.equal(res.cacheRecheck,true);assert.equal(res.registered,false);
  assert.equal(res.output.videos.length,1);assert.deepEqual(res.output.thumbnail.resolution,{width:1200,height:675});
  assert.ok(!JSON.stringify(res).includes('token=secret'));
});
