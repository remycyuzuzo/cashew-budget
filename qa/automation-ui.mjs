// Teach a format, set up a contact, order rules and empty the inbox in a real
// browser against the real API. Needs one fresh disposable account.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { account, openProfile, origin, passed, total } from './browser.mjs';

const env = process.env;
const api = new URL(env.CASHEW_QA_API_ORIGIN).origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(api).hostname), 'Use a loopback API origin');
const user = account('A');
const sender = 'QA Pay';
let cookie = '', token = '', sent = 0;

async function call(method, path, body, status = 200) {
  const response = await fetch(origin + '/api/' + path, { method, redirect: 'error',
    headers: { origin, cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.equal(response.status, status, method + ' ' + path);
  if (path === 'auth/sign-in/email') cookie = response.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  return response.json();
}
const text = (amount, shop, time, name = 'Sample Shop') =>
  `Paid ${amount} RWF to ${name} (ID ${shop}) at 2026-12-10 ${time}:00. Ref QA${++sent}. Fee 20 RWF. Balance 90,000 RWF.`;
async function phone(message) {
  const response = await fetch(api + '/api/v1/sms', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ delivery_id: randomUUID(), sender, received_at: '2026-12-11T09:00:00+02:00', message }) });
  assert.equal(response.status, 202);
}

await call('POST', 'auth/sign-in/email', { ...user, rememberMe: false });
assert.equal((await call('GET', 'v1/bootstrap')).transactions.length, 0, 'Use a fresh disposable account');
const category = {};
for (const name of ['Groceries', 'Evening', 'Any time']) {
  category[name] = (await call('POST', 'v1/categories',
    { operation_id: randomUUID(), record: { name, income: false } }, 201)).record.id;
}
({ token } = await call('POST', 'v1/devices', { name: 'QA phone', source: sender, wallet_id: '0', expires_in_days: 1 }, 201));
const entries = () => call('GET', 'v1/transactions');
const rules = async () => (await call('GET', 'v1/rules')).map(rule => rule.name);

const p = await openProfile('automation');
// Drag over part of an example, as a person would. The page names the selected
// text, so search for the pixel where each end of the target falls.
const picked = async () => (await p.screen()).match(/“([^”]*)” is the:/)?.[1] ?? '';
const example = () => p.evaluate(`(() => {
  const box = document.querySelector('flt-semantics-host textarea:disabled').getBoundingClientRect();
  return { x: box.x, y: box.y, width: box.width, lines: Math.floor(box.height / 20) };
})()`);
const point = async (x, line) => {
  const box = await example();
  return { x: box.x + x, y: box.y + 10 + 20 * line };
};
async function select(message, target, start = message.indexOf(target)) {
  while (!await p.reveal((await example()).y) || !await p.reveal((await example()).y + 60));
  const { width, lines } = await example();
  async function prefix(x, line) {
    await p.drag(await point(1, 0), await point(x, line));
    const selected = await picked();
    assert.ok(message.startsWith(selected), 'Not a prefix: ' + selected);
    return selected.length;
  }
  async function locate(index) {
    for (let line = 0; line < lines; line++) {
      let low = 0, high = width - 2;
      if (await prefix(high, line) < index) continue;
      while (high - low > 1) {
        const middle = (low + high) / 2, length = await prefix(middle, line);
        if (length === index) return [middle, line];
        if (length < index) low = middle; else high = middle;
      }
    }
    throw new Error('Cannot point at character ' + index);
  }
  const from = await locate(start), to = await locate(start + target.length);
  await p.drag(await point(...from), await point(...to));
  assert.equal(await picked(), target);
}
async function back(destination = 'Refresh budget') {
  await p.click('Back');
  await p.see(destination);
  // Taps are ignored until the page transition ends.
  await sleep(600);
}
const refresh = () => p.click('Refresh budget');

try {
  await p.resize(1000, 900);
  await p.open();
  await p.signIn(user);

  // ---- Teach a format from an unreadable message
  const first = text('1,500', '1234567', '17:30');
  await phone(first);
  await refresh();
  await p.click('Review inbox (1)');
  await p.click('Message received 12/11/2026 9:00 AM');
  await p.see('From QA Pay');
  await p.click('Teach a format');
  await p.see('Add format');
  await p.fill('Format name', 'QA Pay');
  await p.fill('Provider', 'qa-pay');
  for (const [target, field] of [['1,500 RWF', 'Amount'], ['Sample Shop', 'Title'], ['1234567', 'Contact ID'],
    ['2026-12-10 17:30:00', 'Date and time']]) {
    await select(first, target);
    await p.click(field);
  }
  await select(first, '20 RWF');
  await p.click('Fee');
  // Extend the last selection with the keyboard alone.
  await select(first, 'Q');
  for (let step = 1; step < 'QA1'.length; step++) await p.key('ArrowRight', true);
  assert.equal(await picked(), 'QA1');
  await p.click('Reference');
  await p.fill('Expected total for example 1', '1520');
  await p.see('-1520 RWF · Sample Shop');
  await p.see('Fee 20 RWF, included in the total');
  await p.see('1,500 RWF: Amount');
  await p.see('90,000 RWF: Balance, not used');
  await p.click('Add example');
  await p.fill('Message', 'Paid 700 RWF to Sample Shop failed. No money left your account.');
  await p.click('This is a completed payment');
  await p.click('Add');
  await p.see('Example 2: not a payment');
  await p.click('Save draft');
  await p.see('Review message');
  const [format] = await call('GET', 'v1/templates');
  assert.equal(format.active_version, null);
  assert.deepEqual(format.versions[0].fields.map(f => f.field).sort(),
    ['contact', 'event_time', 'fee', 'principal', 'provider_reference', 'title']);
  passed('Selecting text by mouse and keyboard teaches all six details of a message');

  await back('Refresh inbox');
  await back();
  await p.click('Message formats');
  await p.see('Draft, not used yet');
  await p.click('Publish version 1');
  await p.see('Use version 1 of QA Pay?');
  await p.click('Publish');
  await p.see('In use: version 1');
  await back();
  passed('The draft is published from the formats page');

  // ---- Finish the first message and teach its contact
  await p.click('Review inbox (1)');
  await p.click('Message received 12/11/2026 9:00 AM');
  await p.see('Your formats can read this message now.');
  await p.click('Category');
  await p.click('Groceries');
  await p.click('Save and set up this contact');
  await p.see('Add contact');
  await p.click('I checked that this is the same contact');
  await p.click('Save contact');
  await p.see('Refresh inbox');
  await back();
  await p.see(total('-1,520'));
  await phone(text('300', '1234567', '12:00'));
  await phone(text('400', '7654321', '12:00'));
  await refresh();
  await p.see(total('-2,260'));
  const byAmount = async amount => (await entries()).find(entry => entry.amount === String(-amount));
  assert.deepEqual([(await byAmount(320)).category_id, (await byAmount(320)).needs_review], [category.Groceries, false]);
  assert.equal((await byAmount(420)).needs_review, true);
  passed('A contact set up from the inbox applies to its own identifier only');

  // ---- Rules
  async function addRule(name, target, fill) {
    await p.click('Rule');
    await p.see('Add rule');
    await p.fill('Rule name', name);
    await p.click('Category to use');
    await p.click(target);
    // The Add condition button starts with its tooltip.
    await p.click('Show menu');
    await fill();
    await p.click('Save rule');
    await p.see(`${name} → ${target}`);
  }
  await p.click('Category rules');
  await addRule('Evening', 'Evening', async () => {
    await p.click('Time of day');
    await p.fill('From', '17:00');
    await p.fill('Until', '18:00');
  });
  await addRule('Any amount', 'Any time', async () => {
    await p.click('Amount');
    await p.fill('Lowest', '1');
  });
  assert.deepEqual(await rules(), ['Evening', 'Any amount']);
  await p.fill('Test sender', sender);
  await p.fill('Test message', text('600', '1111111', '17:30'));
  await p.see('The rule “Evening” fits:');
  passed('Rules made in the editor explain their decision on a test message');

  // Each card is one accessible node, with its drag icon in the top left corner.
  const handles = async () => (await p.nodes()).filter(n => n.text.includes('Drag to change the order'))
    .map(n => ({ x: n.left + 32, y: n.top + 32 }));
  while (!await p.reveal((await handles())[0].y) || !await p.reveal((await handles())[1].y + 80));
  const [top, bottom] = await handles();
  await p.drag(top, { x: top.x, y: bottom.y + 60 });
  await p.see('1. Any amount → Any time');
  assert.deepEqual(await rules(), ['Any amount', 'Evening']);
  await p.see('The rule “Any amount” fits:');
  passed('Dragging a rule changes the saved order and the test result');

  async function tabTo(label) {
    for (let step = 0; step < 30; step++) {
      await p.key('Tab');
      if (await p.evaluate(`((e) => e.getAttribute('aria-label') || e.textContent)(document.activeElement)
        .startsWith(${JSON.stringify(label)})`)) return;
    }
    throw new Error('Tab does not reach ' + label);
  }
  await tabTo('Options for Evening');
  await p.key('Enter');
  await p.see('Move up');
  await tabTo('Move up');
  await p.key('Enter');
  await p.see('1. Evening → Evening');
  assert.deepEqual(await rules(), ['Evening', 'Any amount']);
  passed('The keyboard alone moves a rule up');
  await back();

  await phone(text('800', '2222222', '17:59'));
  await phone(text('900', '2222222', '18:00'));
  await refresh();
  await p.see(total('-4,000'));
  assert.equal((await byAmount(820)).category_id, category.Evening);
  assert.equal((await byAmount(920)).category_id, category['Any time']);
  passed('New payments use the saved order');

  // ---- Inbox
  await p.click('Review inbox (1)');
  await p.see('Payments without a category');
  await p.click('Sample Shop');
  await p.see('Choose a category');
  await p.click('Category');
  await p.click('Groceries');
  await p.click('Save this payment only');
  await p.see('Refresh inbox');
  await back();
  await p.see('Needs review (0)');
  assert.equal((await byAmount(420)).category_id, category.Groceries);
  assert.equal((await call('GET', 'v1/contacts')).length, 1);
  assert.equal((await rules()).length, 2);
  passed('Saving one payment only teaches nothing');

  for (const [message, steps] of [
    ['Your QA Pay statement is ready.', ['Not a payment', 'Remove']],
    ['QA Pay is closed on Sunday.', ['Dismiss', 'Remove']],
    ['You paid Sample Shop. Thank you.', ['Already recorded', 'Sample Shop']],
  ]) {
    await phone(message);
    await refresh();
    await p.click('Review inbox (1)');
    await p.click('Message received 12/11/2026 9:00 AM');
    for (const step of steps) await p.click(step);
    await p.see('None.');
    await back();
  }
  assert.deepEqual(await call('GET', 'v1/receipts'), []);
  assert.equal((await entries()).length, 5);
  await p.see(total('-4,000'));
  passed('Not a payment, Dismiss and Already recorded empty the inbox without changing the total');

  // ---- Phone size
  await p.resize(375, 812);
  for (const [entry, title] of [['Review inbox', 'Messages not saved yet'], ['SMS devices', 'QA phone'],
    ['Message formats', 'In use: version 1'], ['Category rules', '1. Evening → Evening']]) {
    await p.click('SMS automation');
    await p.click(entry);
    await p.see(title);
    await back();
  }
  passed('Every automation page opens from the menu on a phone-size screen');
} catch (error) {
  await p.shot().catch(() => {});
  console.error(await p.screen().catch(() => '(no page)'));
  throw error;
} finally {
  await p.close();
}
