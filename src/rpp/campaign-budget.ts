import type { Page, Locator } from 'playwright-core';
import { parseBudget, type BudgetSession, type BudgetView } from './budget.js';
const URL = 'https://ad.rms.rakuten.co.jp/rpp/campaigns';
async function only(x: Locator) {
  if (await x.count() !== 1 || !await x.isVisible()) throw new Error('画面不一致');
  return x;
}
/** Use an operator-opened campaign tab, never transfer its authentication state. */
export function campaignBudgetSession(page: Page, shop: string, campaignId: string): BudgetSession {
  if (!/^\d+$/.test(campaignId)) throw new Error('Invalid campaign ID');
  const row = () => page.getByRole('row').filter({has: page.getByRole('cell', {name: campaignId, exact:true})});
  const field = async () => {
    if (page.url() !== URL) throw new Error('Wrong page');
    await only(page.getByRole('button', {name: shop + '様', exact:true}));
    const r = await only(row());
    const table = await only(page.getByRole('table').filter({has: r}));
    const header = await only(table.getByRole('columnheader',{name:'継続月予算',exact:true}));
    const index = await header.evaluate(e => (e as HTMLTableCellElement).cellIndex);
    const status = await only(r.locator('input[id="sw'+campaignId+'status"]'));
    if (!await status.isChecked()) throw new Error('Campaign inactive');
    const f = await only(r.getByRole('cell').nth(index).getByRole('textbox'));
    if (!await f.isEditable()) throw new Error('Not editable');
    return f;
  };
  let last: BudgetView | undefined;
  const read = async () => {
    const f = await field();
    const handle = await f.elementHandle();
    try {
      const otherFields = await page.locator('table tbody input').evaluateAll((els, selected) => els.filter(e => e !== selected).map(e => {
        const i = e as HTMLInputElement;
        return JSON.stringify([i.id,i.type,i.value,i.checked]);
      }), handle);
      return last = {shop, budget:parseBudget(await f.inputValue()), otherFields};
    } finally { await handle.dispose(); }
  };
  return {read, close:async()=>{}, reload:async()=>{await page.reload({waitUntil:'domcontentloaded'}); await row().waitFor({state:'visible'});}, submit:async target=>{
    const expected = last;
    if (!expected || JSON.stringify(await read()) !== JSON.stringify(expected)) throw new Error('Changed screen');
    const f = await field();
    await f.click();
    // The live UI explicitly instructs Enter after editing; stop if that instruction is absent.
    await only(row().getByText('入力後Enterキーを押してください。',{exact:true}));
    await f.fill(String(target));
    if (parseBudget(await f.inputValue()) !== target) throw new Error('Input mismatch');
    await f.press('Enter');
    // Do not accept any unseen follow-up confirmation automatically.
    await page.waitForTimeout(1500);
  }};
}
