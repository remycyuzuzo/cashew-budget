// Drive the hosted budget in two separate browser profiles, with two accounts.
// The profiles are new temporary folders. Never point this at a real profile.
import assert from 'node:assert/strict';
import { account, chrome, openProfile, origin, passed, total } from './browser.mjs';

const env = process.env;
const title = 'Profile QA ' + Date.now();
const profiles = [];
try {
  const one = await openProfile('one', env.CASHEW_QA_BROWSER_1 || chrome);
  profiles.push(one);
  const two = await openProfile('two', env.CASHEW_QA_BROWSER_2 || chrome);
  profiles.push(two);
  console.log((await one.cdp('Browser.getVersion')).product + ' and ' + (await two.cdp('Browser.getVersion')).product);
  const [a, b] = ['A', 'B'].map(account);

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
