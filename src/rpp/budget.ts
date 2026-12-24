import { requestBudgetWorker } from './budget-bridge.js';
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { chromium, type Page, type Locator } from 'playwright-core';

const URL = 'https://ad.rms.rakuten.co.jp/rpp/campaigns';
const amount = z.number().int().positive().max(100_000_000);
export interface BudgetView { shop: string; budget: number; otherFields: string[] }
export interface BudgetSession {
  read(): Promise<BudgetView>;
  submit(target: number): Promise<void>;
  reload(): Promise<void>;
  close(): Promise<void>;
}
export function parseBudget(raw: string): number {
  const s = raw.normalize('NFKC').trim().replace(/\s*円$/, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)) throw new Error('予算金額を特定できません');
  return amount.parse(Number(s.replace(/,/g, '')));
}
export async function operateBudget(session: BudgetSession, shop: string, change?: { expectedBudget: number; targetBudget: number; ceiling: number }) {
  let submitted = false;
  try {
    const before = await session.read();
    if (before.shop !== shop) throw new Error('店舗不一致');
    if (!change) return { ok: true, shop, budget: before.budget };
    if (before.budget !== change.expectedBudget) throw new Error('現在予算が指定した変更前金額と異なります');
    if (change.targetBudget > change.ceiling) throw new Error('設定上限を超えています');
    if (before.budget === change.targetBudget) return { ok: true, shop, before: before.budget, after: before.budget, changed: false };
    submitted = true;
    await session.submit(change.targetBudget);
    await session.reload();
    const after = await session.read();
    if (after.shop !== shop || after.budget !== change.targetBudget ||
        JSON.stringify(before.otherFields) !== JSON.stringify(after.otherFields))
      return { ok: false, status: 'verification_required', message: '反映または他設定の不変を確認できません。再実行せず管理画面を確認してください。' };
    return { ok: true, shop, before: before.budget, after: after.budget, changed: true };
  } catch {
    return { ok: false, status: submitted ? 'verification_required' : 'blocked', message: submitted ? '反映不明。再実行せず管理画面を確認してください。' : '店舗・予算・認証・画面・上限の確認に失敗しました。変更していません。' };
  } finally { await session.close().catch(() => {}); }
}
async function unique(locator: Locator): Promise<Locator> {
  if (await locator.count() !== 1 || !await locator.isVisible() || !await locator.isEnabled()) throw new Error('画面要素不一致');
  return locator;
}
export async function openBudgetSession(env: NodeJS.ProcessEnv): Promise<BudgetSession> {
  const shop = env.RPP_BUDGET_SHOP;
  const state = env.RPP_BUDGET_STORAGE_STATE_PATH;
  const label = env.RPP_BUDGET_INPUT_LABEL;
  const button = env.RPP_BUDGET_SAVE_LABEL;
  if (env.RPP_BUDGET_ENABLED !== '1' || !shop || !state || !label || !button) throw new Error('未設定');
  const browser = await chromium.launch({ executablePath: env.RPP_BUDGET_CHROMIUM_PATH || '/usr/bin/chromium', headless: true });
  try {
    const context = await browser.newContext({ storageState: state, acceptDownloads: false });
    const page: Page = await context.newPage();
    return await createBudgetPageSession(page, shop, label, button, () => browser.close());
  } catch (e) { await browser.close(); throw e; }
}
export async function createBudgetPageSession(page: Page, shop: string, label: string, button: string, close: () => Promise<void>): Promise<BudgetSession> {
    page.setDefaultTimeout(10000);
    page.on('dialog', d => void d.dismiss());
    const open = async () => { await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 20000 }); };
    const guard = async () => {
      if (page.url() !== URL && page.url() !== URL + '/') throw new Error('認証または画面不一致');
      await unique(page.getByText(shop, { exact: true }));
    };
    const input = () => page.getByLabel(label, { exact: true });
    let lastRead: BudgetView | undefined;
    const read = async (): Promise<BudgetView> => {
      await guard();
      const field = await unique(input());
      const handle = await field.elementHandle();
      const otherFields = await page.locator('input:not([type=hidden]):not([type=password]), select, textarea').evaluateAll((elements, selected) =>
        elements.filter(e => e !== selected && (e as HTMLElement).getClientRects().length > 0).map(e => {
          const f = e as HTMLInputElement;
          return JSON.stringify([f.name, f.type, f.value, ['radio','checkbox'].includes(f.type) ? f.checked : null]);
        }), handle);
      return lastRead = { shop, budget: parseBudget(await field.inputValue()), otherFields };
    };
    await open();
    return { read, reload: open, close, submit: async target => {
      const expected = lastRead;
      if (!expected || JSON.stringify(await read()) !== JSON.stringify(expected)) throw new Error('画面の変更を検知');
      const field = await unique(input());
      const save = await unique(page.getByRole('button', { name: button, exact: true }));
      if (!await field.isEditable()) throw new Error('編集不可');
      await field.fill(String(target));
      if (parseBudget(await field.inputValue()) !== target) throw new Error('入力不一致');
      await guard();
      await save.click({ timeout: 10000 });
      // A second confirmation/dialog is deliberately not automatically accepted.
      await page.waitForTimeout(1500);
    }};
}
let busy = false;
let observation: { shop: string; yen: number; observedAt: string } | null = null;

export function observedMonthlyBudget(shop: string, now = new Date()) {
  if (!observation || observation.shop !== shop) return null;
  const observed = Date.parse(observation.observedAt);
  const age = now.getTime() - observed;
  const jstMonth = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 7);
  if (age < 0 || age > 24 * 3_600_000 || jstMonth(observed) !== jstMonth(now.getTime())) return null;
  return observation;
}
export function registerBudgetTools(server: McpServer) {
  const run = async (change?: { expectedBudget: number; targetBudget: number; confirmUpdate: boolean }) => {
    const result = (value: { ok: boolean; [key: string]: unknown }) => ({ ...(value.ok ? {} : { isError: true as const }), content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
    const env = process.env;
    const ceiling = Number(env.RPP_BUDGET_MAX_YEN);
    if (busy || env.RPP_BUDGET_ENABLED !== '1' || !env.RPP_BUDGET_SHOP ||
        (change && (!change.confirmUpdate || !amount.safeParse(ceiling).success || change.targetBudget > ceiling)))
      return result({ ok: false, message: '未有効化・実行中・承認不足・上限超過のため実行しません' });
    busy = true;
    try {
      const command = change ? { ...change, ceiling } : undefined;
      const value = env.RPP_BUDGET_BRIDGE_TOKEN ? await requestBudgetWorker(command) :
        await operateBudget(await openBudgetSession(env), env.RPP_BUDGET_SHOP, command);
      if (!change && value.ok && value.shop === env.RPP_BUDGET_SHOP &&
          "budget" in value && typeof value.budget === 'number' && amount.safeParse(value.budget).success) {
        observation = { shop: value.shop, yen: value.budget, observedAt: new Date().toISOString() };
      }
      return result(value);
    } catch { return result({ ok: false, message: 'ブラウザ認証または設定を確認してください。予算変更は実行していません。' }); }
    finally { busy = false; }
  };
  server.registerTool('rms_get_rpp_budget', { description: 'RPPの現在の月予算（円）を認証済み管理画面で確認。読み取り専用。', inputSchema: z.strictObject({}), annotations: { readOnlyHint: true, openWorldHint: true } }, async () => run());
  server.registerTool('rms_set_rpp_budget', { description: '承認済みのRPP月予算を絶対額で変更。変更前金額を取得し、明示承認後に実行。変更後に再取得。CPC・除外は変更しない。', inputSchema: z.strictObject({ expectedBudget: amount, targetBudget: amount, confirmUpdate: z.literal(true) }), annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } }, async args => run(args));
}
