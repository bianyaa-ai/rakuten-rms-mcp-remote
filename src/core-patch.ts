import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * rakuten-rms-mcp is pinned to one upstream commit and patched with
 * patch-package (patches/rakuten-rms-mcp+0.1.0.patch) so that its HTTP client
 * never retries writes. If the patch was not applied (for example the install
 * ran with --ignore-scripts), the unpatched client would retry writes up to 5
 * times, so the host refuses to start instead of running unsafely.
 */
export const RETRY_PATCH_MARKER = 'rakuten-rms-mcp-remote/read-only-retry-v1';

export function installedClientPath(): string {
  const require = createRequire(import.meta.url);
  const pkgJson = require.resolve('rakuten-rms-mcp/package.json');
  return path.join(path.dirname(pkgJson), 'dist', 'client', 'rms-client.js');
}

export function assertRetryPatchApplied(file: string = installedClientPath()): void {
  const source = readFileSync(file, 'utf8');
  if (!source.includes(RETRY_PATCH_MARKER)) {
    throw new Error(
      'rakuten-rms-mcp is missing the read-only-retry patch (patches/rakuten-rms-mcp+0.1.0.patch). ' +
        'Run "npx patch-package" (it runs automatically on npm install/ci) before starting; ' +
        'refusing to start because the unpatched client retries write requests.',
    );
  }
}

let verified = false;
/** Checked once per process, before the first MCP server is built. */
export function ensureRetryPatchApplied(): void {
  if (verified) return;
  assertRetryPatchApplied();
  verified = true;
}
