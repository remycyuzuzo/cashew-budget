// A phone submits a payment SMS while no Cashew window is open. The expense must
// appear once, survive a category correction, and ignore every replay.
// A local stack has no queue, so each publish fails. That is the simulated outage.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { account, chrome, openProfile, origin, passed, total } from './browser.mjs';

const env = process.env;
const api = new URL(env.CASHEW_QA_API_ORIGIN).origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(api).hostname), 'Use a loopback API origin');
assert.ok(env.CASHEW_QA_CRON_SECRET, 'Supply the CRON_SECRET of the local API');
const user = account('A');
const source = 'MoMo';
let cookie = '';

async function call(base, method, path, { body, ...headers } = {}, status = 200) {
  const response = await fetch(base + '/api/' + path, {
    method, redirect: 'error', body: body && JSON.stringify(body),
    headers: { ...(body && { 'content-type': 'application/json' }), ...headers },
  });
  assert.equal(response.status, status, method + ' ' + path);
  if (path === 'auth/sign-in/email') {
    cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  }
  return response.json();
}
const budget = (method, path, body, status) => call(origin, method, path, { body, cookie, origin }, status);
// Unlike opening the app, reading this list does not process waiting messages.
const expenses = () => budget('GET', 'v1/transactions');
const recover = () => call(api, 'GET', 'cron/recover', { authorization: 'Bearer ' + env.CASHEW_QA_CRON_SECRET });

await budget('POST', 'auth/sign-in/email', { ...user, rememberMe: false });
const { categories } = await budget('GET', 'v1/bootstrap');
assert.deepEqual(await expenses(), [], 'Use a fresh disposable account');
const uncategorized = categories.find(c => !c.income && c.name === 'Uncategorized').id;
const groceries = (await budget('POST', 'v1/categories',
  { operation_id: randomUUID(), record: { name: 'Groceries', income: false } }, 201)).record.id;
const { device, token } = await budget('POST', 'v1/devices',
  { name: 'Simulated Shortcut', source, wallet_id: '0', expires_in_days: 1 }, 201);

const submit = (body, status = 202) => call(api, 'POST', 'v1/sms', { body, authorization: 'Bearer ' + token }, status);
const payment = (reference, amount, balance) => ({
  delivery_id: randomUUID(), sender: source, received_at: '2026-12-10T17:20:00+02:00',
  message: `TxId:${reference}*S*Your payment of ${amount} RWF to Sample Shop 1234567 was completed at ` +
    `2026-12-10 17:19:31. Balance: ${balance} RWF. Fee 0 RWF.*EN#`,
});
const run = Date.now();
let browser;
try {
  // Sign in once, then close the whole browser and keep its profile.
  browser = await openProfile('phone-owner', env.CASHEW_QA_BROWSER_1 || chrome);
  await browser.open();
  await browser.signIn(user, true);
  await browser.see(total('0'));
  const profile = await browser.close(true);
  browser = null;

  const first = payment('QA' + run + 'A', '1,000', '6,327');
  const receipt = await submit(first);
  assert.deepEqual((await budget('GET', 'v1/receipts')).map(r => [r.id, r.state]), [[receipt.receipt_id, 'accepted']]);
  assert.deepEqual(await expenses(), []);
  passed('With the app closed and the queue down, the message is stored and nothing is lost');

  assert.equal((await recover()).recovered, 1);
  const [posted, ...extra] = await expenses();
  assert.equal(extra.length, 0);
  assert.deepEqual(
    [posted.amount, posted.currency, posted.income, posted.paid, posted.fee, posted.source, posted.wallet_id,
      posted.category_id, posted.needs_review, new Date(posted.occurred_at).toISOString()],
    ['-1000', 'RWF', false, true, '0', 'sms', '0', uncategorized, true, '2026-12-10T15:19:31.000Z']);
  passed('Scheduled recovery posts one -1,000 RWF expense with zero fee and the right UTC time');

  browser = await openProfile('phone-owner', env.CASHEW_QA_BROWSER_1 || chrome, profile);
  await browser.open();
  await browser.see(total('-1,000'));
  await browser.see('Needs review (1)');
  passed('Reopening the browser shows the expense without signing in again');
  await browser.click(posted.title);
  await browser.see('Edit transaction');
  await browser.click('Category');
  await browser.click('Groceries');
  await browser.click('Save this payment only');
  await browser.see('Needs review (0)');
  const [corrected] = await expenses();
  assert.deepEqual([corrected.id, corrected.category_id, corrected.needs_review, corrected.amount],
    [posted.id, groceries, false, '-1000']);
  passed('Correcting the category in the app clears the review flag');

  assert.deepEqual(await submit(first), receipt);
  await submit({ ...first, message: first.message.replace('1,000', '2,000') }, 409);
  const again = await submit({ ...first, delivery_id: randomUUID() });
  // The same provider reference in different text, as after a resend by the provider.
  const reworded = await submit({ ...payment('QA' + run + 'A', '1,000', '6,300'), received_at: '2026-12-10T17:25:00+02:00' });
  assert.equal(new Set([receipt, again, reworded].map(r => r.receipt_id)).size, 3);
  assert.equal((await recover()).recovered, 2);
  assert.deepEqual(await expenses(), [corrected]);
  assert.deepEqual(await budget('GET', 'v1/receipts'), []);
  await browser.click('Refresh budget');
  await browser.see(total('-1,000'));
  passed('Replays and a second delivery of the same payment leave one corrected expense');

  const second = await submit(payment('QA' + run + 'B', '500', '5,827'));
  assert.equal((await expenses()).length, 1);
  await browser.click('Refresh budget');
  await browser.see(total('-1,500'));
  assert.equal((await recover()).recovered, 0);
  assert.equal((await expenses()).length, 2);
  assert.ok(second.receipt_id);
  passed('After another queue outage, refreshing the app posts the waiting payment once');
} catch (error) {
  if (browser) {
    await browser.shot().catch(() => {});
    console.error(await browser.screen().catch(() => '(no page)'));
  }
  throw error;
} finally {
  if (browser) await browser.close();
  for (const { id, version } of await expenses()) {
    await budget('DELETE', 'v1/transactions/' + id, { operation_id: randomUUID(), expected_version: version });
  }
  await budget('DELETE', 'v1/devices/' + device.id);
  await budget('POST', 'auth/sign-out', {});
}
