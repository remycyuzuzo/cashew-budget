import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020';
import formats from 'ajv-formats';
import { and, eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { parse } from 'yaml';
import { createDeviceService } from '../src/auth/devices';
import { connect, type Database } from '../src/db/client';
import { smsDevices, transactions, user } from '../src/db/schema';
import { mutate, mutateAll, mutateBatch } from '../src/ledger/commands';
import { resources, type Resource } from '../src/ledger/entities';
import { listRows } from '../src/ledger/ledger';
import { runDue } from '../src/ledger/recurring';
import { setSetting } from '../src/ledger/settings';
import { bootstrap, changesAfter } from '../src/ledger/sync';
import { correctBalance } from '../src/ledger/transfers';

const url = process.env.TEST_DATABASE_URL;
const { components } = parse(readFileSync('../contracts/openapi.yaml', 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true });
formats(ajv);
const contract = (schema: string) => ajv.compile({ components, $ref: '#/components/schemas/' + schema });
const [isBootstrap, isChanges] = [contract('Bootstrap'), contract('Changes')];
const options = { skip: !url && 'Requires disposable PostgreSQL' };
const at = '2026-12-10T15:00:00.000Z';
const op = () => ({ operation_id: randomUUID() });
const create = (record: object) => ({ ...op(), record });
const edit = (record: object, expected_version = '1') => ({ ...create(record), expected_version });
const remove = (expected_version = '1') => ({ ...op(), expected_version });

async function withAccounts(work: (db: Database, a: string, b: string) => Promise<void>) {
  const target = new URL(url!);
  assert.ok(['localhost', '127.0.0.1'].includes(target.hostname));
  assert.equal(target.pathname, '/cashew_test');
  assert.equal(target.search, '');
  const db = connect(url!);
  const a = randomUUID(), b = randomUUID();
  try {
    await migrate(db, { migrationsFolder: './drizzle' });
    await db.insert(user).values([a, b].map(id => ({ id, name: 'Test', email: id + '@example.invalid' })));
    await bootstrap(db, a);
    await bootstrap(db, b);
    await work(db, a, b);
  } finally {
    await db.delete(user).where(inArray(user.id, [a, b]));
    await db.$client.end();
  }
}

const add = async (db: Database, owner: string, resource: Resource, record: object) =>
  (await mutate(db, owner, resources[resource], 'POST', undefined, create(record))).id;

// Replays the change feed the way a client does and compares it to a snapshot.
async function assertSynced(db: Database, owner: string) {
  const cache = new Map<string, unknown>();
  for (let cursor = '0', more = true; more;) {
    const page = await changesAfter(db, owner, cursor, 50);
    assert.ok(isChanges(page), ajv.errorsText(isChanges.errors));
    for (const change of page.changes) {
      const key = `${change.entity}/${change.id}`;
      if (change.op === 'delete') assert.ok(cache.delete(key), 'deleted before it existed: ' + key);
      else cache.set(key, change.record);
    }
    cursor = page.cursor;
    more = page.has_more;
  }
  const full = await bootstrap(db, owner);
  assert.ok(isBootstrap(full), ajv.errorsText(isBootstrap.errors));
  const { cursor, ...snapshot } = full;
  assert.ok(cursor);
  const names: Record<string, string> = { wallets: 'wallet', categories: 'category', transactions: 'transaction',
    sms_imports: 'sms_import', objectives: 'objective', budgets: 'budget', category_limits: 'category_limit',
    associated_titles: 'associated_title', recurrences: 'recurrence', scanner_drafts: 'scanner_draft', settings: 'setting' };
  const rows = Object.entries(snapshot).flatMap(([key, list]) =>
    list.map(row => [`${names[key]}/${row.id}`, row] as const));
  assert.deepEqual(Object.fromEntries([...cache].sort()), Object.fromEntries(rows.sort(([x], [y]) => x < y ? -1 : 1)));
}

async function paidBalance(db: Database, owner: string, wallet: string) {
  return (await listRows(db, owner, 'transaction')).filter(row => row.wallet_id === wallet && row.paid)
    .reduce((sum, row) => sum + BigInt(row.amount), 0n);
}

test('budgets, goals, limits, titles and subcategories stay consistent and sync', options, () => withAccounts(async (db, a, b) => {
  const food = await add(db, a, 'categories', { name: 'Food', income: false, colour: '#00aa00', position: 2 });
  const snacks = await add(db, a, 'categories', { name: 'Snacks', income: false, parent_category_id: food });
  const salary = await add(db, a, 'categories', { name: 'Salary', income: true });
  const dollars = await add(db, a, 'wallets', { name: 'Dollars', currency: 'USD' });
  const goal = await add(db, a, 'objectives',
    { type: 'goal', name: 'Laptop', target_amount: '500000', currency: 'RWF', wallet_id: '0' });
  const loan = await add(db, a, 'objectives',
    { type: 'loan', name: 'Friend', target_amount: '20000', currency: 'RWF', wallet_id: '0' });
  const monthly = { name: 'Monthly', amount: '100000', currency: 'RWF', wallet_id: '0', start_at: at,
    end_at: '2027-01-10T15:00:00Z', period_unit: 'month', period_length: 1, wallet_ids: ['0'], category_ids: [food],
    filters: { include_income: false } };
  const budget = await add(db, a, 'budgets', monthly);
  const limit = { budget_id: budget, category_id: food, wallet_id: '0', amount: '30000' };
  const limitId = await add(db, a, 'category-limits', limit);
  const titleId = await add(db, a, 'associated-titles', { category_id: food, title: 'Sample Shop', exact_match: true });
  const expense = { wallet_id: '0', category_id: food, subcategory_id: snacks, amount: '-1000', currency: 'RWF',
    income: false, title: 'Lunch', occurred_at: at, objective_id: goal, budget_id: budget };
  const lunch = await add(db, a, 'transactions', expense);

  const reject = async (resource: Resource, record: object, code = 'invalid_input') =>
    assert.rejects(mutate(db, a, resources[resource], 'POST', undefined, create(record)),
      (error: { code?: string; name: string }) => error.code === code || (code === 'invalid_input' && error.name === 'ZodError'),
      `${resource} ${JSON.stringify(record)}`);
  await reject('categories', { name: 'Deep', income: false, parent_category_id: snacks });
  await reject('categories', { name: 'Wrong way', income: true, parent_category_id: food });
  await reject('budgets', { ...monthly, category_ids: [salary] });
  await reject('budgets', { ...monthly, wallet_ids: [dollars] });
  await reject('budgets', { ...monthly, amount: '10.50' });
  await reject('budgets', { ...monthly, excluded_category_ids: [food] });
  await reject('budgets', { ...monthly, period_length: null });
  await reject('category-limits', { ...limit, wallet_id: dollars });
  await reject('category-limits', limit, 'already_exists');
  await reject('associated-titles', { category_id: food, title: 'sample shop', exact_match: true }, 'already_exists');
  await reject('transactions', { ...expense, subcategory_id: food });
  await reject('transactions', { ...expense, objective_id: loan });
  await reject('transactions', { ...expense, paid: true, skipped: true });
  await reject('transactions', { ...expense, transfer_id: randomUUID() });
  await reject('scanner-drafts', { name: 'Email' });
  await assert.rejects(mutate(db, b, 'associated_title', 'POST', undefined,
    create({ category_id: food, title: 'Other account' })), { code: 'invalid_input' });
  await assert.rejects(mutate(db, b, 'budget', 'PATCH', budget, edit({ name: 'Mine' })), { code: 'not_found' });

  const renamed = await mutate(db, a, 'budget', 'PATCH', budget, edit({ name: 'Renamed', excluded_transaction_ids: [lunch] }));
  assert.ok('record' in renamed);
  assert.deepEqual((({ name, category_ids, excluded_transaction_ids, version }) =>
    ({ name, category_ids, excluded_transaction_ids, version }))(renamed.record as Record<string, unknown>),
  { name: 'Renamed', category_ids: [food], excluded_transaction_ids: [lunch], version: '2' });
  await assert.rejects(mutate(db, a, 'budget', 'PATCH', budget, edit({ currency: 'USD', wallet_id: dollars }, '2')), { code: 'invalid_input' });
  for (const [entity, id, version] of [['objective', goal, '1'], ['budget', budget, '2'], ['category', food, '1'],
    ['category', snacks, '1'], ['wallet', '0', '1']] as const) {
    await assert.rejects(mutate(db, a, entity, 'DELETE', id, remove(version)), { code: 'in_use' }, entity);
  }
  await assert.rejects(mutate(db, a, 'category', 'PATCH', snacks, edit({ parent_category_id: null })), { code: 'in_use' });

  // A deleted exclusion never blocks editing its budget, but cannot be added.
  const gone = await add(db, a, 'transactions', { ...expense, objective_id: null, budget_id: null });
  const side = await add(db, a, 'budgets', { ...monthly, category_ids: [], excluded_transaction_ids: [gone] });
  await mutate(db, a, 'transaction', 'DELETE', gone, remove());
  await mutate(db, a, 'budget', 'PATCH', side, edit({ name: 'Side' }));
  await mutate(db, a, 'budget', 'PATCH', side, edit({ excluded_transaction_ids: [] }, '2'));
  await assert.rejects(mutate(db, a, 'budget', 'PATCH', side, edit({ excluded_transaction_ids: [gone] }, '3')), { code: 'invalid_input' });

  // Moving to another category drops the old subcategory.
  await mutate(db, a, 'transaction', 'PATCH', lunch, edit({ category_id: 'uncategorized', objective_id: null, budget_id: null }));
  assert.equal((await listRows(db, a, 'transaction', lunch))[0].subcategory_id, undefined);
  const removed = await mutateAll(db, a, 'budget', 'DELETE', budget, remove('2'));
  assert.deepEqual(removed.map(change => [change.entity, change.id, change.op]),
    [['category_limit', limitId, 'delete'], ['budget', budget, 'delete']]);
  await mutate(db, a, 'category', 'DELETE', snacks, remove());
  const cleared = await mutateAll(db, a, 'category', 'DELETE', food, remove());
  assert.deepEqual(cleared.map(change => change.id), [titleId, food]);

  const setting = { ...op(), value: 'dark' };
  const saved = await setSetting(db, a, 'theme', setting);
  assert.deepEqual(await setSetting(db, a, 'theme', setting), saved);
  assert.equal((await setSetting(db, a, 'theme', { ...op(), value: 'light' })).version, '2');
  await assert.rejects(setSetting(db, a, 'sync_cursor', { ...op(), value: '5' }), { code: 'not_found' });
  await assert.rejects(setSetting(db, a, 'theme', { ...op(), value: 'neon' }), { name: 'ZodError' });
  await assertSynced(db, a);
  assert.equal((await bootstrap(db, b)).cursor, '3');
}));

test('a batch applies in order, replays exactly and rolls back whole', options, () => withAccounts(async (db, a) => {
  const category = randomUUID(), entry = randomUUID();
  const spend = { category_id: category, wallet_id: '0', amount: '-500', currency: 'RWF', income: false, title: 'A', occurred_at: at };
  const batch = { ...op(), commands: [
    { method: 'create', resource: 'categories', id: category, record: { name: 'Trips', income: false } },
    { method: 'create', resource: 'transactions', id: entry, record: spend },
    { method: 'create', resource: 'transactions', record: { ...spend, title: 'B' } },
    { method: 'update', resource: 'transactions', id: entry, expected_version: '1', record: { paid: false } },
  ] };
  const [first, replay] = await Promise.all([mutateBatch(db, a, batch), mutateBatch(db, a, batch)]);
  assert.deepEqual(first, replay);
  assert.deepEqual(first.map(change => change.entity), ['category', 'transaction', 'transaction', 'transaction']);
  await assert.rejects(mutateBatch(db, a, { ...batch, commands: batch.commands.slice(0, 3) }), { code: 'operation_conflict' });
  const { cursor } = await bootstrap(db, a);
  const good = { method: 'update', resource: 'transactions', id: entry, expected_version: '2', record: { title: 'Changed' } };
  for (const [bad, code] of [
    [{ method: 'create', resource: 'transactions', record: { ...spend, category_id: 'missing' } }, 'invalid_input'],
    [{ method: 'delete', resource: 'categories', id: category, expected_version: '1' }, 'in_use'],
    [{ method: 'update', resource: 'wallets', id: '0', expected_version: '9', record: { name: 'Old tab' } }, 'version_conflict'],
    [{ method: 'create', resource: 'categories', id: category, record: { name: 'Again', income: false } }, 'already_exists'],
  ] as const) {
    await assert.rejects(mutateBatch(db, a, { ...op(), commands: [good, bad] }), { code });
  }
  assert.equal((await bootstrap(db, a)).cursor, cursor);
  assert.equal((await listRows(db, a, 'transaction', entry))[0].title, 'A');
  await assertSynced(db, a);
}));

test('transfers net to zero and corrections land on the stated balance', options, () => withAccounts(async (db, a) => {
  const savings = await add(db, a, 'wallets', { name: 'Savings', currency: 'RWF' });
  const dollars = await add(db, a, 'wallets', { name: 'Dollars', currency: 'USD' });
  const pay = { wallet_id: '0', currency: 'RWF', occurred_at: at };
  await add(db, a, 'transactions', { ...pay, title: 'Income', amount: '10000', income: true, category_id: 'uncategorized-income' });
  await add(db, a, 'transactions', { ...pay, title: 'Expense', amount: '-1000', income: false, category_id: 'uncategorized' });
  const move = { from_wallet_id: '0', to_wallet_id: savings, currency: 'RWF', amount: '2000', occurred_at: at };
  const request = create(move);
  const made = await mutateAll(db, a, 'transfer', 'POST', undefined, request);
  assert.deepEqual(await mutateAll(db, a, 'transfer', 'POST', undefined, request), made);
  assert.deepEqual([await paidBalance(db, a, '0'), await paidBalance(db, a, savings)], [7000n, 2000n]);
  const legs = (await listRows(db, a, 'transaction')).filter(row => row.transfer_id);
  assert.deepEqual(legs.map(leg => [leg.transfer_side, leg.category_id]).sort(), [['credit', '0-income'], ['debit', '0']]);
  const id = legs[0].transfer_id!;
  for (const method of ['PATCH', 'DELETE'] as const) {
    await assert.rejects(mutate(db, a, 'transaction', method, legs[0].id, method === 'PATCH' ? edit({ title: 'One side' }) : remove()),
      { code: 'linked_transfer' });
  }
  for (const bad of [{ ...move, to_wallet_id: dollars }, { ...move, to_wallet_id: '0' }, { ...move, amount: '-5' }]) {
    await assert.rejects(mutateAll(db, a, 'transfer', 'POST', undefined, create(bad)));
  }
  await mutateAll(db, a, 'transfer', 'PATCH', id, edit({ amount: '2500' }));
  await assert.rejects(mutateAll(db, a, 'transfer', 'PATCH', id, edit({ amount: '1' })), { code: 'version_conflict' });
  assert.deepEqual([await paidBalance(db, a, '0'), await paidBalance(db, a, savings)], [6500n, 2500n]);
  await mutateAll(db, a, 'transfer', 'DELETE', id, remove('2'));
  assert.deepEqual([await paidBalance(db, a, '0'), await paidBalance(db, a, savings)], [9000n, 0n]);

  const correct = { ...op(), record: { wallet_id: '0', balance: '7500', occurred_at: at } };
  assert.deepEqual(await correctBalance(db, a, correct), await correctBalance(db, a, correct));
  assert.equal(await paidBalance(db, a, '0'), 7500n);
  await assert.rejects(correctBalance(db, a, { ...correct, ...op() }), { code: 'invalid_input' });
  await correctBalance(db, a, { ...op(), record: { ...correct.record, balance: '8000' } });
  assert.equal(await paidBalance(db, a, '0'), 8000n);
  await assert.rejects(mutate(db, a, 'category', 'DELETE', '0', remove()), { code: 'reserved' });
  await assertSynced(db, a);
}));

test('a wallet stays while a working phone posts to it', options, () => withAccounts(async (db, a) => {
  const devices = createDeviceService(db, randomUUID());
  const wallet = await add(db, a, 'wallets', { name: 'Phone money', currency: 'RWF' });
  const issue = async () => (await devices.issue(a, { name: 'Phone', source: 'MoMo', wallet_id: wallet })).device.id;
  const [revoked, expired] = [await issue(), await issue()];
  await devices.revoke(a, revoked);
  await assert.rejects(mutate(db, a, 'wallet', 'DELETE', wallet, remove()), { code: 'in_use' });
  await db.update(smsDevices).set({ createdAt: new Date(0), expiresAt: new Date(1000) })
    .where(eq(smsDevices.id, expired));
  await mutate(db, a, 'wallet', 'DELETE', wallet, remove());
}));

test('one server-owned entry exists per due date across retries and parallel opens', options, () => withAccounts(async (db, a) => {
  const entries = async (id: string) => (await listRows(db, a, 'transaction')).filter(row => row.recurrence_id === id)
    .sort((x, y) => x.original_due_at! < y.original_due_at! ? -1 : 1);
  const dues = async (id: string) => (await entries(id)).map(row => row.original_due_at);
  // 01:30 on the 31st in Kigali is still the 30th in UTC.
  const rent = { title: 'Rent', wallet_id: '0', category_id: 'uncategorized', amount: '-50000', currency: 'RWF', income: false,
    period_unit: 'month', period_length: 1, starts_at: '2099-01-30T23:30:00Z' };
  const request = create(rent);
  const [made, again] = await Promise.all([0, 1].map(() => mutate(db, a, 'recurrence', 'POST', undefined, request)));
  assert.deepEqual(made, again);
  const id = made.id;
  assert.deepEqual(await dues(id), ['2099-01-30T23:30:00.000Z']);
  const open = (now: string) => Promise.all([0, 1, 2].map(() => runDue(db, a, new Date(now))));
  await open('2099-01-30T23:00:00Z');
  assert.equal((await dues(id)).length, 1);
  await open('2099-01-31T00:00:00Z');
  await open('2099-01-31T00:00:00Z');
  assert.deepEqual(await dues(id), ['2099-01-30T23:30:00.000Z', '2099-02-27T23:30:00.000Z']);
  await open('2099-04-15T00:00:00Z');
  assert.deepEqual((await dues(id)).slice(2),
    ['2099-03-30T23:30:00.000Z', '2099-04-29T23:30:00.000Z']);
  assert.equal(await paidBalance(db, a, '0'), 0n);

  // Paying or deleting an entry never makes a second one for the same date.
  const [first, second] = await entries(id);
  await mutate(db, a, 'transaction', 'PATCH', first.id, edit({ paid: true }));
  await mutate(db, a, 'transaction', 'DELETE', second.id, remove());
  await open('2099-04-16T00:00:00Z');
  assert.equal((await entries(id)).length, 3);
  assert.equal(await paidBalance(db, a, '0'), -50000n);

  const salary = await add(db, a, 'categories', { name: 'Salary', income: true });
  await assert.rejects(mutate(db, a, 'transaction', 'PATCH', first.id,
    edit({ income: true, amount: '50000', category_id: salary }, '2')), { status: 422 });
  const dollars = await add(db, a, 'wallets', { name: 'Dollars', currency: 'USD' });
  await assert.rejects(mutate(db, a, 'transaction', 'PATCH', first.id,
    edit({ wallet_id: dollars, currency: 'USD' }, '2')), { status: 422 });

  const schedule = (await listRows(db, a, 'recurrence', id))[0];
  for (const patch of [{ starts_at: at }, { period_length: 2 }, { next_at: at }]) {
    await assert.rejects(mutate(db, a, 'recurrence', 'PATCH', id, edit(patch, schedule.version)));
  }
  await mutate(db, a, 'recurrence', 'PATCH', id, edit({ amount: '-60000' }, schedule.version));
  assert.deepEqual((await entries(id)).map(row => row.amount), ['-50000', '-60000', '-60000']);
  await mutate(db, a, 'recurrence', 'DELETE', id, remove(String(BigInt(schedule.version) + 1n)));
  // The paid entry stays. Unpaid future ones go with the schedule.
  assert.deepEqual((await entries(id)).map(row => row.id), [first.id]);
  await open('2100-01-01T00:00:00Z');
  assert.equal((await entries(id)).length, 1);

  const ending = await add(db, a, 'recurrences', { ...rent, period_unit: 'week', starts_at: '2099-01-01T08:00:00Z',
    ends_at: '2099-01-15T08:00:00Z' });
  await open('2099-06-01T00:00:00Z');
  await open('2099-06-01T00:00:00Z');
  assert.equal((await dues(ending)).length, 3);
  assert.equal((await listRows(db, a, 'recurrence', ending))[0].active, false);

  // A long gap is filled in bounded steps without losing or repeating a day.
  const daily = await add(db, a, 'recurrences', { ...rent, period_unit: 'day', starts_at: '2099-01-01T08:00:00Z' });
  for (let run = 0; run < 4; run++) await open('2099-08-01T09:00:00Z');
  const days = await dues(daily);
  assert.equal(days.length, 214);
  assert.equal(new Set(days).size, 214);
  assert.equal(days.at(-1), '2099-08-02T08:00:00.000Z');
  const rows = await db.select().from(transactions).where(and(eq(transactions.userId, a), eq(transactions.recurrenceId, daily)));
  assert.equal(rows.length, 214);
  await assertSynced(db, a);
}));
