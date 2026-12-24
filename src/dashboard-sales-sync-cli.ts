import { lstat, mkdir, readdir, realpath, rmdir } from 'node:fs/promises';
import { Store } from './analytics/store.js';
import { syncOneClosedDay } from './dashboard-sales-sync.js';

const dir = '/data/analytics';
const path = dir + '/rakuten.sqlite';
const lock = dir + '/.dashboard-sales-sync-lock';

async function main() {
  if (process.env.DASHBOARD_SALES_SYNC_ENABLED !== 'true') {
    console.log('dashboard_sales_sync_disabled');
    return;
  }
  const [mode, date, ...extra] = process.argv.slice(2);
  const initialize = mode === '--initialize';
  const correction = mode === '--correct' && Boolean(date);
  if (extra.length || (mode !== undefined && !initialize && !correction) || (initialize && date)) {
    throw Error('INVALID_ARGUMENTS');
  }
  if (process.env.DASHBOARD_SALES_ANALYTICS_SHOP !== 'IWISS TOOLS'
      || process.env.DASHBOARD_SALES_ANALYTICS_DB_PATH !== path
      || await realpath('/data') !== '/data') {
    throw Error('INVALID_ANALYTICS_STORAGE');
  }
  if (initialize) {
    try { await mkdir(dir, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  if (await realpath(dir) !== dir) throw Error('INVALID_ANALYTICS_STORAGE');
  await mkdir(lock, { mode: 0o700 });
  try {
    if (initialize) {
      if ((await readdir(dir)).some(name => name !== '.dashboard-sales-sync-lock')) {
        throw Error('ANALYTICS_DIRECTORY_NOT_EMPTY');
      }
      const store = new Store(dir);
      store.close();
      console.log('dashboard_sales_db_initialized');
      return;
    }
    if (await realpath(path) !== path || !(await lstat(path)).isFile()) {
      throw Error('INVALID_ANALYTICS_STORAGE');
    }
    const verified = new Store(dir, undefined, undefined, true);
    verified.close();
    const { createApis } = await import('rakuten-rms-mcp');
    const store = new Store(dir);
    try {
      const result = await syncOneClosedDay(store, () => createApis().client, Date.now(), correction ? date : undefined);
      console.log(result.status);
    } finally {
      store.close();
    }
  } finally {
    await rmdir(lock);
  }
}

main().catch(() => {
  console.error('dashboard_sales_sync_failed');
  process.exitCode = 1;
});
