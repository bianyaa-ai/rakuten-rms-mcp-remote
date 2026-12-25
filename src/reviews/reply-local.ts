import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { manageReply, replyCommand, ReplyWorkflowError } from './reply-workflow.js';
import { withOfficialReviewSnapshot } from './snapshot.js';

// Shared by all period-specific snapshots in this worktree.
const ledger = fileURLToPath(new URL('../../data/review-replies/', import.meta.url));

async function main() {
  const [action, reviewId, ...args] = process.argv.slice(2);
  const [first, second, third, encoding = 'shift_jis'] = args;
  const countValid = action === 'draft' ? (args.length === 3 || args.length === 4) :
    args.length === (action === 'show' ? 0 : 1);
  if (!countValid) throw new ReplyWorkflowError('INVALID_REPLY_ARGUMENTS');
  const command = replyCommand.parse({ action, reviewId, ...(action === 'draft' ? {
    importedAt: first, template: second, csvPath: third, encoding,
  } : action === 'show' ? {} : {
    version: /^\d+$/.test(first) ? Number(first) : NaN,
  }) });
  const actor = userInfo().username;
  const result = ['mark-unknown', 'revoke'].includes(command.action) ? await manageReply(ledger, command, actor) :
    await withOfficialReviewSnapshot(snapshot => manageReply(ledger, command, actor, snapshot));
  console.log(JSON.stringify(result));
}

main().catch((error: unknown) => {
  const code = error instanceof ReplyWorkflowError ? error.message :
    (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'REPLY_STORAGE_BUSY' : 'LOCAL_REPLY_FAILED';
  console.error(JSON.stringify({ code }));
  process.exitCode = 1;
});
