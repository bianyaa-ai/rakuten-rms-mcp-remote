import { lstat, mkdir, realpath, rmdir } from 'node:fs/promises';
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
  if (process.env.DASHBOARD_SALES_ANALYTICS_SHOP !== 'IWISS TOOLS'
      || process.env.DASHBOARD_SALES_ANALYTICS_DB_PATH !== path
      || await realpath(dir) !== dir || await realpath(path) !== path
      || !(await lstat(path)).isFile()) {
    throw Error('INVALID_ANALYTICS_STORAGE');
  }
  // Never initialize a replacement DB or break an existing lock automatically.
  await mkdir(lock, { mode: 0o700 });
  try {
    const verified = new Store(dir, undefined, undefined, true);
    verified.close();
    const { createApis } = await import('rakuten-rms-mcp');
    const store = new Store(dir);
    try {
      const result = await syncOneClosedDay(store, () => createApis().client);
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
