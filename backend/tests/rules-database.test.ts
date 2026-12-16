import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceService } from '../src/auth/devices';
import { connect } from '../src/db/client';
import { changes, loginAttempts, smsReceipts, user } from '../src/db/schema';
import { listRows, mutate } from '../src/ledger/ledger';
import { bootstrap } from '../src/ledger/sync';
import { createInbox, createInboxCipher } from '../src/payments/inbox';
import { createJobs } from '../src/payments/jobs';
import { createProcessor } from '../src/payments/process';
import { createRuleService } from '../src/payments/rules';

const connectionString = process.env.TEST_DATABASE_URL;

test('contacts and ordered rules classify live payments and record their version',
  { skip: !connectionString && 'Requires a disposable cashew_test database' }, async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const db = connect(connectionString!);
    const [owner, other] = [randomUUID(), randomUUID()];
    const service = createRuleService(db);
    const cipher = createInboxCipher({
      SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'), SMS_FINGERPRINT_KEY: randomUUID() });
    const inbox = createInbox(db, cipher);
    const { run } = createJobs(db, createProcessor(db, cipher), async () => undefined);
    let deviceId = '', reference = 0;
    const text = (shop: string, amount: string, time: string) =>
      `TxId:R${++reference}*S*Your payment of ${amount} RWF to ${shop} was completed at 2026-12-10 ${time}:00. Fee 0 RWF.*EN#`;
    // Delivered the next day: rules must use the payment time.
    const received_at = '2026-12-11T09:00:00+02:00';
    const deliver = async (message: string) => {
      const { receipt_id: id } = await inbox.accept({ owner, device_id: deviceId, source: 'MoMo' },
        { delivery_id: randomUUID(), sender: 'MoMo', received_at, message });
      await run(id);
      const origin = (await bootstrap(db, owner)).sms_imports.find(row => row.receipt_id === id);
      const [receipt] = await db.select().from(smsReceipts).where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, id)));
      const entry = origin && (await listRows(db, owner, 'transaction', origin.id))[0];
      return { origin, reason: receipt.errorCode, entry: entry as { category_id: string; needs_review: boolean } | undefined };
    };

    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values([owner, other].map(id => ({ id, name: 'Synthetic', email: `${id}@example.invalid` })));
      await bootstrap(db, owner);
      await bootstrap(db, other);
      const category = async (name: string, income = false) => (await mutate(db, owner, 'category', 'POST', undefined,
        { operation_id: randomUUID(), record: { name, income } })).id;
      const [groceries, dining, transport, salary] =
        [await category('Groceries'), await category('Dining'), await category('Transport'), await category('Salary', true)];
      deviceId = (await createDeviceService(db, randomUUID())
        .issue(owner, { name: 'Phone', source: 'MoMo', wallet_id: '0' })).device.id;

      const market = await service.createContact(owner, { name: 'Green Market', expense_category_id: null,
        income_category_id: null, aliases: [{ provider: 'momo', value: 'Green Market 777', verified: true }] });
      const lunch = {
        name: 'Lunch', direction: 'expense', target_category_id: dining, conditions: [
          { type: 'amount', currency: 'RWF', minimum: '2000', maximum: '8000' },
          { type: 'local_time', start: '11:30', end: '14:00', timezone: 'Africa/Kigali' }],
      };
      const rule = await service.createRule(owner, lunch);
      assert.deepEqual([rule.priority, rule.version, rule.enabled], [10, 1, true]);

      await assert.rejects(service.createRule(other, lunch), { code: 'invalid_input' }, 'Category belongs to another account');
      await assert.rejects(service.createRule(owner, { ...lunch, target_category_id: salary }), { code: 'invalid_input' });
      await assert.rejects(service.createRule(owner, { ...lunch,
        conditions: [{ type: 'contact', contact_id: 'missing' }] }), { code: 'invalid_input' });
      await assert.rejects(service.createContact(owner, { name: 'Copy', expense_category_id: null, income_category_id: null,
        aliases: [{ provider: 'MoMo', value: 'GREEN MARKET 777', verified: true }] }), { code: 'in_use' });
      await assert.rejects(service.editRule(other, rule.rule_id, { expected_version: 1 }), { name: 'ZodError' });
      await assert.rejects(service.deleteRule(other, rule.rule_id, { expected_version: 1 }), { code: 'not_found' });
      await assert.rejects(service.deleteContact(other, market.id, { expected_version: 1 }), { code: 'not_found' });
      assert.deepEqual([await service.rules(other), await service.contacts(other)], [[], []]);

      // Simulation equals the live decision and writes nothing.
      const sample = text('Cafe 12', '2,000', '11:30');
      const before = (await db.select().from(changes).where(eq(changes.userId, owner))).length;
      const simulate = (message: string, rules: unknown = null) =>
        service.simulate(owner, { wallet_id: '0', sender: 'MoMo', received_at, message, rules });
      const simulated = await simulate(sample);
      assert.equal((await db.select().from(changes).where(eq(changes.userId, owner))).length, before);
      assert.ok(simulated.status === 'matched');
      const posted = await deliver(sample);
      assert.equal(posted.entry?.category_id, simulated.matched_reason.category_id);
      assert.deepEqual([posted.origin?.strategy, posted.origin?.rule_id, posted.origin?.rule_version, posted.entry?.needs_review],
        ['rule', rule.rule_id, 1, false]);

      const chosen = async (amount: string, time: string, shop = 'Cafe 12') => {
        const result = await simulate(text(shop, amount, time));
        return result.status === 'matched' ? result.matched_reason.category_id : result.review_reason;
      };
      const grid: string[] = [];
      for (const amount of ['1,999', '2,000', '8,000', '8,001']) {
        for (const time of ['11:29', '11:30', '13:59', '14:00']) if (await chosen(amount, time) === dining) grid.push(`${amount}@${time}`);
      }
      assert.deepEqual(grid, ['2,000@11:30', '2,000@13:59', '8,000@11:30', '8,000@13:59']);

      // A contact mapping beats the matching lunch rule.
      const mapped = await service.editContact(owner, market.id, { expected_version: 1, name: 'Green Market',
        expense_category_id: groceries, income_category_id: null, aliases: market.aliases });
      assert.equal(mapped.version, 2);
      assert.equal(await chosen('2,000', '12:00', 'Green Market 777'), groceries);
      assert.equal(await chosen('2,000', '12:00', 'Green Market 778'), dining);
      assert.equal((await deliver(text('Green Market 777', '2,000', '12:00'))).origin?.contact_id, market.id);

      // Ordering changes the winner, and only a moved rule gets a new version.
      const taxi = await service.createRule(owner, { name: 'Large', direction: 'expense', target_category_id: transport,
        conditions: [{ type: 'amount', currency: 'RWF', minimum: '5000', maximum: null }] });
      assert.equal(taxi.priority, 20);
      assert.equal(await chosen('6,000', '12:00'), dining);
      await assert.rejects(service.orderRules(owner, { rule_ids: [taxi.rule_id] }), { code: 'version_conflict' });
      const ordered = await service.orderRules(owner, { rule_ids: [taxi.rule_id, rule.rule_id] });
      assert.deepEqual(ordered.map(r => [r.name, r.priority, r.version]), [['Large', 10, 2], ['Lunch', 20, 2]]);
      assert.equal(await chosen('6,000', '12:00'), transport);
      assert.equal((await deliver(text('Cafe 12', '6,000', '12:00'))).origin?.rule_version, 2);

      const { rule_id: taxiId, version: _, ...taxiFields } = ordered[0];
      void _;
      await assert.rejects(service.editRule(owner, taxiId, { ...taxiFields, expected_version: 1 }), { code: 'version_conflict' });
      await service.editRule(owner, taxiId, { ...taxiFields, priority: 20, expected_version: 2 });
      const tied = await deliver(text('Cafe 12', '6,000', '12:00'));
      assert.deepEqual([tied.reason, tied.entry], ['rule_tie', undefined]);
      await service.editRule(owner, taxiId, { ...taxiFields, enabled: false, expected_version: 3 });
      assert.equal(await chosen('6,000', '12:00'), dining, 'A disabled rule never wins');

      // Deleting a rule keeps the explanation of earlier payments.
      await service.deleteRule(owner, rule.rule_id, { expected_version: 2 });
      assert.equal((await deliver(text('Cafe 12', '2,000', '12:00'))).entry?.needs_review, true);
      assert.equal((await bootstrap(db, owner)).sms_imports.find(row => row.id === posted.origin?.id)?.rule_id, rule.rule_id);
      await service.deleteContact(owner, market.id, { expected_version: 2 });
      assert.deepEqual((await service.contacts(owner)), []);
      assert.equal((await service.rules(owner)).length, 1);
    } finally {
      await db.delete(user).where(inArray(user.id, [owner, other]));
      await db.delete(loginAttempts).where(eq(loginAttempts.key, 'sms:' + deviceId));
      await db.$client.end();
    }
  });
