import { collectDay, mapRmsShopCoupons, type ReadClient } from './analytics/adapter.js';
import { Store } from './analytics/store.js';
import { closedDates } from './dashboard-sales-analytics.js';

const minimumInterval = 60 * 60 * 1000;

// Caller holds the volume lock. The sales reader ignores job-level log events.
export async function syncOneClosedDay(store: Store, client: () => ReadClient, now = Date.now(), correctionDate?: string) {
  const dates = closedDates(now);
  const lastDate = dates[dates.length - 1];
  if (correctionDate !== undefined) {
    const stamp = Date.parse(correctionDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(correctionDate) || !Number.isFinite(stamp)
        || new Date(stamp).toISOString().slice(0, 10) !== correctionDate
        || correctionDate > lastDate || Date.parse(lastDate) - stamp >= 60 * 86400000) {
      throw Error('INVALID_CORRECTION_DATE');
    }
  }
  const lastAttempt = store.db.prepare(
    "SELECT at FROM sync_log WHERE kind='dashboard_sales_job' ORDER BY id DESC LIMIT 1"
  ).get();
  if (lastAttempt) {
    const stamp = Date.parse(String(lastAttempt.at));
    if (!Number.isFinite(stamp)) throw Error('INVALID_SYNC_MARKER');
    if (now - stamp < minimumInterval) return { status: 'cooldown' };
  }
  const coverage = store.coverage(dates[0], lastDate);
  // Retry the newest unfinished/failed job before declaring an existing row current.
  // This recovers crashes after saving shop_day but before writing the completion marker.
  const latestJobs = new Map<string, string>();
  for (const row of store.db.prepare(
    "SELECT day, status FROM sync_log WHERE kind='dashboard_sales_job' ORDER BY id DESC"
  ).all()) {
    if (typeof row.day === 'string' && dates.includes(row.day) && !latestJobs.has(row.day)) {
      latestJobs.set(row.day, String(row.status));
    }
  }
  const unfinished = [...latestJobs].find(([, status]) => status !== 'complete')?.[0];
  // Prioritize yesterday. Otherwise fill one missing day per invocation.
  const missing = coverage.missing.includes(lastDate) ? lastDate : coverage.missing[0];
  const date = correctionDate ?? unfinished ?? missing;
  if (!date) return { status: 'current' };

  store.tx(() => store.log(date, 'dashboard_sales_job', 'started'));
  try {
    const sales = await collectDay(client(), date, mapRmsShopCoupons);
    store.saveSales(sales);
    store.tx(() => store.log(date, 'dashboard_sales_job', 'complete'));
    return { status: 'complete', date };
  } catch {
    // Record the failed latest attempt so readers cannot present an older snapshot as current.
    // The previous shop_day row is intentionally left untouched.
    try { store.tx(() => store.log(date, 'sales', 'failed')); } catch { /* preserve the original fixed failure */ }
    throw Error('DASHBOARD_SALES_SYNC_FAILED');
  }
}
