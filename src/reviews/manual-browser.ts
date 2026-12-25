import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows is required');

  // Disable Playwright diagnostics in this standalone process before loading it.
  delete process.env.DEBUG;
  delete process.env.PWDEBUG;
  const { chromium } = await import('playwright-core');

  // Chrome gets a fresh temporary profile. The operator signs in through a
  // non-persistent context, and the session is never exported.
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: false,
    args: ['--disable-sync'],
  });
  const closed = new Promise<void>(resolve => browser.once('disconnected', () => resolve()));
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const context = await browser.newContext({ acceptDownloads: false });
    await context.newPage();
    terminal.once('SIGINT', () => terminal.close());
    const finished = once(terminal, 'close');
    console.log('レビュー専用のChromeを空白ページで起動しました。');
    console.log('担当者が必要に応じて https://glogin.rms.rakuten.co.jp/ を開き、Chromeのログイン画面で手動認証してください。');
    await Promise.race([closed, finished, terminal.question('Enterでブラウザーを終了します。 ')]);
  } finally {
    terminal.close();
    await browser.close();
  }
}

main().catch(() => {
  console.error('レビュー専用ブラウザーを停止しました。WindowsのChromeと端末の実行環境を確認してください。');
  process.exitCode = 1;
});
