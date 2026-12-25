import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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

export async function readLocalJson(path: string): Promise<unknown> {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBoundedFile(path)));
}

export async function readReviewSnapshot(source: ReviewSnapshot['source']) {
  const snapshot = snapshotSchema.parse(await readLocalJson(snapshotPath(source)));
  if (snapshot.source !== source) throw new Error('Review snapshot source mismatch');
  return snapshot;
}

export async function writeLocalJson(target: string, value: unknown) {
  const content = JSON.stringify(value);
  if (Buffer.byteLength(content) > inputLimit) throw new Error('Local review data too large');
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function withLocalFileLock<T>(target: string, action: () => Promise<T>) {
  await mkdir(dirname(target), { recursive: true });
  const path = `${target}.lock`;
  const lock = await open(path, 'wx', 0o600);
  try {
    return await action();
  } finally {
    await lock.close();
    await rm(path);
  }
}

export async function saveReviewSnapshot(snapshot: ReviewSnapshot) {
  const target = snapshotPath(snapshot.source);
  await withLocalFileLock(target, () => writeLocalJson(target, snapshotSchema.parse(snapshot)));
}

export async function withOfficialReviewSnapshot<T>(action: (snapshot: ReviewSnapshot) => Promise<T>) {
  return withLocalFileLock(snapshotPath('official_csv'), async () => action(await readReviewSnapshot('official_csv')));
}

export async function saveOfficialReplyConfirmation(importedAt: string, id: string, status: string) {
  return withOfficialReviewSnapshot(async snapshot => {
    const row = confirmPublicReply(snapshot, importedAt, id, status);
    await writeLocalJson(snapshotPath(snapshot.source), snapshotSchema.parse(snapshot));
    return row;
  });
}
