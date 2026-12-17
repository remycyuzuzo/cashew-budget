import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020';
import formats from 'ajv-formats';
import { eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { parse } from 'yaml';
import { connect } from '../src/db/client';
import { deletionHistory, importBatches, importBatchRecords, user } from '../src/db/schema';
import { mutate } from '../src/ledger/commands';
import {
  activateImport, cancelImport, excludeRows, getImport, stageRows, startImport, validateImport,
} from '../src/ledger/import';
import { planImport, sourceTables, stageRow, type SourceTable } from '../src/ledger/import-plan';
import { runDue } from '../src/ledger/recurring';
import { bootstrap, changesAfter } from '../src/ledger/sync';

type Backup = Partial<Record<SourceTable, Record<string, unknown>[]>>;
const unix = (iso: string) => Date.parse(iso) / 1000;
const at = unix('2026-12-01T08:00:00Z');
const day = 86_400;

const wallet = (wallet_pk: string, currency: string) => ({ wallet_pk, name: 'Wallet ' + wallet_pk, colour: null, icon_name: null,
  date_created: at, date_time_modified: at, order: 0, currency, currency_format: null, decimals: 2, home_page_widget_display: '[0]' });
const category = (category_pk: string, income: number, main_category_pk: string | null = null) => ({ category_pk, name: category_pk,
  colour: '#123456', icon_name: 'food.png', emoji_icon_name: null, order: 1, income, main_category_pk, method_added: null });
const entry = (transaction_pk: string, amount: number, more: object = {}) => ({ transaction_pk, paired_transaction_fk: null,
  name: transaction_pk, amount, note: '', category_fk: amount < 0 ? 'food' : 'salary', sub_category_fk: null, wallet_fk: '0',
  date_created: at, date_time_modified: at, original_date_due: at, income: amount < 0 ? 0 : 1, period_length: null,
  reoccurrence: null, end_date: null, type: null, paid: 1, created_another_future_transaction: 0, skip_paid: 0,
  shared_key: null, shared_reference_budget_pk: null, objective_fk: null, objective_loan_fk: null, budget_fks_exclude: null, ...more });
const budget = (budget_pk: string, more: object = {}) => ({ budget_pk, name: 'Monthly', amount: 50000, colour: null, start_date: at,
  end_date: at + 30 * day, wallet_fks: '["0","usd"]', category_fks: '["food","gone"]', category_fks_exclude: null, income: 0,
  archived: 0, added_transactions_only: 0, period_length: 1, reoccurrence: 3, pinned: 1, order: 0, wallet_fk: '0',
  budget_transaction_filters: '[5,2]', is_absolute_spending_limit: 0, ...more });

// The balances match qa/ledger.json: 7,000 and 2,000 RWF paid, 12.50 USD paid
// and 500 RWF still upcoming.
const backup: Backup = {
  wallets: [wallet('0', 'rwf'), wallet('savings', 'rwf'), wallet('usd', 'usd')],
  categories: [category('0', 0), category('food', 0), category('snacks', 0, 'food'), category('salary', 1)],
  objectives: [
    { objective_pk: 'trip', type: 0, name: 'Trip', amount: 90000, order: 0, colour: null, end_date: null, icon_name: null,
      emoji_icon_name: null, income: 0, pinned: 1, archived: 0, wallet_fk: '0' },
    { objective_pk: 'friend', type: 1, name: 'Friend', amount: -1, order: 1, colour: null, end_date: null, icon_name: null,
      emoji_icon_name: null, income: 1, pinned: 1, archived: 0, wallet_fk: '0' },
  ],
  budgets: [budget('monthly'), budget('empty', { amount: 0 })],
  category_budget_limits: [
    { category_limit_pk: 'limit', category_fk: 'food', budget_fk: 'monthly', amount: 20000, wallet_fk: '0' },
    { category_limit_pk: 'limit-copy', category_fk: 'food', budget_fk: 'monthly', amount: 10000, wallet_fk: '0' },
  ],
  associated_titles: [
    { associated_title_pk: 'title', category_fk: 'food', title: 'Sample Shop', order: 0, is_exact_match: 0 },
    { associated_title_pk: 'title-copy', category_fk: 'food', title: 'sample shop', order: 1, is_exact_match: 0 },
  ],
  transactions: [
    entry('income', 10000), entry('lunch', -1000, { sub_category_fk: 'snacks', objective_fk: 'trip', budget_fks_exclude: '["monthly"]' }),
    entry('out', -2000, { category_fk: '0' }),
    entry('in', 2000, { category_fk: '0', wallet_fk: 'savings', paired_transaction_fk: 'out' }),
    entry('dollars', 12.500000001, { wallet_fk: 'usd' }),
    // A settled loan is unpaid. Borrowed money is positive in an expense category.
    entry('borrowed', 700, { category_fk: 'food', type: 4, paid: 0, objective_loan_fk: 'friend' }),
    entry('repaid', -700, { type: 3, paid: 0 }),
    entry('rent', -400, { type: 2, reoccurrence: 3, period_length: 1, created_another_future_transaction: 1, paid: 0, skip_paid: 1,
      date_created: at - 31 * day, original_date_due: at - 31 * day }),
    entry('rent::predict::1', -500, { type: 2, reoccurrence: 3, period_length: 1, paid: 0 }),
    entry('nothing', 0),
  ],
  app_settings: [{ settings_pk: 0, date_updated: at,
    settings_json: JSON.stringify({ theme: 'black', firstDayOfWeek: 1, locale: 'System', secretToken: 'synthetic-secret', selectedWalletPk: '0' }) }],
  scanner_templates: [{ scanner_template_pk: 'scanner', template_name: 'Bank mail', contains: 'Paid', title_transaction_before: 'to',
    title_transaction_after: '.', amount_transaction_before: 'Paid', amount_transaction_after: 'to', default_category_fk: 'food',
    wallet_fk: '0', ignore: 0 }],
  delete_logs: [
    { delete_log_pk: randomUUID(), entry_pk: 'old-entry', type: 4, date_time_modified: at },
    { delete_log_pk: 'legacy-key', entry_pk: 'food', type: 1, date_time_modified: at },
  ],
};
const counts = (data: Backup) => Object.fromEntries(sourceTables.map(name => [name, data[name]?.length ?? 0]));
const plan = (data: Backup) => planImport(Object.entries(data).flatMap(([table, rows]) =>
  rows.map(row => ({ table: table as SourceTable, payload: stageRow(table as SourceTable, row).payload }))), new Date('2026-12-16T00:00:00Z'));

test('backup rows convert exactly and every exception is reported', () => {
  const { inserts, issues, skipped, balances } = plan(backup);
  assert.deepEqual(issues.filter(issue => issue.level === 'error'), []);
  assert.deepEqual(issues.map(issue => `${issue.source_id}:${issue.code}`).filter(key => !key.startsWith('legacy')).sort(), [
    'empty:zero_amount', 'food:category_copied_for_direction', 'limit-copy:duplicate', 'monthly:budget_wallet_currency',
    'monthly:stale_reference', 'nothing:zero_amount', 'title-copy:duplicate']);
  assert.ok(skipped.has('delete_logs/legacy-key'));
  assert.deepEqual(balances.map(({ wallet_id, paid, upcoming, matches }) => [wallet_id, paid.source, paid.target, upcoming.target, matches]), [
    ['0', '7000', '7000', '-900', true], ['savings', '2000', '2000', '0', true], ['usd', '12.50', '12.50', '0.00', true]]);
  const row = (id: string) => inserts.transactions.find(item => item.id === id)!;
  assert.deepEqual([row('out').transferSide, row('in').transferSide, row('in').categoryId], ['debit', 'credit', '0-income']);
  assert.equal(row('out').transferId, row('in').transferId);
  assert.deepEqual([row('borrowed').kind, row('borrowed').categoryId, row('borrowed').objectiveLoanId], ['debt', 'food-income', 'friend']);
  assert.equal(row('rent').recurrenceId, row('rent::predict::1').recurrenceId);
  assert.equal(row('rent').skipped, true);
  assert.equal(inserts.recurrenceSchedules.length, 1);
  assert.deepEqual(inserts.accountSettings, [{ key: 'theme', value: 'dark' }, { key: 'first_day_of_week', value: 1 }]);
  assert.ok(!JSON.stringify(stageRow('app_settings', backup.app_settings![0])).includes('synthetic-secret'));

  // A repeating transfer stays a transfer, because a schedule would edit one side.
  const both = plan({ ...backup, transactions: backup.transactions!.map(item => ['out', 'in'].includes(item.transaction_pk as string)
    ? { ...item, type: 2, reoccurrence: 3, period_length: 1, paid: 0 } : item) });
  assert.deepEqual(both.issues.filter(issue => issue.code === 'repeat_dropped').map(issue => issue.source_id).sort(), ['in', 'out']);
  assert.equal(both.inserts.recurrenceSchedules.length, 1);
  assert.ok(both.inserts.transactions.filter(item => item.transferId).every(item => !item.recurrenceId));

  const codes = (data: Backup) => plan({ ...backup, ...data }).issues.filter(issue => issue.level === 'error')
    .map(issue => `${issue.source_id}:${issue.code}`);
  const more = (row: object) => ({ transactions: [...backup.transactions!, row as Record<string, unknown>] });
  assert.deepEqual(codes(more(entry('lost', -5, { category_fk: 'gone' }))), ['lost:missing_reference']);
  assert.deepEqual(codes(more(entry('lost', -5, { wallet_fk: 'gone' }))), ['lost:missing_reference']);
  assert.deepEqual(codes(more(entry('lost', -5, { objective_fk: 'gone' }))), ['lost:missing_reference']);
  assert.deepEqual(codes({ wallets: [...backup.wallets!, wallet('eur', 'eur')] }), ['eur:unsupported_currency']);
  assert.throws(() => stageRow('transactions', { ...entry('bad', -5), amount: '5' }), { name: 'ZodError' });
  const rounded = plan({ ...backup, ...more(entry('cents', -10.5)) });
  assert.ok(rounded.issues.some(issue => issue.source_id === 'cents' && issue.code === 'amount_rounded'));
  assert.equal(rounded.balances[0].matches, false);
});

const url = process.env.TEST_DATABASE_URL;
test('a staged import resumes, refuses bad references and activates once',
  { skip: !url && 'Requires disposable PostgreSQL' }, async () => {
    const target = new URL(url!);
    assert.ok(['localhost', '127.0.0.1'].includes(target.hostname));
    assert.equal(target.pathname, '/cashew_test');
    assert.equal(target.search, '');
    const { components } = parse(readFileSync('../contracts/openapi.yaml', 'utf8'));
    const ajv = new Ajv({ strict: false, allErrors: true });
    formats(ajv);
    const conforms = (schema: string, value: unknown) => {
      const validate = ajv.compile({ components, $ref: '#/components/schemas/' + schema });
      assert.ok(validate(value), ajv.errorsText(validate.errors));
    };
    const db = connect(url!);
    const a = randomUUID(), b = randomUUID();
    const start = (data: Backup, fingerprint: string) => startImport(db, a,
      { source_schema: 46, source_fingerprint: fingerprint, counts: counts(data) });
    const send = async (id: string, data: Backup, tables: SourceTable[] = sourceTables) => {
      for (const table of tables) if (data[table]?.length) await stageRows(db, a, id, { table, rows: data[table] });
    };
    const fingerprint = 'a'.repeat(64);
    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values([a, b].map(id => ({ id, name: 'Test', email: id + '@example.invalid' })));
      const before = await bootstrap(db, a);
      const broken = { ...backup, transactions: [...backup.transactions!, entry('orphan', -50, { category_fk: 'gone' })] };
      const { id } = await start(broken, fingerprint);

      // Stopped halfway, then resumed from the same file.
      await send(id, broken, ['wallets', 'categories', 'transactions']);
      const partial = await validateImport(db, a, id);
      assert.equal(partial.status, 'staged');
      assert.ok(partial.report!.issues.some(issue => issue.code === 'incomplete' && issue.table === 'budgets'));
      await assert.rejects(activateImport(db, a, id), { code: 'not_validated' });
      const resumed = await start(broken, fingerprint);
      assert.deepEqual([resumed.id, resumed.received.wallets, resumed.received.budgets], [id, 3, 0]);
      await send(id, broken);
      await send(id, broken);
      assert.deepEqual((await getImport(db, a, id)).received, counts(broken));

      const refused = await validateImport(db, a, id);
      conforms('Import', refused);
      assert.deepEqual(refused.report!.issues.filter(issue => issue.level === 'error'),
        [{ level: 'error', table: 'transactions', source_id: 'orphan', code: 'missing_reference' }]);
      await assert.rejects(activateImport(db, a, id), { code: 'not_validated' });
      assert.deepEqual(await bootstrap(db, a), before);
      for (const call of [getImport, validateImport, activateImport, cancelImport]) {
        await assert.rejects(call(db, b, id), { code: 'not_found' });
      }

      await excludeRows(db, a, id, { table: 'transactions', source_ids: ['orphan'] });
      const ready = await validateImport(db, a, id);
      assert.equal(ready.status, 'validated');
      assert.deepEqual(ready.report!.tables.transactions, { expected: 11, received: 11, excluded: 1, skipped: 1, imported: 9 });
      assert.deepEqual(await bootstrap(db, a), before);

      const [first, again] = await Promise.all([activateImport(db, a, id), activateImport(db, a, id)]);
      assert.equal(first.status, 'committed');
      assert.deepEqual(first, again);
      assert.deepEqual(await start(broken, fingerprint), first);
      for (const late of [send(id, backup, ['wallets']), validateImport(db, a, id), cancelImport(db, a, id)]) {
        await assert.rejects(late, { code: 'import_committed' });
      }

      await assert.rejects(changesAfter(db, a, before.cursor), { status: 410 });
      const after = await bootstrap(db, a);
      conforms('Bootstrap', after);
      const paid = (id: string) => after.transactions.filter(row => row.wallet_id === id && row.paid)
        .reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100;
      assert.deepEqual([paid('0'), paid('savings'), paid('usd')], [7000, 2000, 12.5]);
      assert.deepEqual([after.wallets.length, after.transactions.length, after.budgets.length, after.category_limits.length,
        after.associated_titles.length, after.objectives.length, after.scanner_drafts.length, after.settings.length],
      [3, 9, 1, 1, 1, 2, 1, 2]);
      assert.equal(after.wallets.find(row => row.id === '0')!.name, 'Wallet 0');
      assert.deepEqual(after.budgets[0].category_ids, ['food']);
      assert.deepEqual(after.budgets[0].excluded_transaction_ids, ['lunch']);
      assert.equal(after.scanner_drafts[0].enabled, false);
      assert.equal((await bootstrap(db, b)).transactions.length, 0);
      const records = await db.select().from(importBatchRecords).where(eq(importBatchRecords.userId, a));
      assert.ok(records.every(row => row.payload === null && row.status !== 'staged'));
      assert.equal((await db.select().from(deletionHistory).where(eq(deletionHistory.userId, a))).length, 1);

      // Imported records behave like any others, and the schedule carries on.
      await mutate(db, a, 'transaction', 'PATCH', 'rent::predict::1',
        { operation_id: randomUUID(), expected_version: '1', record: { paid: true } });
      const opened = new Date(Date.now() + 1000);
      await Promise.all([runDue(db, a, opened), runDue(db, a, opened)]);
      const [schedule] = (await bootstrap(db, a)).recurrences;
      const dues = (await bootstrap(db, a)).transactions.filter(row => row.recurrence_id === schedule.id).map(row => row.original_due_at);
      assert.equal(dues.length, 3);
      assert.equal(new Set(dues).size, 3);
      assert.ok((await changesAfter(db, a, after.cursor)).changes.length >= 3);

      // Another backup of the same budget cannot overwrite live records.
      const second = await start(backup, 'b'.repeat(64));
      await send(second.id, backup);
      const clash = await validateImport(db, a, second.id);
      assert.equal(clash.report!.ready, false);
      assert.ok(clash.report!.issues.some(issue => issue.code === 'id_conflict'));
      assert.ok(clash.report!.issues.some(issue => issue.code === 'wallet_in_use'));
      // Every conflict names a row the owner can leave out, and only once.
      const taken = clash.report!.issues.filter(issue => issue.code === 'id_conflict' && issue.table === 'transactions')
        .map(issue => issue.source_id);
      assert.equal(new Set(taken).size, taken.length);
      assert.ok(taken.includes('rent::predict::1'));
      await excludeRows(db, a, second.id, { table: 'transactions', source_ids: taken });
      assert.ok(!(await validateImport(db, a, second.id)).report!.issues
        .some(issue => issue.code === 'id_conflict' && issue.table === 'transactions'));
      await cancelImport(db, a, second.id);
      assert.equal((await db.select().from(importBatches).where(eq(importBatches.userId, a))).length, 1);
    } finally {
      await db.delete(user).where(inArray(user.id, [a, b]));
      await db.$client.end();
    }
  });
