import type { ReviewRow } from './model.js';

// Count only visible controls inside the verified review detail. The adapter
// supplies presence of published text and date without returning either value.
interface PublicReplyEvidence {
  reviewBodies: number;
  composer: readonly [input: number, post: number, generate: number];
  published: readonly [heading: number, text: number, date: number, edit: number, remove: number];
  hasPublishedTextAndDate: boolean;
}

export function classifyPublicReply(evidence: PublicReplyEvidence): ReviewRow['replyStatus'] {
  const { reviewBodies, composer, published, hasPublishedTextAndDate } = evidence;
  if (reviewBodies === 1 && composer.every(count => count === 1) && published.every(count => count === 0)) {
    return 'unreplied';
  }
  if (published.every(count => count === 1) && hasPublishedTextAndDate && composer.every(count => count === 0)) {
    return 'replied';
  }
  return 'unknown';
}
