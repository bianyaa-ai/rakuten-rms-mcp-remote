import { execFile } from 'node:child_process';
import { mkdir, statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { prepare, inspectCached, processMedia } from './worker.mjs';

const run = promisify(execFile);
const fail = code => { throw new Error(code); };
export const SMALL_CAP = 25 * 1024 * 1024;
const MIN_FREE = 1024 ** 3;

export function parseConnectorResult(input, hosts, now = Date.now()) {
  const r = input?.result;
  if (input?.success !== true || !r || typeof r !== 'object') fail('CONNECTOR_RESULT_INVALID');
  if (typeof r.fileId !== 'string' || !r.fileId.trim() ||
      !Number.isSafeInteger(r.version) || r.version < 1 ||
      !Number.isSafeInteger(r.fileSize) || r.fileSize < 1) fail('SOURCE_METADATA_INVALID');
  if (r.fileSize > SMALL_CAP) fail('SMALL_PILOT_SIZE_CAP');
  if (!Number.isSafeInteger(r.downloadUrlExpireTime) || r.downloadUrlExpireTime <= now + 30000)
    fail('SIGNED_URL_EXPIRED_OR_TOO_SHORT');
  if (typeof r.downloadUrl !== 'string' || r.downloadUrl !== r.downloadUrl.trim()) fail('INVALID_URL');
  if (r.headers && Object.keys(r.headers).length) fail('SIGNATURE_HEADERS_UNSUPPORTED');
  let url;
  try { url = new URL(r.downloadUrl); } catch { fail('INVALID_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      !url.search || !hosts.includes(url.hostname) ||
      !/(^|\.)(aliyuncs\.com|dingtalk\.com)$/.test(url.hostname)) fail('HOST_NOT_ALLOWED');
  return {source:{fileId:r.fileId,version:String(r.version),sizeBytes:r.fileSize},url:r.downloadUrl};
}
async function executable(program,args) {
  try { return (await run(program,args,{timeout:15000,maxBuffer:1024*1024,windowsHide:true})).stdout; }
  catch { fail(program === 'ffmpeg' ? 'FFMPEG_UNAVAILABLE' : 'FFPROBE_UNAVAILABLE'); }
}
export async function preflight(root) {
  if (!root) fail('ROOT_REQUIRED');
  if (Number(process.versions.node.split('.')[0]) < 20) fail('NODE_VERSION_UNSUPPORTED');
  const ffmpeg = await executable('ffmpeg',['-version']);
  const ffprobe = await executable('ffprobe',['-version']);
  const encoders = await executable('ffmpeg',['-hide_banner','-encoders']);
  if (!/\blibx264\b/.test(encoders) || !/\baac\b/.test(encoders) || !/\bmjpeg\b/.test(encoders)) fail('ENCODER_UNAVAILABLE');
  await mkdir(root,{recursive:true,mode:0o700});
  const fs = await statfs(root);
  const freeBytes = fs.bavail * fs.bsize;
  if (!Number.isFinite(freeBytes) || freeBytes < MIN_FREE) fail('INSUFFICIENT_DISK');
  return {platform:process.platform,node:process.versions.node,ffmpeg:ffmpeg.split('\n')[0],
    ffprobe:ffprobe.split('\n')[0],freeBytes,smallPilotMaxBytes:SMALL_CAP,
    networkTested:false,windowsTested:process.platform==='win32'};
}
export async function runSmallPilot(root,envelope,hosts,options={}) {
  const job = parseConnectorResult(envelope,hosts);
  const started = performance.now();
  const receipt = await prepare(root,job.source,job.url,{hosts,...options});
  const downloadSeconds = Math.round((performance.now()-started)/10)/100;
  const info = await inspectCached(root,job.source);
  const end = Math.min(3,info.durationSeconds);
  const output = await processMedia(root,job.source,{clips:[{name:'pilot_01',start:0,end}],thumbnailAt:end/2});
  const cache = await prepare(root,job.source,undefined,{hosts,fetcher:()=>fail('UNEXPECTED_NETWORK')});
  if (!cache.cached || cache.sha256 !== receipt.sha256) fail('CACHE_RECHECK_FAILED');
  return {sourceKey:receipt.sourceKey,sizeBytes:receipt.sizeBytes,sha256:receipt.sha256,
    cached:receipt.cached,downloadSeconds,info,output,cacheRecheck:true,registered:false};
}
async function stdinJson() {
  let size=0;const chunks=[];
  for await (const chunk of process.stdin) {
    size+=chunk.length;
    if(size>65536) fail('INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('INVALID_JSON'); }
}
async function main() {
  try {
    const mode=process.argv[2];
    if (!['--preflight','--run-small-pilot'].includes(mode) || process.argv.length!==3) fail('INVALID_MODE');
    if (!process.env.MEDIA_WORK_ROOT) fail('ROOT_REQUIRED');
    const root=resolve(process.env.MEDIA_WORK_ROOT);
    const readiness=await preflight(root);
    if(mode==='--preflight') console.log(JSON.stringify({ok:true,...readiness}));
    else {
      const hosts=(process.env.MEDIA_OSS_HOSTS||'').split(',').map(s=>s.trim()).filter(Boolean);
      if(!hosts.length) fail('HOST_ALLOWLIST_REQUIRED');
      const result=await runSmallPilot(root,await stdinJson(),hosts);
      console.log(JSON.stringify({ok:true,readiness,...result}));
    }
  } catch(e) {
    const code=typeof e.message==='string'&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'PILOT_FAILED';
    console.log(JSON.stringify({ok:false,error:code}));process.exitCode=1;
  }
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) await main();
