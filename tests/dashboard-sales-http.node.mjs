import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';

test('Express separates MCP and sales credentials on loopback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sales-http-'));
  const key = () => 'nds1_' + randomBytes(32).toString('base64url');
  const sales = key(), mcp = key();
  const env = {
    RMS_MCP_API_KEY: mcp, RMS_MCP_OAUTH_STORE_PATH: join(dir, 'oauth.json'),
    DASHBOARD_SALES_ENABLED: 'true', DASHBOARD_SALES_DEFINITION_ID: 'fixture-v1',
    DASHBOARD_SALES_SNAPSHOT_PATH: join(dir, 'missing.json'),
    DASHBOARD_SALES_TOKEN_SHA256: createHash('sha256').update(sales).digest('hex')
  };
  const before = { ...process.env };
  let server;
  try {
    Object.assign(process.env, env);
    const { buildApp } = await import('../dist/app.js');
    server = buildApp().listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
    async function status(path, token) {
      const res = await fetch('http://127.0.0.1:' + server.address().port + path, {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(5000)
      });
      await res.body?.cancel();
      return res.status;
    }
    assert.equal(await status('/dashboard/sales', mcp), 401);
    assert.equal(await status('/dashboard/sales', sales), 503); // authorized, missing file
    assert.equal(await status('/mcp', sales), 401);
    assert.equal(await status('/mcp/', sales), 401);
  } finally {
    server?.close();
    for (const name of Object.keys(env)) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
    await rm(dir, { recursive: true, force: true });
  }
});
