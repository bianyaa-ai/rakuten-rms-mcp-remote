import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { prepare, processMedia, inspectCached } from './worker.mjs';
const host = 'test.oss-cn-hangzhou.aliyuncs.com', url = 'https://' + host + '/sample?opaque=secret';
const bytes = Buffer.from('abcdef');
const s = { fileId:'test',version:'1',sizeBytes:bytes.length };
const opts = fetcher => ({hosts:[host],fetcher});
const response = (body, status=200, extra={}) => new Response(body,{status,headers:{etag:'"version1"',...extra}});
async function temp(t) { const root = await mkdtemp(join(tmpdir(),'media-test-')); t.after(()=>rm(root,{force:true,recursive:true})); return root; }
test('stream, cache, verify SHA-256 and no second request', async t => {
  const root=await temp(t);
  const first=await prepare(root,s,url,opts(async()=>response(bytes)));
  assert.equal(first.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal((await prepare(root,s,undefined,opts(()=>assert.fail('network')))).cached,true);
  const meta=await readFile(join(root,first.sourceKey,'source.json'),'utf8');
  assert.ok(!meta.includes('secret'));
  await writeFile(join(root,first.sourceKey,'source.mp4'),'xxxxxx');
  await assert.rejects(prepare(root,s,url,opts(()=>assert.fail('network'))),/HASH_MISMATCH/);
});
test('short response resumes with strong ETag and exact byte range', async t => {
  const root=await temp(t);
  await assert.rejects(prepare(root,s,url,opts(async()=>response(bytes.subarray(0,3)))),/SIZE_MISMATCH/);
  const done=await prepare(root,s,url,opts(async(_,o)=>{
    assert.equal(o.headers.Range,'bytes=3-'); assert.equal(o.headers['If-Range'],'"version1"');
    return response(bytes.subarray(3),206,{'content-range':'bytes 3-5/6'});
  }));
  assert.equal(done.sha256,createHash('sha256').update(bytes).digest('hex'));
});
test('resume refuses changed object or ignored range', async t => {
  const root=await temp(t);
  await assert.rejects(prepare(root,s,url,opts(async()=>response(bytes.subarray(0,3)))),/SIZE_MISMATCH/);
  await assert.rejects(prepare(root,s,url,opts(async()=>response(bytes))),/RESUME_REJECTED/);
  await assert.rejects(prepare(root,s,url,opts(async()=>response(bytes.subarray(3),206,{'content-range':'bytes 3-5/6',etag:'"new"'}))),/RESUME_IDENTITY_MISMATCH/);
});
test('reject unapproved host, redirect, authentication and rate limit without retry', async t => {
  const root=await temp(t);
  await assert.rejects(prepare(root,s,'https://example.com/a',opts(()=>assert.fail('network'))),/HOST_NOT_ALLOWED/);
  for(const status of [302,401,403,429]){
    let n=0;
    await assert.rejects(prepare(root,s,url,opts(async()=>{n++;return response(null,status);})),new RegExp('HTTP_'+status));
    assert.equal(n,1);
  }
});
test('reject oversized response and wrong expected hash', async t => {
  const root=await temp(t);
  await assert.rejects(prepare(root,s,url,opts(async()=>response(Buffer.from('abcdefg')))),/DOWNLOAD_INTERRUPTED/);
  const expected={...s,version:'2',sha256:'0'.repeat(64)};
  await assert.rejects(prepare(root,expected,url,opts(async()=>response(bytes))),/HASH_MISMATCH/);
});
test('reject concurrent same-source job', async t => {
  const root=await temp(t);
  let start, release;
  const entered=new Promise(r=>start=r), gate=new Promise(r=>release=r);
  const pending=prepare(root,s,url,opts(async()=>{start();await gate;return response(bytes);}));
  await entered;
  try { await assert.rejects(prepare(root,s,url,opts(()=>assert.fail('network'))),/JOB_LOCKED/); }
  finally { release(); await pending; }
});
test('real FFmpeg: five clips, thumbnail, verified cache, no source mutation', async t => {
  const root=await temp(t), f=join(root,'fixture.mp4');
  await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=160x120:rate=25','-t','6','-c:v','libx264','-threads','2',f]);
  const data=await readFile(f), source={...s,sizeBytes:data.length};
  const prep=await prepare(root,source,url,opts(async()=>response(data)));
  assert.equal((await inspectCached(root,source)).durationSeconds,6);
  const plan={clips:Array.from({length:5},(_,i)=>({name:'clip_'+i,start:i,end:i+1})),thumbnailAt:2};
  const result=await processMedia(root,source,plan);
  assert.equal(result.videos.length,5);
  for(const v of result.videos){assert.equal(v.videoId,null);assert.equal(v.codec,'h264');assert.ok(Math.abs(v.durationSeconds-1)<0.3);}
  assert.deepEqual(result.thumbnail.resolution,{width:1200,height:675});
  assert.equal((await processMedia(root,source,plan)).cached,true);
  assert.equal(createHash('sha256').update(await readFile(join(root,prep.sourceKey,'source.mp4'))).digest('hex'),prep.sha256);
  await assert.rejects(processMedia(root,source,{...plan,clips:[...plan.clips,plan.clips[0]]}),/INVALID_PLAN/);
});
