import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, stat, rename, unlink, open, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const digest = s => createHash('sha256').update(s).digest('hex');
const limit = 2 * 1024 ** 3; // local pilot cap; not a Rakuten limit
const fail = code => { throw new Error(code); };
const exists = async p => { try { return await stat(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const readJson = async p => JSON.parse(await readFile(p, 'utf8'));
async function atomicJson(p, data) {
  await writeFile(p + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  await rename(p + '.tmp', p);
}
async function sha(p) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(p)) h.update(chunk);
  return h.digest('hex');
}
function source(s) {
  if (!s || typeof s.fileId !== 'string' || !s.fileId.trim() || s.fileId.length > 512 ||
      typeof s.version !== 'string' || !s.version.trim() || s.version.length > 512 ||
      !Number.isSafeInteger(s.sizeBytes) || s.sizeBytes < 1 || s.sizeBytes > limit ||
      (s.sha256 != null && !/^[a-f0-9]{64}$/.test(s.sha256))) fail('INVALID_SOURCE');
  return { fileId: s.fileId, version: s.version, sizeBytes: s.sizeBytes, sha256: s.sha256 ?? null };
}
const sourceKey = s => digest(JSON.stringify(source(s)));
function target(raw, hosts) {
  let u;
  try { u = new URL(raw); } catch { fail('INVALID_URL'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash ||
      !hosts.includes(u.hostname) || !/(^|\.)(aliyuncs\.com|dingtalk\.com)$/.test(u.hostname)) fail('HOST_NOT_ALLOWED');
  return u;
}
async function locked(dir, fn) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, '.lock');
  let handle;
  try { handle = await open(lock, 'wx', 0o600); } catch (e) { if (e.code === 'EEXIST') fail('JOB_LOCKED'); throw e; }
  try { return await fn(); } finally { await handle.close(); await unlink(lock); }
}
function strongEtag(tag) { return typeof tag === 'string' && /^"[^"\r\n]+"$/.test(tag); }
async function verify(file, metadata, s) {
  const info = await exists(file);
  if (!info?.isFile() || info.size !== s.sizeBytes || !/^[a-f0-9]{64}$/.test(metadata.sha256)) fail('CACHE_INVALID');
  const hash = await sha(file);
  if (hash !== metadata.sha256 || (s.sha256 && s.sha256 !== hash)) fail('HASH_MISMATCH');
  return hash;
}

// fetcher injection is for offline tests only. Production uses native HTTPS fetch,
// no redirects or automatic retries. URLs must come from the authorized connector.
export async function prepare(root, s0, signedUrl, { hosts = [], fetcher = fetch, timeoutMs = 900000 } = {}) {
  const s = source(s0), key = sourceKey(s), dir = join(resolve(root), key);
  return locked(dir, async () => {
    const file = join(dir, 'source.mp4'), part = join(dir, 'source.part');
    const meta = join(dir, 'source.json'), pending = join(dir, 'partial.json');
    if (await exists(meta)) {
      const m = await readJson(meta);
      if (m.sourceKey !== key) fail('CACHE_INVALID');
      return { sourceKey: key, sizeBytes: s.sizeBytes, sha256: await verify(file, m, s), cached: true };
    }
    if (await exists(file)) fail('AMBIGUOUS_CACHE');
    const offset = (await exists(part))?.size ?? 0;
    if (offset > s.sizeBytes) fail('PARTIAL_INVALID');
    const old = offset ? await readJson(pending).catch(() => fail('PARTIAL_METADATA_MISSING')) : null;
    if (offset && (old.sourceKey !== key || !strongEtag(old.etag))) fail('RESUME_UNVERIFIED');
    if (offset < s.sizeBytes) {
      const u = target(signedUrl, hosts);
      const headers = { 'Accept-Encoding': 'identity' };
      if (offset) { headers.Range = 'bytes=' + offset + '-'; headers['If-Range'] = old.etag; }
      let res;
      try { res = await fetcher(u, { headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); }
      catch { fail('DOWNLOAD_CONNECTION_FAILED'); }
      const reject = async code => { await res.body?.cancel().catch(() => {}); fail(code); };
      if ([401,403,429].includes(res.status)) await reject('HTTP_' + res.status);
      if (res.status !== (offset ? 206 : 200)) await reject(offset ? 'RESUME_REJECTED' : 'HTTP_' + res.status);
      const etag = res.headers.get('etag');
      if (offset && (etag !== old.etag || res.headers.get('content-range') !==
          'bytes ' + offset + '-' + (s.sizeBytes - 1) + '/' + s.sizeBytes)) await reject('RESUME_IDENTITY_MISMATCH');
      const len = res.headers.get('content-length');
      if (len !== null && Number(len) !== s.sizeBytes - offset) await reject('SIZE_MISMATCH');
      const enc = res.headers.get('content-encoding');
      if (enc && enc !== 'identity') await reject('ENCODING_UNSUPPORTED');
      if (!res.body) fail('EMPTY_BODY');
      if (!offset) await atomicJson(pending, { sourceKey: key, etag: strongEtag(etag) ? etag : null });
      let bytes = offset;
      const counter = new Transform({ transform(chunk, _, cb) {
        bytes += chunk.length;
        if (bytes > s.sizeBytes) cb(new Error('SIZE_LIMIT')); else cb(null, chunk);
      }});
      try { await pipeline(Readable.fromWeb(res.body), counter, createWriteStream(part, { flags: offset ? 'a' : 'w', mode: 0o600 })); }
      catch { fail('DOWNLOAD_INTERRUPTED'); }
      if (bytes !== s.sizeBytes) fail('SIZE_MISMATCH');
    }
    if ((await stat(part)).size !== s.sizeBytes) fail('SIZE_MISMATCH');
    const hash = await sha(part);
    if (s.sha256 && s.sha256 !== hash) fail('HASH_MISMATCH');
    await rename(part, file);
    await atomicJson(meta, { sourceKey: key, sizeBytes: s.sizeBytes, sha256: hash });
    await unlink(pending);
    return { sourceKey: key, sizeBytes: s.sizeBytes, sha256: hash, cached: false };
  });
}
async function command(program, args) {
  try { return (await run(program, args, { timeout: 180000, maxBuffer: 1024 * 1024, windowsHide: true })).stdout; }
  catch { fail(program + '_FAILED'); }
}
export async function inspect(file) {
  const raw = JSON.parse(await command('ffprobe', ['-v','error','-protocol_whitelist','file,pipe','-f','mov','-show_streams','-show_format','-of','json',file]));
  const v = raw.streams.find(x => x.codec_type === 'video' && !x.disposition?.attached_pic);
  const duration = Number(raw.format.duration);
  if (!v || !Number.isFinite(duration) || duration <= 0 || !v.width || !v.height || v.width > 7680 || v.height > 7680 ||
      !String(raw.format.format_name).split(',').includes('mp4')) fail('UNSUPPORTED_VIDEO');
  return { durationSeconds: duration, resolution: { width: v.width, height: v.height }, codec: v.codec_name, format: 'MP4' };
}
export async function inspectCached(root,s0) {
  const s=source(s0), key=sourceKey(s), dir=join(resolve(root),key);
  return locked(dir,async()=>{
    const meta=await readJson(join(dir,'source.json'));
    if(meta.sourceKey!==key) fail('CACHE_INVALID');
    const file=join(dir,'source.mp4');
    return {sourceKey:key,sha256:await verify(file,meta,s),sizeBytes:s.sizeBytes,...await inspect(file)};
  });
}
function planOf(plan, duration) {
  if (!plan || !Array.isArray(plan.clips) || plan.clips.length < 1 || plan.clips.length > 5 ||
      !Number.isFinite(plan.thumbnailAt) || plan.thumbnailAt < 0 || plan.thumbnailAt >= duration) fail('INVALID_PLAN');
  const names = new Set();
  const clips = plan.clips.map(c => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(c.name) || names.has(c.name) ||
        !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.start < 0 ||
        c.end > duration || c.end <= c.start || c.end - c.start > 120) fail('INVALID_CLIP');
    names.add(c.name); return { name: c.name, start: c.start, end: c.end };
  });
  return { clips, thumbnailAt: plan.thumbnailAt };
}
async function outputInfo(file, image = false) {
  const sizeBytes = (await stat(file)).size;
  if (!sizeBytes || sizeBytes > 200000000) fail('OUTPUT_SIZE_LIMIT');
  return { sizeBytes, sha256: await sha(file), ...(image ? {} : await inspect(file)) };
}
export async function processMedia(root, s0, requestedPlan) {
  const s = source(s0), key = sourceKey(s), dir = join(resolve(root), key);
  return locked(dir, async () => {
    const file = join(dir,'source.mp4');
    const metadata = await readJson(join(dir,'source.json'));
    if (metadata.sourceKey !== key) fail('CACHE_INVALID');
    const hash = await verify(file, metadata, s);
    const info = await inspect(file), plan = planOf(requestedPlan, info.durationSeconds);
    const planKey = digest(JSON.stringify({ hash, plan, recipe: 1 }));
    const out = join(dir, 'output-' + planKey);
    if (await exists(out)) {
      const result = await readJson(join(out,'manifest.json'));
      if (result.sourceKey !== key || result.planKey !== planKey) fail('OUTPUT_INVALID');
      for (const v of [...result.videos, result.thumbnail]) {
        if (!/^[A-Za-z0-9_-]+\.(mp4|jpg)$/.test(v.fileName) || (await stat(join(out,v.fileName))).size !== v.sizeBytes ||
            await sha(join(out,v.fileName)) !== v.sha256) fail('OUTPUT_HASH_MISMATCH');
      }
      return { ...result, cached: true };
    }
    const stage = await mkdtemp(join(dir,'stage-'));
    try {
      const videos = [];
      for (const [i,c] of plan.clips.entries()) {
        const fileName = c.name + '.mp4', dest = join(stage,fileName);
        await command('ffmpeg',['-nostdin','-v','error','-n','-protocol_whitelist','file,pipe',
          '-ss',String(c.start),'-f','mov','-i',file,'-t',String(c.end-c.start),'-map','0:v:0','-map','0:a:0?',
          '-vf','scale=720:960:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
          '-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-crf','23','-c:a','aac','-movflags','+faststart','-fs','200000000',dest]);
        const observed = await outputInfo(dest);
        if (Math.abs(observed.durationSeconds - (c.end-c.start)) > 0.3) fail('CLIP_DURATION_MISMATCH');
        videos.push({ fileName, displayOrder:i+1, title:c.name, ...observed, videoId:null,
          registrationStatus:'not_registered', processingStatus:'not_started', checkpoint:'prepared',
          mediaMetadataSource:'FFprobe local output' });
      }
      const fileName = 'thumbnail.jpg', dest = join(stage,fileName);
      await command('ffmpeg',['-nostdin','-v','error','-n','-protocol_whitelist','file,pipe',
        '-ss',String(plan.thumbnailAt),'-f','mov','-i',file,'-frames:v','1',
        '-vf','scale=1200:675:force_original_aspect_ratio=decrease,format=yuvj444p,pad=1200:675:(ow-iw)/2:(oh-ih)/2,setsar=1',
        '-threads','2','-q:v','3',dest]);
      const thumbRaw = JSON.parse(await command('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-show_streams','-of','json',dest]));
      if (thumbRaw.streams[0]?.width !== 1200 || thumbRaw.streams[0]?.height !== 675) fail('THUMBNAIL_INVALID');
      const thumbnail = { fileName, ...await outputInfo(dest,true), resolution:{width:1200,height:675} };
      const result = { schemaVersion:1, store:'iwiss', sourceKey:key, sourceSha256:hash, planKey, sourceInfo:info, videos, thumbnail };
      await atomicJson(join(stage,'manifest.json'),result);
      await rename(stage,out);
      return { ...result, cached:false };
    } finally { await rm(stage,{recursive:true,force:true}); }
  });
}
