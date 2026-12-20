import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, readConfig } from '../src/server.js';

test('readConfig falls back to port 3000', () => {
  assert.deepEqual(readConfig({}), { port: 3000 });
});

test('readConfig reads PORT', () => {
  assert.deepEqual(readConfig({ PORT: '8080' }), { port: 8080 });
});

test('healthz answers ok', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
