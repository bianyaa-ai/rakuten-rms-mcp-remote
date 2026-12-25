import { chromium } from 'playwright-core';
import { sanitizeReviewBody } from './body.js';
import { makeSnapshot, reviewLimit, reviewRow, reviewShop } from './model.js';

// This contract belongs exclusively to our synthetic HTML. It is not an RMS
// selector map. No navigation, URLs, credential inputs, or posting operations.
export async function readMockReviews(html: string) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({
      offline: true,
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 3000 });
    if (page.url() !== 'about:blank') throw new Error('Unexpected mock page navigation');
    const layout = page.locator('main[data-review-fixture="v1"]');
    if (await layout.count() !== 1) throw new Error('Mock page structure changed');
    if (await layout.getAttribute('data-auth') !== 'signed-in') throw new Error('Mock authentication expired');
    if (await layout.getAttribute('data-shop') !== reviewShop) throw new Error('Mock review shop mismatch');
    if (await layout.getAttribute('data-result') !== 'complete') throw new Error('Mock review read failed');

    const result = await layout.locator('article').evaluateAll((elements, limit) => {
      if (elements.length > limit) throw new Error('Mock review read limit exceeded');
      return elements.map(element => {
        const visible = (selector: string, label?: string) => [...element.querySelectorAll(selector)].filter(node =>
          node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
          (label === undefined || node.textContent?.trim() === label));
        const reviewBodies = visible('[data-review-body]');
        const composer = [visible('[data-reply-input]'), visible('button', 'コメントする'),
          visible('button', 'AIでコメントを生成')];
        const commentTexts = visible('[data-published-comment-text]');
        const commentDates = visible('[data-published-comment-date]');
        const published = [visible('[data-published-comment-heading]', 'お店からのコメント'), commentTexts, commentDates,
          visible('[data-published-comment-action]', '編集'), visible('[data-published-comment-action]', '削除')];
        const unreplied = reviewBodies.length === 1 && composer.every(matches => matches.length === 1) &&
          published.every(matches => matches.length === 0);
        const replied = published.every(matches => matches.length === 1) &&
          Boolean(commentTexts[0]?.textContent?.trim() && commentDates[0]?.textContent?.trim()) &&
          composer.every(matches => matches.length === 0);
        return {
          reviewId: element.getAttribute('data-review-id'),
          kind: element.getAttribute('data-kind'),
          rating: Number(element.getAttribute('data-rating')),
          postedAt: element.getAttribute('data-posted-at'),
          replyStatus: unreplied ? 'unreplied' : replied ? 'replied' : 'unknown',
          bodyText: reviewBodies.length === 1 ? (reviewBodies[0].textContent ?? '') : '',
        };
      });
    }, reviewLimit);
    return makeSnapshot('mock_html', result.map(({ bodyText, ...row }) =>
      reviewRow.parse({ ...row, body: sanitizeReviewBody(bodyText) })));
  } finally {
    await browser.close();
  }
}
