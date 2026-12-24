import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSales } from '../scripts/compare-dashboard-sales.mjs';

const rms = rows => ({ source: 'rms-final', shop: 'IWISS TOOLS', timezone: 'Asia/Tokyo', rows });
const analytics = rows => ({ ...rms(rows), source: 'rms-analytics-closed-v1' });
const row = (day, revenue) => ({ date: '2026-01-' + day, revenue });

test('compares yesterday, monthly total and all daily differences', () => {
  const report = compareSales(rms([row('01', 110), row('02', 0)]),
    analytics([row('01', 100), row('02', 20)]), '2026-01-02');
  assert.deepEqual(report.monthThrough, { rms: 110, analytics: 120, difference: 10 });
  assert.deepEqual(report.comparisonDay, { date:'2026-01-02', rms:0, analytics:20, difference:20 });
  assert.deepEqual(report.rows.map(x => x.difference), [-10, 20]);
});

test('a missing row stays missing while an explicit zero counts', () => {
  const report = compareSales(rms([row('01', 0), row('02', 0)]),
    analytics([row('02', 0)]), '2026-01-02');
  assert.equal(report.rows[0].analytics, null);
  assert.equal(report.comparisonDay.difference, 0);
  assert.deepEqual(report.monthThrough, { rms:0, analytics:null, difference:null });
});

test('rejects wrong source, invalid dates, duplicates and non-aggregate rows', () => {
  const reference = rms([row('01', 0)]);
  assert.throws(() => compareSales(rms([]), analytics([]), '9999-12-31'), /day_not_closed/);
  for (const value of [
    reference, analytics([row('01', 0), row('01', 0)]),
    analytics([row('32', 0)]), analytics([{ ...row('01', 0), id:'fixture' }])
  ]) assert.throws(() => compareSales(reference, value, '2026-01-01'));
});
