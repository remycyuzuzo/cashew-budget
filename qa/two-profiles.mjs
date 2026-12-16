// Drive the hosted budget in two separate browser profiles, with two accounts.
// The profiles are new temporary folders. Never point this at a real profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const env = process.env;
const origin = new URL(env.CASHEW_QA_ORIGIN).origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname), 'Use a loopback origin');
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const accounts = ['A', 'B'].map(letter => {
  const email = env['CASHEW_QA_EMAIL_' + letter];
  assert.match(email ?? '', /^[^@\s]+@example\.invalid$/);
  return { email, password: env['CASHEW_QA_PASSWORD_' + letter] };
});
const title = 'Profile QA ' + Date.now();

async function until(what, probe, timeout = 45_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out: ' + what);
    await sleep(200);
  }
}

async function openProfile(name, executable) {
  const dir = await mkdtemp(join(tmpdir(), 'cashew-qa-'));
  const child = spawn(executable, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + dir,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--window-size=1000,1400', 'about:blank'],
  { stdio: 'ignore' });
  const port = await until(name + ' start', async () =>
    (await readFile(join(dir, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  const target = await until(name + ' page', async () =>
    (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const pending = waiting.get(message.id);
    if (!pending) return;
    waiting.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message));
    else pending.resolve(message.result);
  };
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++sequence, { resolve, reject });
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  async function evaluate(expression) {
    const { result, exceptionDetails } = await cdp('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  // Flutter paints to a canvas. Its accessibility tree holds the text and controls.
  const nodes = () => evaluate(`(() => {
    document.querySelector('flt-semantics-placeholder')?.click();
    return [...document.querySelectorAll('flt-semantics, flt-semantics-host :is(input, textarea, h1, h2)')]
      .map(e => {
        const own = [...e.childNodes].filter(n => n.nodeType === 3 || n.nodeName === 'SPAN')
          .map(n => n.textContent).join('');
        const box = e.getBoundingClientRect();
        return { text: (e.getAttribute('aria-label') || own).trim(), input: 'value' in e, value: e.value,
          x: box.x + box.width / 2, y: box.y + box.height / 2, area: box.width * box.height };
      }).filter(n => n.area && (n.text || n.input));
  })()`);
  const screen = async () => (await nodes()).map(n => n.text).join('\n');
  const see = text => until(`${name} sees "${text}"`, async () => (await screen()).includes(text));
  async function click(text, input = false) {
    const find = async () => (await nodes())
      .filter(n => n.input === input && (n.text === text || n.text.startsWith(text + '\n')))
      .sort((p, q) => p.area - q.area)[0];
    // Wait for page transitions and scrolling to settle before clicking.
    const at = await until(`${name} finds "${text}"`, async () => {
      const before = await find();
      await sleep(250);
      const now = await find();
      return now && before && now.x === before.x && now.y === before.y && now;
    });
    const mouse = { x: at.x, y: at.y, button: 'left', clickCount: 1 };
    await cdp('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' });
    await cdp('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' });
    await sleep(300);
  }
  async function fill(label, value) {
    await click(label, true);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2,
      windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
    await cdp('Input.insertText', { text: value });
    await sleep(200);
  }
  const value = async label => (await nodes()).find(n => n.input && n.text === label)?.value;
  const open = async (path = '/') => {
    await cdp('Page.navigate', { url: 'about:blank' });
    await cdp('Page.navigate', { url: origin + path });
  };
  async function signIn({ email, password }) {
    await see('Sign in to your budget');
    await fill('Email', email);
    await fill('Password', password);
    await click('Sign in');
    await see(email);
    await see('Wallets');
  }
  async function shot() {
    if (!env.CASHEW_QA_SHOTS) return;
    const { data } = await cdp('Page.captureScreenshot');
    await writeFile(join(env.CASHEW_QA_SHOTS, name + '.png'), Buffer.from(data, 'base64'));
  }
  async function close() {
    await cdp('Browser.close').catch(() => {});
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  await cdp('Page.enable');
  return { name, cdp, evaluate, screen, see, click, fill, value, open, signIn, shot, close };
}

const passed = message => console.log('ok  ' + message);
const profiles = [];
try {
  const one = await openProfile('one', env.CASHEW_QA_BROWSER_1 || chrome);
  profiles.push(one);
  const two = await openProfile('two', env.CASHEW_QA_BROWSER_2 || chrome);
  profiles.push(two);
  console.log((await one.cdp('Browser.getVersion')).product + ' and ' + (await two.cdp('Browser.getVersion')).product);
  const [a, b] = accounts;
  // The app prints U+2212 for a negative amount.
  const total = amount => `MoMo\n${amount.replace("-", "\u2212")} RWF`;

  // A stand-in for the IndexedDB database that an old local-only Cashew left behind.
  const legacy = `new Promise((done, fail) => {
    const request = indexedDB.open('moor_databases', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('moor_databases').put('legacy', 'db');
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      const read = request.result.transaction('moor_databases').objectStore('moor_databases').get('db');
      read.onsuccess = () => { request.result.close(); done(read.result); };
    };
  })`;
  await one.open();
  await one.see('Sign in to your budget');
  assert.equal(await one.evaluate(legacy), 'legacy');
  for (const path of ['/?mode=local', '/?mode=hosted', '/?local=true', '/#/?mode=local', '/addTransaction?amount=5']) {
    await one.open(path);
    await one.see('Sign in to your budget');
    assert.ok(!(await one.screen()).includes('Wallets'), path);
    passed(path + ' shows the sign-in screen');
  }
  assert.equal(await one.evaluate(legacy), 'legacy');
  passed('The legacy IndexedDB database is untouched');

  await one.open();
  await one.signIn(a);
  await two.open();
  await two.signIn(a);
  for (const profile of profiles) await profile.see(total('0'));
  await one.click('Transaction');
  await one.fill('Title', title);
  await one.fill('Amount', '1000');
  await one.click('Save');
  await one.see(total('-1,000'));
  await two.click('Refresh budget');
  await two.see(total('-1,000'));
  passed('An expense added in one profile appears in the other');

  for (const profile of profiles) { await profile.click(title); await profile.see('Edit transaction'); }
  await one.fill('Amount', '1250');
  await one.click('Save');
  await one.see(total('-1,250'));
  await two.fill('Amount', '1300');
  await two.click('Save');
  await two.see('Review server changes');
  assert.equal(await two.value('Amount'), '1300');
  await two.click('Review server changes');
  await two.see('Review latest version');
  await two.click('Keep my draft');
  await two.click('Save');
  await two.see(total('-1,300'));
  await one.click('Refresh budget');
  await one.see(total('-1,300'));
  passed('A concurrent edit keeps the stale draft and asks for review');

  await one.cdp('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  await one.open();
  await one.see('Sign in to your budget');
  await two.open();
  await two.see(total('-1,300'));
  await one.signIn(a);
  await one.see(total('-1,300'));
  passed('Clearing site data signs out one profile only, and sign-in recovers the total');

  await two.click('Sign out');
  await two.signIn(b);
  await two.see(total('0'));
  assert.ok(!(await two.screen()).includes(title));
  passed('The second account sees its own wallet total');

  await one.click(title);
  await one.click('Delete');
  await one.see('Delete this transaction?');
  await one.click('Delete');
  await one.see(total('0'));
  passed('The synthetic expense is deleted');
} catch (error) {
  for (const profile of profiles) {
    await profile.shot().catch(() => {});
    console.error(`--- ${profile.name}\n${await profile.screen().catch(() => '(no page)')}`);
  }
  throw error;
} finally {
  for (const profile of profiles) await profile.close();
}
