import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { confirmPublicReply, snapshotSchema, type ReviewSnapshot } from './model.js';

const directory = 'data';
const inputLimit = 8 * 1024 * 1024;
const snapshotPath = (source: ReviewSnapshot['source']) => join(directory, `reviews-${source}.json`);

export async function readBoundedFile(path: string): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > inputLimit) throw new Error('Invalid review file');
    const buffer = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size !== info.size) throw new Error('Review file size changed');
    return buffer.subarray(0, size);
  } finally {
    await file.close();
  }
}

export async function readReviewSnapshot(source: ReviewSnapshot['source']) {
  const snapshot = snapshotSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true })
    .decode(await readBoundedFile(snapshotPath(source)))));
  if (snapshot.source !== source) throw new Error('Review snapshot source mismatch');
  return snapshot;
}

async function writeSnapshot(snapshot: ReviewSnapshot) {
  const validated = snapshotSchema.parse(snapshot);
  const content = JSON.stringify(validated);
  if (Buffer.byteLength(content) > inputLimit) throw new Error('Review snapshot too large');
  const target = snapshotPath(validated.source);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function withSnapshotLock<T>(source: ReviewSnapshot['source'], action: () => Promise<T>) {
  await mkdir(directory, { recursive: true });
  const path = `${snapshotPath(source)}.lock`;
  const lock = await open(path, 'wx', 0o600);
  try {
    return await action();
  } finally {
    await lock.close();
    await rm(path);
  }
}

export async function saveReviewSnapshot(snapshot: ReviewSnapshot) {
  await withSnapshotLock(snapshot.source, () => writeSnapshot(snapshot));
}

export async function saveOfficialReplyConfirmation(importedAt: string, id: string, status: string) {
  return withSnapshotLock('official_csv', async () => {
    const snapshot = await readReviewSnapshot('official_csv');
    const row = confirmPublicReply(snapshot, importedAt, id, status);
    await writeSnapshot(snapshot);
    return row;
  });
}
