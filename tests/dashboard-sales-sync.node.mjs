import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../dist/analytics/store.js';
import { readClosedAnalyticsSnapshot } from '../dist/dashboard-sales-analytics.js';
import { syncOneClosedDay } from '../dist/dashboard-sales-sync.js';

async function withStore(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'sales-sync-'));
  try {
    const db = new Store(dir);
    try { await fn(db); } finally { db.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('existing collector and SQLite store feed the read-only dashboard projection', () => withStore(async db => {
  const now = Date.now();
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const date = new Date(yesterday + 'T00:00:00+09:00');
  for (let d = yesterday.slice(0, 7) + '-01'; !today.endsWith('-01') && d < yesterday;
    d = new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)) {
    db.saveSales({ day:d, orders:0, total:0, shopCoupon:0, couponComplete:true,
      coupons:[], skus:[], searched:0, excluded:0, sourceAt:new Date(now).toISOString() });
  }

  const order = {
    orderNumber:'fixture', orderProgress:500, orderDatetime:date.toISOString(),
    totalPrice:1200, couponShopPrice:0, couponOtherPrice:0, couponAllTotalPrice:0,
    PackageModelList:[{ ItemModelList:[{ itemDetailId:1, manageNumber:'example',
      units:1, priceTaxIncl:1200, SkuModelList:[{ variantId:'sku' }] }] }],
  };
  let calls = 0;
  let canceled = false;
  const client = () => ({
    post: async (path, {body}) => {
      calls++;
      if (path.endsWith('/searchOrder/')) {
        assert.equal(body.startDatetime, yesterday + 'T00:00:00+0900');
        const activeOnly = !body.orderProgressList.includes(900);
        const ids = canceled && activeOnly ? [] : ['fixture'];
        return { PaginationResponseModel:{ totalPages:1,totalRecordsAmount:ids.length }, orderNumberList:ids };
      }
      assert.equal(path, '/es/2.0/order/getOrder/');
      return { OrderModelList:[{ ...order, orderProgress:canceled ? 900 : 500 }] };
    }
  });
  assert.deepEqual(await syncOneClosedDay(db, client, now), {status:'complete',date:yesterday});
  assert.equal(calls, 5);
  assert.equal((await syncOneClosedDay(db, client, now)).status, 'cooldown');
  db.db.prepare("UPDATE sync_log SET at=? WHERE kind='dashboard_sales_job'").run(new Date(now - 3601000).toISOString());
  assert.equal((await syncOneClosedDay(db, client, now)).status, 'current');
  assert.equal(calls, 5);
  const snapshot = await readClosedAnalyticsSnapshot(db.path, Date.now());
  assert.equal(snapshot.rows.at(-1).revenue, 1200);
  assert.equal(snapshot.rows.reduce((sum, row) => sum + row.revenue, 0), 1200);
  assert.equal(JSON.stringify(snapshot).includes('fixture'), false);
  canceled = true;
  assert.equal((await syncOneClosedDay(db, client, Date.now(), yesterday)).status, 'complete');
  const corrected = await readClosedAnalyticsSnapshot(db.path, Date.now());
  assert.equal(corrected.rows.at(-1).revenue, 0);
  assert.equal(corrected.rows.at(-1).orders, 0);
  db.db.prepare("UPDATE sync_log SET at=? WHERE kind='dashboard_sales_job'").run(new Date(now - 3601000).toISOString());
  await assert.rejects(() => syncOneClosedDay(db, () => ({
    post: async () => { throw Error('fixture outage'); }
  }), Date.now(), yesterday), /DASHBOARD_SALES_SYNC_FAILED/);
  assert.deepEqual(db.db.prepare('SELECT day,orders,total FROM shop_day WHERE day=?').get(yesterday), {day:yesterday,orders:0,total:0});
  await assert.rejects(() => readClosedAnalyticsSnapshot(db.path, Date.now()), /incomplete collection/);
  db.db.prepare("UPDATE sync_log SET at=? WHERE kind='dashboard_sales_job'").run(new Date(Date.now() - 3601000).toISOString());
  const correctionRetry = () => ({ post: async path => {
    assert.ok(path.endsWith('/searchOrder/'));
    return { PaginationResponseModel:{totalPages:1,totalRecordsAmount:0}, orderNumberList:[] };
  }});
  assert.deepEqual(await syncOneClosedDay(db, correctionRetry, Date.now(), yesterday), {status:'complete',date:yesterday});
  const recovered = await readClosedAnalyticsSnapshot(db.path, Date.now());
  assert.equal(recovered.rows.at(-1).revenue, 0);
  assert.equal(recovered.rows.at(-1).orders, 0);

}));

test('collection failure leaves the period missing and persists cooldown', () => withStore(async db => {
  const now = Date.now();
  await assert.rejects(() => syncOneClosedDay(db, () => ({
    post: async () => { throw Error('fixture failure'); }
  }), now), /DASHBOARD_SALES_SYNC_FAILED/);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM shop_day').get().n, 0);
  const notCalled = () => assert.fail('duplicate request');
  assert.equal((await syncOneClosedDay(db, notCalled, now)).status, 'cooldown');
  const retryClient = () => ({ post: async path => {
    assert.ok(path.endsWith('/searchOrder/'));
    return { PaginationResponseModel:{totalPages:1,totalRecordsAmount:0}, orderNumberList:[] };
  }});
  assert.deepEqual(await syncOneClosedDay(db, retryClient, now + 3601000), {status:'complete',date:new Date(Date.parse(new Date(now + 9*3600000).toISOString().slice(0,10))-86400000).toISOString().slice(0,10)});
  assert.equal(db.db.prepare("SELECT status FROM sync_log WHERE kind='dashboard_sales_job' ORDER BY id DESC LIMIT 1").get().status,'complete');
}));

test('completion-marker failure keeps saved row but blocks stale-success read until retry', () => withStore(async db => {
  const now = Date.now();
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const originalLog = db.log.bind(db);
  db.log = (day, kind, status) => {
    if (kind === 'dashboard_sales_job' && status === 'complete') throw Error('fixture marker failure');
    return originalLog(day, kind, status);
  };
  const emptyClient = () => ({ post: async path => {
    assert.ok(path.endsWith('/searchOrder/'));
    return { PaginationResponseModel:{totalPages:1,totalRecordsAmount:0}, orderNumberList:[] };
  }});
  await assert.rejects(() => syncOneClosedDay(db, emptyClient, now), /DASHBOARD_SALES_SYNC_FAILED/);
  assert.deepEqual(db.db.prepare('SELECT day,orders,total FROM shop_day WHERE day=?').get(yesterday), {day:yesterday,orders:0,total:0});
  assert.equal(db.db.prepare("SELECT status FROM sync_log WHERE kind='sales' ORDER BY id DESC LIMIT 1").get().status,'failed');
  await assert.rejects(() => readClosedAnalyticsSnapshot(db.path, now), /incomplete collection/);
  db.log = originalLog;
  db.db.prepare("UPDATE sync_log SET at=? WHERE kind='dashboard_sales_job'").run(new Date(now - 3601000).toISOString());
  assert.deepEqual(await syncOneClosedDay(db, emptyClient, now + 3601000), {status:'complete',date:yesterday});
  const snapshot = await readClosedAnalyticsSnapshot(db.path, now + 3601000);
  assert.equal(snapshot.rows.at(-1).orders,0);
  assert.equal(snapshot.rows.at(-1).revenue,0);
}));
