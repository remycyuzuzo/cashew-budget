// Run once on either side of restarting the local stack. Both phases sign in
// with fresh cookie jars. Only the synthetic wallet for this run is modified.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const phase = process.argv[2];
const origin = new URL(process.env.CASHEW_QA_ORIGIN);
const run = process.env.CASHEW_QA_RUN;
assert.ok(['before-restart', 'after-restart'].includes(phase));
assert.ok(origin.origin === process.env.CASHEW_QA_ORIGIN && origin.protocol === 'http:' &&
  ['127.0.0.1', 'localhost'].includes(origin.hostname));
assert.match(run ?? '', /^[a-f0-9-]{36}$/i);
const walletName = 'Recovery QA ' + run;

async function login(email, password) {
  assert.match(email ?? '', /^[^@\s]+@example\.invalid$/);
  assert.ok(password, 'Supply the disposable fixture password');
  let cookie = '';
  let owner;
  async function request(method, path, body, status = 200, expectedOwner = owner) {
    const headers = { origin: origin.origin, cookie };
    if (expectedOwner) headers['X-Cashew-Account'] = expectedOwner;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(new URL('/api/' + path, origin), {
      method, headers, redirect: 'error', body: JSON.stringify(body),
    });
    assert.equal(response.status, status, method + ' ' + path);
    if (path === 'auth/sign-in/email') {
      cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
      assert.ok(cookie, 'Missing session cookie');
    }
    return response.json();
  }
  await request('POST', 'auth/sign-in/email', { email, password, rememberMe: true });
  const identity = await request('GET', 'v1/me');
  assert.equal(identity.email, email);
  owner = identity.id;
  return { owner, request, snapshot: () => request('GET', 'v1/bootstrap'),
    logout: () => request('POST', 'auth/sign-out', {}) };
}

const a = await login(process.env.CASHEW_QA_EMAIL_A, process.env.CASHEW_QA_PASSWORD_A);
try {
  const b = await login(process.env.CASHEW_QA_EMAIL_B, process.env.CASHEW_QA_PASSWORD_B);
  try {
    assert.notEqual(a.owner, b.owner);
    await b.request('GET', 'v1/bootstrap', undefined, 401, a.owner);
    const initial = await a.snapshot();
    const create = record => ({ operation_id: randomUUID(), record });
    let wallet = initial.wallets.find(w => w.name === walletName);
    if (phase === 'before-restart') {
      assert.ok(!wallet, 'Use a fresh run ID for a new recovery check');
      const change = await a.request('POST', 'v1/wallets', create({ name: walletName, currency: 'RWF' }), 201);
      wallet = change.record;
      const category = initial.categories.find(c => !c.income);
      assert.ok(category, 'Provide an expense category for the fixture');
      const draft = create({ title: 'Recovery expense', amount: '-1000', currency: 'RWF', income: false,
        wallet_id: wallet.id, category_id: category.id, occurred_at: '2026-12-10T15:19:31Z' });
      const original = await a.request('POST', 'v1/transactions', draft, 201);
      assert.deepEqual(await a.request('POST', 'v1/transactions', draft, 201), original);
    }
    assert.ok(wallet, 'The QA wallet must survive restart');
    const entries = (await a.snapshot()).transactions.filter(t => t.wallet_id === wallet.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].amount, '-1000');
    assert.equal(entries[0].paid, true);
    const path = 'v1/transactions/' + entries[0].id;
    await b.request('GET', path, undefined, 404);
    assert.ok(!(await b.snapshot()).wallets.some(w => w.id === wallet.id));
    if (phase === 'after-restart') {
      const expected_version = entries[0].version;
      const update = await a.request('PATCH', path, { ...create({ amount: '-1250' }), expected_version });
      await a.request('PATCH', path, { ...create({ amount: '-2000' }), expected_version }, 409);
      assert.equal((await a.request('GET', path)).amount, '-1250');
      await a.request('DELETE', path, { operation_id: randomUUID(), expected_version: update.version });
      assert.ok(!(await a.snapshot()).transactions.some(t => t.wallet_id === wallet.id));
      await a.request('DELETE', 'v1/wallets/' + wallet.id, { operation_id: randomUUID(), expected_version: wallet.version });
    }
    console.log(phase + ' passed with two independent sessions.');
  } finally { await b.logout(); }
} finally { await a.logout(); }
