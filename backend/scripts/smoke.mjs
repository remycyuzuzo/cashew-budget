// Run after npm run build. This only starts a loopback server for the built app.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import next from 'next';

const app = next({ dev: false, hostname: '127.0.0.1' });
const server = createServer(app.getRequestHandler());
try {
  await app.prepare();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const health = await fetch(base + '/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.match(health.headers.get('cache-control'), /no-store/);
  assert.equal((await fetch(base + '/api/health', { method: 'POST' })).status, 405);
  console.log('Production smoke passed on loopback. GET 200, no-store, POST 405.');
  if (process.env.SMOKE_EMAIL && process.env.SMOKE_PASSWORD) {
    const origin = process.env.BETTER_AUTH_URL;
    const browserOrigin = new URL(origin);
    assert.ok(browserOrigin.origin === origin && browserOrigin.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(browserOrigin.hostname));
    const target = new URL(process.env.DATABASE_URL);
    assert.ok(['localhost', '127.0.0.1'].includes(target.hostname) && target.pathname === '/cashew_test');
    const headers = { origin, 'Content-Type': 'application/json' };
    const body = JSON.stringify({
      email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD, rememberMe: true,
    });
    const me = base + '/api/v1/me';
    assert.equal((await fetch(me)).status, 401);
    const login = await fetch(base + '/api/auth/sign-in/email', { method: 'POST', headers, body });
    assert.equal(login.status, 200);
    const response = await login.json();
    assert.ok(response.success && !response.token);
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    assert.ok(cookie.length > 0);
    const signedIn = await fetch(me, { headers: { cookie } });
    assert.equal(signedIn.status, 200);
    assert.equal((await signedIn.json()).email, process.env.SMOKE_EMAIL);
    const api = base + '/api/v1/';
    const read = async path => {
      const response = await fetch(api + path, { headers: { cookie } });
      assert.equal(response.status, 200, path + ' returned ' + response.status);
      return response.json();
    };
    const initial = await read('bootstrap');
    assert.equal(initial.wallets.length, 1);
    assert.equal(initial.categories.length, 2);
    assert.deepEqual(await read('bootstrap'), initial);
    const write = async (path, method, payload, expected) => {
      const response = await fetch(api + path, {
        method, headers: { ...headers, cookie }, body: JSON.stringify(payload),
      });
      assert.equal(response.status, expected, method + ' ' + path + ' returned ' + response.status);
      return response.json();
    };
    const create = record => ({ operation_id: randomUUID(), record });
    const wallet = await write('wallets', 'POST', create({ name: 'MoMo', currency: 'RWF' }), 201);
    const category = await write('categories', 'POST', create({ name: 'Food', income: false }), 201);
    const draft = create({
      wallet_id: wallet.id, category_id: category.id, currency: 'RWF', amount: '-1000',
      title: 'Sample Shop', occurred_at: '2026-12-10T17:19:31+02:00', income: false,
    });
    const saved = await write('transactions', 'POST', draft, 201);
    assert.deepEqual(await write('transactions', 'POST', draft, 201), saved);
    const list = await fetch(api + 'transactions', { headers: { cookie } });
    assert.deepEqual(await list.json(), [saved.record]);
    const snapshot = await read('bootstrap');
    assert.deepEqual(snapshot.transactions, [saved.record]);
    const path = 'transactions/' + saved.id;
    const updated = await write(path, 'PATCH', { ...create({ note: 'Edited' }), expected_version: '1' }, 200);
    assert.equal(updated.record.note, 'Edited');
    assert.equal(updated.record.amount, '-1000');
    await write(path, 'PATCH', { ...create({ note: 'Stale' }), expected_version: '1' }, 409);
    await write(path, 'DELETE', { operation_id: randomUUID(), expected_version: '2' }, 200);
    assert.equal((await fetch(api + path, { headers: { cookie } })).status, 404);
    const firstPage = await read('changes?after=' + snapshot.cursor + '&limit=1');
    assert.equal(firstPage.has_more, true);
    assert.deepEqual(firstPage.changes, [updated]);
    const lastPage = await read('changes?after=' + firstPage.cursor);
    assert.equal(lastPage.changes[0].op, 'delete');
    assert.equal(lastPage.has_more, false);
    assert.equal((await read('bootstrap')).cursor, lastPage.cursor);
    console.log('Initial download and two change pages converge after deletion.');
    console.log('Created wallet, category and RWF expense. Verified replay, read, edit, conflict and deletion.');
    const logout = await fetch(base + '/api/auth/sign-out', {
      method: 'POST', headers: { ...headers, cookie }, body: '{}',
    });
    assert.equal(logout.status, 200);
    assert.equal((await fetch(me, { headers: { cookie } })).status, 401);
    console.log('Cookie sign-in, identity, sign-out and immediate revocation passed.');
  }
} finally {
  server.close();
  await app.close();
}
