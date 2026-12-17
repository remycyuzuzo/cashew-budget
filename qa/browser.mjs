// Drives the hosted budget in a temporary browser profile over the DevTools protocol.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const env = process.env;
export const origin = new URL(env.CASHEW_QA_ORIGIN).origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname), 'Use a loopback origin');
export const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
export const account = letter => {
  const email = env['CASHEW_QA_EMAIL_' + letter];
  assert.match(email ?? '', /^[^@\s]+@example\.invalid$/);
  return { email, password: env['CASHEW_QA_PASSWORD_' + letter] };
};
// The app prints U+2212 for a negative amount.
export const total = amount => `MoMo\n${amount.replace('-', '\u2212')} RWF`;
export const passed = message => console.log('ok  ' + message);

export async function until(what, probe, timeout = 45_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out: ' + what);
    await sleep(200);
  }
}

export async function openProfile(name, executable = chrome, dir) {
  dir ??= await mkdtemp(join(tmpdir(), 'cashew-qa-'));
  // A reused profile still holds the port of its last run.
  await rm(join(dir, 'DevToolsActivePort'), { force: true });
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
          left: box.x, top: box.y, x: box.x + box.width / 2, y: box.y + box.height / 2, area: box.width * box.height };
      }).filter(n => n.area && (n.text || n.input));
  })()`);
  const screen = async () => (await nodes()).map(n => n.text).join('\n');
  const see = text => until(`${name} sees "${text}"`, async () => (await screen()).includes(text));
  // True when a height is in view. Otherwise scroll towards it.
  async function reveal(y) {
    const [width, height] = await evaluate('[innerWidth, innerHeight]');
    if (y > 0 && y < height - 20) return true;
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: width / 2, y: height / 2,
      deltaX: 0, deltaY: y - height / 2 });
    await sleep(300);
    return false;
  }
  const resize = (width, height) => cdp('Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: false });
  async function click(text, input = false) {
    const find = async () => (await nodes())
      .filter(n => n.input === input && (n.text === text || n.text.startsWith(text + '\n')))
      .sort((p, q) => p.area - q.area)[0];
    // Wait for page transitions and scrolling to settle before clicking.
    const at = await until(`${name} finds "${text}"`, async () => {
      const before = await find();
      await sleep(250);
      const now = await find();
      if (!now || !before || now.x !== before.x || now.y !== before.y) return null;
      return await reveal(now.y) ? now : null;
    });
    await drag(at, at);
    // A resting pointer opens a tooltip that repeats the button's name.
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1, buttons: 0 });
  }
  async function drag(from, to) {
    const mouse = (type, { x, y }) => cdp('Input.dispatchMouseEvent', { type, x, y, clickCount: 1,
      button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...from, buttons: 0 });
    await mouse('mousePressed', from);
    for (let step = 1; step <= 8 && from !== to; step++) {
      await mouse('mouseMoved', { x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8 });
      await sleep(30);
    }
    await mouse('mouseReleased', to);
    await sleep(300);
  }
  // Flutter tracks the Shift key itself, so press it as a person would.
  async function key(name, shift = false) {
    const codes = { Shift: 16, Enter: 13, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Tab: 9 };
    const send = (type, pressed, modifiers) => cdp('Input.dispatchKeyEvent', { type, key: pressed, modifiers,
      code: pressed === 'Shift' ? 'ShiftLeft' : pressed, windowsVirtualKeyCode: codes[pressed] });
    if (shift) await send('rawKeyDown', 'Shift', 8);
    await send('rawKeyDown', name, shift ? 8 : 0);
    await send('keyUp', name, shift ? 8 : 0);
    if (shift) await send('keyUp', 'Shift', 0);
    await sleep(150);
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
  async function signIn({ email, password }, remember = false) {
    await see('Sign in to your budget');
    await fill('Email', email);
    await fill('Password', password);
    if (remember) await click('Stay signed in for 30 days');
    await click('Sign in');
    await see(email);
    await see('Wallets');
  }
  async function shot() {
    if (!env.CASHEW_QA_SHOTS) return;
    const { data } = await cdp('Page.captureScreenshot');
    await writeFile(join(env.CASHEW_QA_SHOTS, name + '.png'), Buffer.from(data, 'base64'));
  }
  // Pass keep to reopen the same profile later from the returned folder.
  async function close(keep = false) {
    await cdp('Browser.close').catch(() => {});
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
    if (!keep) await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    return dir;
  }
  await cdp('Page.enable');
  return { name, cdp, evaluate, nodes, screen, see, click, drag, key, reveal, resize, fill, value, open, signIn, shot, close };
}
