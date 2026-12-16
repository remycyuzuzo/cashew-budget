// Device tokens can submit an SMS and nothing else. Every case must be refused
// over real HTTP, through the API that phones call and the proxy browsers call.
// Uses two disposable accounts and leaves only revoked synthetic devices.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

const env = process.env;
const loopback = name => {
  const url = new URL(env[name]);
  assert.ok(url.origin === env[name] && url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname), name + ' must be a loopback origin');
  return url.origin;
};
const proxy = loopback('CASHEW_QA_ORIGIN');
const api = loopback('CASHEW_QA_API_ORIGIN');
const json = { 'content-type': 'application/json' };
const source = 'QA-MoMo';
const failures = [];
let checks = 0;

async function send(base, method, path, { headers = {}, body } = {}) {
  const response = await fetch(base + '/api/' + path, {
    method, headers, redirect: 'error', body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, cookies: response.headers.getSetCookie(), text: await response.text() };
}
// Report every broken rule in one run. Never print a token or response body.
async function refuse(name, expected, ...request) {
  checks++;
  const { status } = await send(...request);
  if (status !== expected) failures.push(`${name}: expected ${expected}, got ${status}`);
}

async function login(letter) {
  const email = env['CASHEW_QA_EMAIL_' + letter];
  assert.match(email ?? '', /^[^@\s]+@example\.invalid$/);
  const signIn = await send(proxy, 'POST', 'auth/sign-in/email', {
    headers: { ...json, origin: proxy },
    body: { email, password: env['CASHEW_QA_PASSWORD_' + letter], rememberMe: false },
  });
  assert.equal(signIn.status, 200, 'Sign in ' + letter);
  const headers = { ...json, origin: proxy, cookie: signIn.cookies.map(c => c.split(';')[0]).join('; ') };
  const browser = (method, path, body) => send(proxy, method, path, { headers, body });
  // The first bootstrap creates the default wallet.
  const { wallets } = JSON.parse((await browser('GET', 'v1/bootstrap')).text);
  return { headers, browser, wallet: wallets[0].id };
}

const a = await login('A');
const b = await login('B');
const issued = [];
async function issue(name) {
  const response = await a.browser('POST', 'v1/devices',
    { name, source, wallet_id: a.wallet, expires_in_days: 1 });
  assert.equal(response.status, 201, 'Issue ' + name);
  const value = JSON.parse(response.text);
  issued.push(value.device.id);
  return { id: value.device.id, token: value.token };
}

try {
  const live = await issue('QA live');
  const revoked = await issue('QA revoked');
  const bearer = token => ({ authorization: 'Bearer ' + token });
  // Each submission is valid apart from its credential, and unique.
  const sms = (headers, change = {}) => [api, 'POST', 'v1/sms', {
    headers: { ...json, ...headers },
    body: { delivery_id: randomUUID(), sender: source, received_at: new Date().toISOString(),
      message: 'Synthetic rejection check. No payment.', ...change },
  }];

  assert.equal((await send(...sms(bearer(revoked.token)))).status, 202, 'Control: token works before revocation');
  assert.equal((await a.browser('DELETE', 'v1/devices/' + revoked.id)).status, 200);

  const body = live.token.slice('csh_sms_'.length);
  const credentials = {
    'no credential': {},
    'browser cookie only': { cookie: a.headers.cookie, origin: proxy },
    'revoked token': bearer(revoked.token),
    'revoked token with a live cookie': { ...bearer(revoked.token), cookie: a.headers.cookie },
    'unknown well-formed token': bearer('csh_sms_' + randomBytes(32).toString('base64url')),
    'empty bearer': { authorization: 'Bearer ' },
    'truncated token': bearer(live.token.slice(0, -1)),
    'extended token': bearer(live.token + 'A'),
    'token without its prefix': bearer(body),
    'token with another prefix': bearer('csh_api_' + body),
    'case-changed token': bearer('CSH_SMS_' + body),
    'two tokens': bearer(live.token + ', Bearer ' + live.token),
    'basic scheme': { authorization: 'Basic ' + Buffer.from('device:' + live.token).toString('base64') },
    'token without a scheme': { authorization: live.token },
    'token in another header': { 'x-api-key': live.token },
    'token in a cookie': { cookie: 'token=' + live.token },
  };
  for (const [name, headers] of Object.entries(credentials)) await refuse('SMS with ' + name, 401, ...sms(headers));

  await refuse('SMS from a source the device is not bound to', 403, ...sms(bearer(live.token), { sender: 'QA-Bank' }));
  for (const field of ['owner_id', 'wallet_id', 'device_id', 'scope']) {
    await refuse('SMS that names its own ' + field, 422, ...sms(bearer(live.token), { [field]: 'other' }));
  }
  const [, method, path, request] = sms(bearer(live.token));
  await refuse('SMS through the browser proxy', 404, proxy, method, path,
    { ...request, headers: { ...request.headers, origin: proxy } });

  const operation = { operation_id: randomUUID(), record: { name: 'Refused', currency: 'RWF' } };
  const device = { name: 'Refused', source, wallet_id: a.wallet, expires_in_days: 1 };
  for (const [label, base] of [['API', api], ['proxy', proxy]]) {
    const headers = { ...json, ...bearer(live.token), origin: proxy };
    for (const route of ['me', 'bootstrap', 'changes?after=0', 'wallets', 'categories', 'transactions',
      'devices', 'receipts', 'templates', 'rules', 'contacts']) {
      await refuse(`Phone token reads ${route} via ${label}`, 401, base, 'GET', 'v1/' + route, { headers });
    }
    await refuse('Phone token creates a wallet via ' + label, 401, base, 'POST', 'v1/wallets', { headers, body: operation });
    await refuse('Phone token issues a device via ' + label, 401, base, 'POST', 'v1/devices', { headers, body: device });
    await refuse('Phone token revokes itself via ' + label, 401, base, 'DELETE', 'v1/devices/' + live.id, { headers });
    await refuse('Cross-site issuance via ' + label, 403, base, 'POST', 'v1/devices',
      { headers: { ...a.headers, origin: 'https://other.example.invalid' }, body: device });
  }

  const asB = { headers: b.headers };
  await refuse('Another account revokes the device', 404, proxy, 'DELETE', 'v1/devices/' + live.id, asB);
  await refuse('Expiry beyond a year', 422, proxy, 'POST', 'v1/devices',
    { headers: a.headers, body: { ...device, expires_in_days: 366 } });
  await refuse('Expiry of zero days', 422, proxy, 'POST', 'v1/devices',
    { headers: a.headers, body: { ...device, expires_in_days: 0 } });
  await refuse('Caller-chosen scope', 422, proxy, 'POST', 'v1/devices',
    { headers: a.headers, body: { ...device, scope: 'budget:read' } });
  await refuse('Unknown wallet', 422, proxy, 'POST', 'v1/devices',
    { headers: a.headers, body: { ...device, wallet_id: randomUUID() } });

  const listA = (await a.browser('GET', 'v1/devices')).text;
  const listB = (await b.browser('GET', 'v1/devices')).text;
  for (const { token } of [live, revoked]) {
    assert.ok(!listA.includes(token.slice('csh_sms_'.length)), 'A saved token must never be listed');
  }
  assert.ok(issued.every(id => !listB.includes(id)), 'Another account must not see the device');

  // The live token must survive every attempt above.
  assert.equal((await send(...sms(bearer(live.token)))).status, 202, 'Control: live token still works');
  assert.deepEqual(failures, []);
  console.log(`Device tokens: ${checks} rejections and 2 accepted controls passed.`);
} finally {
  for (const id of issued) await a.browser('DELETE', 'v1/devices/' + id);
  for (const session of [a, b]) await session.browser('POST', 'auth/sign-out', {});
}
