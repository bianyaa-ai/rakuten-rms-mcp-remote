import { describe, it, expect, vi } from 'vitest';
import { operateBudget, parseBudget, type BudgetSession } from '../src/rpp/budget.js';
const shop = 'IWISS TOOLs 楽天市場店';
function session(before = 600000, after = 610000, other = ['CPC:20']) {
  return {
    read: vi.fn().mockResolvedValueOnce({ shop, budget: before, otherFields: ['CPC:20'] }).mockResolvedValueOnce({ shop, budget: after, otherFields: other }),
    submit: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined)
  } satisfies BudgetSession;
}
const change = { expectedBudget: 600000, targetBudget: 610000, ceiling: 700000 };
describe('RPP budget', () => {
  it('reads without writing', async () => { const s = session(); expect(await operateBudget(s, shop)).toMatchObject({ ok: true, budget: 600000 }); expect(s.submit).not.toHaveBeenCalled(); });
  it('changes absolute amount and reads back', async () => { const s = session(); expect(await operateBudget(s, shop, change)).toMatchObject({ ok: true, before: 600000, after: 610000 }); expect(s.submit).toHaveBeenCalledExactlyOnceWith(610000); expect(s.reload).toHaveBeenCalledOnce(); expect(s.close).toHaveBeenCalledOnce(); });
  it.each([['wrong shop', 'other', change], ['old budget', shop, {...change, expectedBudget: 590000}], ['above ceiling', shop, {...change, targetBudget: 710000}]] as const)('blocks %s', async (_, name, input) => { const s = session(); expect(await operateBudget(s, name, input)).toMatchObject({ ok: false, status: 'blocked' }); expect(s.submit).not.toHaveBeenCalled(); });
  it('does not click for same amount', async () => { const s = session(); expect(await operateBudget(s, shop, {...change, targetBudget: 600000})).toMatchObject({ ok: true, changed: false }); expect(s.submit).not.toHaveBeenCalled(); });
  it('does not report success if amount differs', async () => { const s = session(600000, 600000); expect(await operateBudget(s, shop, change)).toMatchObject({ ok: false, status: 'verification_required' }); expect(s.submit).toHaveBeenCalledOnce(); });
  it('does not report success if other fields change', async () => { const s = session(600000, 610000, ['CPC:30']); expect(await operateBudget(s, shop, change)).toMatchObject({ ok: false, status: 'verification_required' }); });
  it('does not retry ambiguous submission', async () => { const s = session(); s.submit.mockRejectedValueOnce(new Error('timeout')); expect(await operateBudget(s, shop, change)).toMatchObject({ ok: false, status: 'verification_required' }); expect(s.submit).toHaveBeenCalledOnce(); });
  it.each(['', '60万円', '1,00', '-1', '0', '1.5'])('rejects invalid amount %s', raw => expect(() => parseBudget(raw)).toThrow());
  it('parses formatted yen', () => expect(parseBudget('６００，０００')).toBe(600000));
  it('parses live yen suffix', () => expect(parseBudget('60,000 円')).toBe(60000));
});
