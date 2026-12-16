// Formats, contacts and rules decided over real HTTP, from phone message to
// saved expense. Uses two fresh disposable accounts and one synthetic provider.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const env = process.env;
const loopback = name => {
  const url = new URL(env[name]);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname), name + ' must be loopback');
  return url.origin;
};
const proxy = loopback('CASHEW_QA_ORIGIN');
const api = loopback('CASHEW_QA_API_ORIGIN');
const run = Date.now().toString(36).toUpperCase();
const sender = 'QA Pay';
const passed = message => console.log('ok  ' + message);

async function call(base, method, path, { body, ...headers } = {}) {
  const response = await fetch(base + '/api/' + path, {
    method, redirect: 'error', body: body && JSON.stringify(body),
    headers: { ...(body && { 'content-type': 'application/json' }), ...headers },
  });
  return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie() };
}
const expect = (response, status, what) => {
  assert.equal(response.status, status, `${what}: ${JSON.stringify(response.body)}`);
  return response.body;
};
const recover = async () => expect(await call(api, 'GET', 'cron/recover',
  { authorization: 'Bearer ' + env.CASHEW_QA_CRON_SECRET }), 200, 'Recovery');

async function open(letter) {
  const email = env['CASHEW_QA_EMAIL_' + letter];
  assert.match(email ?? '', /^[^@\s]+@example\.invalid$/);
  const signIn = await call(proxy, 'POST', 'auth/sign-in/email', { origin: proxy,
    body: { email, password: env['CASHEW_QA_PASSWORD_' + letter], rememberMe: false } });
  expect(signIn, 200, 'Sign in');
  const cookie = signIn.cookies.map(value => value.split(';')[0]).join('; ');
  const raw = (method, path, body) => call(proxy, method, 'v1/' + path, { origin: proxy, cookie, body });
  const send = async (method, path, body, status = method === 'POST' ? 201 : 200) =>
    expect(await raw(method, path, body), status, method + ' ' + path);
  const { categories, transactions } = await send('GET', 'bootstrap');
  assert.equal(transactions.length, 0, 'Use a fresh disposable account');
  const category = async name => (await send('POST', 'categories',
    { operation_id: randomUUID(), record: { name, income: false } })).record.id;
  const { token } = await send('POST', 'devices', { name: 'QA phone', source: sender, wallet_id: '0', expires_in_days: 1 });
  let sent = 0;
  // Each message has its own provider reference unless one is given.
  const text = ({ amount = '500', at = '2026-12-10 12:00', shop = '1111111', fee = 'Fee 0 RWF. ',
    reference = `${run}${letter}${++sent}`, name = 'Sample Shop' }) => ({ reference, message:
    `Paid ${amount} RWF to ${name} (ID ${shop}) at ${at}:00. Ref ${reference}. ${fee}Balance 90,000 RWF.` });
  const deliver = async (message) => expect(await call(api, 'POST', 'v1/sms', { authorization: 'Bearer ' + token,
    body: { delivery_id: randomUUID(), sender, received_at: '2026-12-11T09:00:00+02:00', message } }), 202, 'SMS').receipt_id;
  // Deliver everything first, then process it as one batch.
  async function pay(list) {
    const receipts = [];
    for (const item of list) receipts.push(await deliver(typeof item === 'string' ? item : text(item).message));
    await recover();
    const state = await send('GET', 'bootstrap');
    const waiting = await send('GET', 'receipts');
    return receipts.map(id => {
      const link = state.sms_imports.find(row => row.receipt_id === id);
      const entry = link && state.transactions.find(row => row.id === link.id);
      return { receipt: id, link, entry, reason: waiting.find(row => row.id === id)?.reason };
    });
  }
  const signOut = () => call(proxy, 'POST', 'auth/sign-out', { origin: proxy, cookie, body: {} });
  return { raw, send, category, text, pay, signOut, uncategorized: categories.find(c => !c.income).id };
}

const a = await open('A');
const b = await open('B');
try {
  const category = {};
  for (const name of ['Evening', 'Night', 'Groceries', 'Dining', 'Transport']) category[name] = await a.category(name);
  const nameOf = id => id === a.uncategorized ? 'Uncategorized' : Object.keys(category).find(key => category[key] === id);

  // ---- Format
  const field = (name, after, before, required = true) => ({ field: name, after, before, required, occurrence: 1 });
  const definition = fallback => ({
    provider: 'qa-pay', sender, locale: 'en-GB', timezone: 'Africa/Kigali', priority: 10,
    required_phrases: ['Paid '], excluded_phrases: ['failed'], currency_aliases: { RWF: 'RWF' },
    wallet_id: '0', fallback_category_id: fallback, direction: 'expense',
    fields: [field('principal', 'Paid ', ' to '), field('title', ' to ', ' (ID '), field('contact', '(ID ', ')'),
      field('event_time', ') at ', '. Ref '), field('provider_reference', 'Ref ', '. '),
      field('fee', 'Fee ', '. Balance', false)],
  });
  const good = { expected: 'payment', message: a.text({}).message, amount: '-500' };
  const failedPayment = { expected: 'not_payment', message: 'Paid 500 RWF failed. No money left your account.' };
  const format = await a.send('POST', 'templates',
    { name: 'QA Pay', definition: definition(a.uncategorized), examples: [good, failedPayment] });
  const [draft] = await a.pay([{}]);
  assert.deepEqual([draft.entry, draft.reason], [undefined, 'no_template'], 'A draft is not used');
  const publish = (version, active, status = 200) =>
    a.send('POST', `templates/${format.id}/publish`, { version, expected_active_version: active }, status);
  await publish(1, null);
  await a.send('POST', `templates/${format.id}/versions`,
    { definition: definition(a.uncategorized), examples: [{ ...good, amount: '-900' }] });
  assert.deepEqual(await publish(2, 1, 409), { error: 'examples_failed', failed: [0] });
  passed('A draft format saves nothing, and a version whose example fails cannot be published');

  // ---- Amount and time limits
  const rule = (name, target, conditions, more = {}) =>
    ({ name, direction: 'expense', target_category_id: category[target], conditions, ...more });
  const clock = (start, end) => ({ type: 'local_time', start, end, timezone: 'Africa/Kigali' });
  const range = (minimum, maximum) => ({ type: 'amount', currency: 'RWF', minimum, maximum });
  const evening = await a.send('POST', 'rules', rule('Evening', 'Evening', [range('500', '1500'), clock('17:00', '18:00')]));
  await a.send('POST', 'rules', rule('Night', 'Night', [clock('22:00', '02:00')]));
  const grid = ['499', '500', '1,500', '1,501'].flatMap(amount =>
    ['16:59', '17:00', '17:59', '18:00'].map(time => ({ amount, time })));
  const results = await a.pay(grid.map(({ amount, time }) => ({ amount, at: '2026-12-10 ' + time })));
  grid.forEach(({ amount, time }, index) => {
    const { entry, link } = results[index];
    const inside = ['500', '1,500'].includes(amount) && ['17:00', '17:59'].includes(time);
    assert.deepEqual([entry.amount, nameOf(entry.category_id), entry.needs_review, link.strategy],
      ['-' + amount.replace(',', ''), inside ? 'Evening' : 'Uncategorized', !inside, inside ? 'rule' : 'fallback'],
      amount + ' at ' + time);
    // Kigali is two hours ahead of UTC.
    const [hour, minute] = time.split(':');
    assert.equal(new Date(entry.occurred_at).toISOString(), `2026-12-10T${hour - 2}:${minute}:00.000Z`);
  });
  passed('All 16 amount and time pairs: 500 to 1,500 RWF from 17:00 until 18:00 match, and nothing else');

  const nights = { '10 21:59': 0, '10 22:00': 1, '10 23:59': 1, '11 00:00': 1, '11 01:59': 1, '11 02:00': 0 };
  const late = await a.pay(Object.keys(nights).map(time => ({ amount: '3,000', at: '2026-12-' + time })));
  Object.entries(nights).forEach(([time, inside], index) =>
    assert.equal(nameOf(late[index].entry.category_id), inside ? 'Night' : 'Uncategorized', time));
  passed('A 22:00 to 02:00 rule spans midnight, includes its start and excludes its end');

  // ---- Fees
  const fees = await a.pay([{ at: '2026-12-10 17:30' }, { at: '2026-12-10 17:30', fee: '' },
    { amount: '1,500', at: '2026-12-10 17:30', fee: 'Fee 20 RWF. ' }, { amount: '490', at: '2026-12-10 17:30', fee: 'Fee 20 RWF. ' }]);
  assert.deepEqual(fees.map(({ entry }) => [entry.amount, entry.fee, nameOf(entry.category_id)]), [
    ['-500', '0', 'Evening'], ['-500', null, 'Evening'], ['-1520', '20', 'Evening'], ['-510', '20', 'Uncategorized']]);
  passed('A zero fee and a missing fee stay distinct. Fees join the total but not the rule limits');

  // ---- Contacts with one name and two identifiers
  const contact = (value, target, verified = true) => ({ name: 'Sample Shop', income_category_id: null,
    expense_category_id: target, aliases: [{ provider: 'qa-pay', value, verified }] });
  const first = await a.send('POST', 'contacts', contact('1234567', category.Groceries));
  await a.send('POST', 'contacts', contact('7654321', category.Dining));
  await a.send('POST', 'contacts', contact('5555555', category.Transport, false));
  await a.send('POST', 'contacts', contact('1234567', category.Dining), 409);
  const shops = await a.pay(['1234567', '7654321', '5555555', '9999999'].map(shop => ({ shop })));
  assert.deepEqual(shops.map(({ entry, link }) => [entry.title, nameOf(entry.category_id), link.strategy]), [
    ['Sample Shop', 'Groceries', 'contact'], ['Sample Shop', 'Dining', 'contact'],
    ['Sample Shop', 'Uncategorized', 'fallback'], ['Sample Shop', 'Uncategorized', 'fallback']]);
  const [both] = await a.pay([{ shop: '1234567', at: '2026-12-10 17:30' }]);
  assert.equal(both.link.strategy, 'contact');
  passed('Identical names follow their own identifier, unverified ones do not count, and a contact beats a rule');

  // ---- Order and ties
  const second = await a.send('POST', 'rules', rule('Evening too', 'Transport', [clock('17:00', '18:00')]));
  const sample = at => ({ wallet_id: '0', sender, received_at: '2026-12-11T09:00:00+02:00', message: a.text({ at }).message });
  const simulate = async () => (await a.send('POST', 'rules/simulate', sample('2026-12-10 17:30'), 200));
  const before = (await a.send('GET', 'transactions')).length;
  assert.equal((await simulate()).matched_reason.rule_id, evening.rule_id);
  const rules = await a.send('GET', 'rules');
  const order = [second.rule_id, ...rules.map(r => r.rule_id).filter(id => id !== second.rule_id)];
  await a.send('POST', 'rules/order', { rule_ids: order.slice(1) }, 409);
  const reordered = await a.send('POST', 'rules/order', { rule_ids: order }, 200);
  assert.equal((await simulate()).matched_reason.rule_id, second.rule_id);
  const edit = (saved, change) => {
    const { rule_id: id, version, ...fields } = { ...saved, ...change };
    return a.send('PATCH', 'rules/' + id, { ...fields, expected_version: version });
  };
  const top = reordered.find(r => r.rule_id === second.rule_id);
  const tied = await edit(reordered.find(r => r.rule_id === evening.rule_id), { priority: top.priority });
  assert.equal((await simulate()).review_reason, 'rule_tie');
  assert.equal((await a.send('GET', 'transactions')).length, before, 'A simulation saves nothing');
  const [tie] = await a.pay([{ at: '2026-12-10 17:30' }]);
  assert.deepEqual([tie.entry, tie.reason], [undefined, 'rule_tie']);
  await a.send('DELETE', 'rules/' + second.rule_id, { expected_version: top.version });
  passed('The first rule wins, a new order changes that, and a tie goes to the inbox');

  // ---- History
  const old = a.text({ at: '2026-12-10 17:30' }), mine = a.text({ at: '2026-12-10 17:30' });
  const [kept, changed] = await a.pay([old.message, mine.message]);
  await a.send('PATCH', 'transactions/' + changed.entry.id, { operation_id: randomUUID(),
    expected_version: changed.entry.version, record: { category_id: category.Dining } });
  await edit(tied, { target_category_id: category.Transport });
  await a.send('PATCH', 'contacts/' + first.id, { ...contact('1234567', category.Transport), expected_version: first.version });
  const settled = await a.send('GET', 'transactions');
  const replays = await a.pay([old.message, mine.message, a.text({ shop: '1234567', reference: 'X' + run }).message]);
  assert.deepEqual(replays.slice(0, 2).map(r => [r.entry, r.reason]), [[undefined, undefined], [undefined, undefined]]);
  const after = await a.send('GET', 'transactions');
  assert.equal(after.length, settled.length + 1);
  for (const row of settled) assert.deepEqual(after.find(r => r.id === row.id), row);
  assert.equal(nameOf(after.find(r => r.id === kept.entry.id).category_id), 'Evening');
  assert.equal(nameOf(after.find(r => r.id === changed.entry.id).category_id), 'Dining');
  assert.equal(nameOf(replays[2].entry.category_id), 'Transport');
  passed('Edited rules and contacts affect new messages only. Replays keep history and manual corrections');

  // ---- Second account
  for (const path of ['templates', 'rules', 'contacts', 'receipts', 'transactions']) {
    assert.deepEqual(await b.send('GET', path), [], path + ' must be private');
  }
  const own = await b.category('Own');
  const foreign = { name: 'Foreign', direction: 'expense', conditions: [range('1', null)] };
  await b.send('POST', 'rules', { ...foreign, target_category_id: category.Dining }, 422);
  await b.send('POST', 'rules', { ...foreign, target_category_id: own, conditions: [{ type: 'contact', contact_id: first.id }] }, 422);
  await b.send('POST', 'templates', { name: 'Foreign', definition: definition(category.Dining) }, 422);
  await b.send('POST', `templates/${format.id}/publish`, { version: 1, expected_active_version: 1 }, 404);
  await b.send('DELETE', 'contacts/' + first.id, { expected_version: 2 }, 404);
  await b.send('POST', 'rules/order', { rule_ids: [evening.rule_id] }, 409);
  const [unread] = await b.pay([old.message]);
  assert.deepEqual([unread.entry, unread.reason], [undefined, 'no_template'], 'B has no format');
  const mineB = await b.send('POST', 'templates', { name: 'QA Pay', definition: definition(b.uncategorized) });
  await b.send('POST', `templates/${mineB.id}/publish`, { version: 1, expected_active_version: null }, 200);
  await b.send('POST', 'contacts', contact('1234567', own));
  const [same] = await b.pay([{ shop: '1234567' }]);
  assert.deepEqual([same.entry.category_id, same.link.strategy], [own, 'contact']);
  assert.deepEqual(await a.send('GET', 'transactions'), after);
  passed('A second account shares nothing and can use the same identifier for its own category');
} finally {
  await a.signOut();
  await b.signOut();
}
