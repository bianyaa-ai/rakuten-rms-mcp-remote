import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rkarteSnapshot } from '../dist/dashboard-sales-rkarte-cli.js';
import { publishDashboardSalesAggregate, validateAggregate } from '../dist/dashboard-sales.js';
import { RKARTE_DEFINITION } from '../dist/dashboard-sales-analytics.js';

const now = Date.parse('2026-12-24T14:00:00+09:00');
const captured = '2026-12-24T03:00:00Z';
const last = Date.parse('2026-12-23');
const dates = Array.from({length:60}, (_, n) => new Date(last - (59 - n)*86400000).toISOString().slice(0,10));
const header = '日付,売上金額,売上件数,クーポン値引額（楽天）';
const lines = dates.map(d => d + ',"1,210",2,10');
const csv = (rows = lines, title = header) => Buffer.from('\uFEFF' + [title,...rows].join('\r\n') + '\r\n');
const snapshot = (rows, time = captured) => rkarteSnapshot(csv(rows), time, now);

test('projects only official sales and counts and serves the closed current month', () => {
  const raw = snapshot();
  assert.equal(raw.rows.length,60);
  assert.deepEqual(raw.rows.at(-1),{date:'2026-12-23',revenue:1210,orders:2,sourceAt:captured});
  const visible = validateAggregate(raw, RKARTE_DEFINITION, now);
  assert.equal(visible.rows.length,23);
  assert.equal(visible.rows[0].date,'2026-12-01');
  assert.equal(visible.definitionId,RKARTE_DEFINITION);
});

test('rejects gaps, duplicates, blanks and identity columns; preserves explicit zero', () => {
  assert.throws(() => snapshot(lines.slice(1)), /incomplete/);
  assert.throws(() => snapshot([...lines.slice(0,-1),lines[0]]), /duplicate/);
  assert.throws(() => snapshot([...lines.slice(0,-1),'2026-12-23,,0,0']), /missing/);
  assert.throws(() => rkarteSnapshot(csv(lines, header + ',購入者名'), captured, now), /header/);
  const result = snapshot([...lines.slice(0,-1),'2026-12-23,0,0,0']);
  assert.equal(result.rows.at(-1).revenue, 0);
});

test('past corrections replace the snapshot; older or invalid input preserves the good file', async () => {
  const root = await mkdtemp(join(tmpdir(),'rkarte-'));
  try {
    const filename = join(root,'sales.json');
    const first = snapshot();
    await publishDashboardSalesAggregate(first,filename,RKARTE_DEFINITION,now);
    const correction = snapshot([dates[0]+',0,0,0',...lines.slice(1)],'2026-12-24T04:00:00Z');
    await publishDashboardSalesAggregate(correction,filename,RKARTE_DEFINITION,now);
    const stored = await readFile(filename,'utf8');
    assert.equal(JSON.parse(stored).rows[0].revenue,0);
    await assert.rejects(publishDashboardSalesAggregate(first,filename,RKARTE_DEFINITION,now),/not newer/);
    await assert.rejects(publishDashboardSalesAggregate({...correction,rows:[]},filename,RKARTE_DEFINITION,now),/incomplete/);
    assert.equal(await readFile(filename,'utf8'),stored);
  } finally { await rm(root,{recursive:true,force:true}); }
});
