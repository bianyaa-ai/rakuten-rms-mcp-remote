import { prepare, processMedia, inspectCached } from './worker.mjs';
import { resolve } from 'node:path';
// Input only via stdin; never log signed URLs or raw errors.
try {
  const chunks = []; let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 65536) throw new Error('INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  const job = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!process.env.MEDIA_WORK_ROOT) throw new Error('ROOT_REQUIRED');
  const root = resolve(process.env.MEDIA_WORK_ROOT);
  const opts = { hosts: (process.env.MEDIA_OSS_HOSTS || '').split(',').map(x=>x.trim()).filter(Boolean) };
  let result;
  if (job.action === 'prepare') result = await prepare(root,job.source,job.signedUrl,opts);
  else if (job.action === 'inspect') result = await inspectCached(root,job.source);
  else if (job.action === 'process') result = await processMedia(root,job.source,job.plan);
  else throw new Error('INVALID_ACTION');
  console.log(JSON.stringify({ok:true,...result}));
} catch(e) {
  const message = typeof e.message === 'string' && /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'MEDIA_JOB_FAILED';
  console.log(JSON.stringify({ok:false,error:message}));
  process.exitCode = 1;
}
