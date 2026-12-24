import { collectDay, mapRmsShopCoupons, type ReadClient } from './analytics/adapter.js';
import { Store } from './analytics/store.js';
import { closedDates } from './dashboard-sales-analytics.js';

const minimumInterval = 60 * 60 * 1000;

// Caller holds the volume lock. The sales reader ignores job-level log events.
export async function syncOneClosedDay(store: Store, client: () => ReadClient, now = Date.now()) {
  const dates = closedDates(now);
  const lastDate = dates[dates.length - 1];
  const lastAttempt = store.db.prepare(
    "SELECT at FROM sync_log WHERE kind='dashboard_sales_job' ORDER BY id DESC LIMIT 1"
  ).get();
  if (lastAttempt) {
    const stamp = Date.parse(String(lastAttempt.at));
    if (!Number.isFinite(stamp)) throw Error('INVALID_SYNC_MARKER');
    if (now - stamp < minimumInterval) return { status: 'cooldown' };
  }
  const coverage = store.coverage(dates[0], lastDate);
  // Prioritize yesterday. Otherwise fill one missing day per invocation.
  const date = coverage.missing.includes(lastDate) ? lastDate : coverage.missing[0];
  if (!date) return { status: 'current' };

  store.tx(() => store.log(date, 'dashboard_sales_job', 'started'));
  try {
    const sales = await collectDay(client(), date, mapRmsShopCoupons);
    store.saveSales(sales);
    return { status: 'complete', date };
  } catch {
    // Preserve the previously committed aggregate and report only a fixed error.
    throw Error('DASHBOARD_SALES_SYNC_FAILED');
  }
}
