import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = path => readFile(new URL('../src/' + path, import.meta.url), 'utf8');
const [route, reader, sync, cli] = await Promise.all([
  read('dashboard-sales.ts'),
  read('dashboard-sales-analytics.ts'),
  read('dashboard-sales-sync.ts'),
  read('dashboard-sales-sync-cli.ts')
]);
test('dashboard sales route is GET-only, no-store, and isolated from MCP credentials', () => {
  assert.match(route, /Cache-Control/);
  assert.match(route, /method_not_allowed/);
  for (const key of ['RMS_MCP_API_KEY','RMS_SERVICE_SECRET','RMS_LICENSE_KEY','RMS_MCP_OAUTH_PASSCODE','POINT_BRIDGE_TOKEN','RPP_BUDGET_BRIDGE_TOKEN','RPP_SNAPSHOT_INGEST_TOKEN']) assert.ok(route.includes(key), key);
  assert.match(route, /timingSafeEqual/);
});
test('analytics reader is strictly read-only and rejects incomplete sync states', () => {
  assert.match(reader, /new DatabaseSync\(path, \{ readOnly: true \}\)/);
  assert.match(reader, /PRAGMA query_only=ON/);
  assert.match(reader, /r\.status !== 'complete'/);
  assert.match(reader, /r\.job_status !== 'complete'/);
});
test('sync completion is recorded only after the sales transaction', () => {
  const saved = sync.indexOf('store.saveSales(sales)');
  const completed = sync.indexOf("store.log(date, 'dashboard_sales_job', 'complete')");
  assert.ok(saved >= 0 && completed > saved);
  assert.ok(sync.indexOf("store.log(date, 'dashboard_sales_job', 'started')") < sync.indexOf('collectDay(client()'));
  assert.match(sync, /store\.log\(date, 'sales', 'failed'\)/);
});
test('unfinished jobs are retried and the interval remains at least one hour', () => {
  assert.match(sync, /minimumInterval = 60 \* 60 \* 1000/);
  assert.match(sync, /status !== 'complete'/);
  assert.match(sync, /correctionDate \?\? unfinished \?\? missing/);
});
test('sync CLI remains disabled by default and targets the fixed analytics database', () => {
  assert.match(cli, /DASHBOARD_SALES_SYNC_ENABLED !== 'true'/);
  assert.match(cli, /DASHBOARD_SALES_ANALYTICS_DB_PATH !== path/);
  assert.match(cli, /const path = dir \+ '\/rakuten\.sqlite'/);
});
