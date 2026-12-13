import test from 'node:test';
import assert from 'node:assert/strict';
import { GET } from '../src/app/api/health/route';
import { requireConfig } from '../src/config';

test('liveness does not require configuration or a database', async () => {
  const response = GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('server configuration fails closed without leaking input', () => {
  assert.throws(() => requireConfig({ NODE_ENV: 'production' }), /DATABASE_URL.*BETTER_AUTH_SECRET/);
  const env = {
    NODE_ENV: 'test' as const,
    DATABASE_URL: 'postgresql://localhost/cashew_test',
    BETTER_AUTH_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
  };
  assert.equal(requireConfig(env).DATABASE_URL, env.DATABASE_URL);
  assert.throws(() => requireConfig({ ...env, BETTER_AUTH_URL: 'http://example.com' }), /HTTPS/);
  assert.throws(() => requireConfig({ ...env, DATABASE_URL: 'private-input' }),
    { message: 'Invalid server configuration: DATABASE_URL' });
});
