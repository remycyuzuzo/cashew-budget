import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceService } from '../src/auth/devices';
import { connect, type Database } from '../src/db/client';
import {
  changes, loginAttempts, pendingJobs, smsDeduplication, smsImportLinks, smsReceipts, transactions, user,
} from '../src/db/schema';
import { listRows, mutate } from '../src/ledger/ledger';
import { bootstrap, changesAfter } from '../src/ledger/sync';
import { createInbox, createInboxCipher } from '../src/payments/inbox';
import { createJobs } from '../src/payments/jobs';
import { createProcessor } from '../src/payments/process';

const { submission } = JSON.parse(readFileSync('../contracts/examples/payment.json', 'utf8'));
const connectionString = process.env.TEST_DATABASE_URL;

test('a stored SMS becomes exactly one correctable expense',
  { skip: !connectionString && 'Requires a disposable cashew_test database' }, async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const db = connect(connectionString!);
    const owner = randomUUID();
    const cipher = createInboxCipher({
      SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'), SMS_FINGERPRINT_KEY: randomUUID(),
    });
    const inbox = createInbox(db, cipher);
    const processor = createProcessor(db, cipher);
    const { run } = createJobs(db, processor, async () => undefined);
    let device = { owner, device_id: '', source: 'MoMo' };
    const deliver = async (message: string = submission.message) =>
      (await inbox.accept(device, { ...submission, delivery_id: randomUUID(), message })).receipt_id;
    const receipt = async (id: string) => (await db.select().from(smsReceipts)
      .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, id))))[0];
    const ledger = () => listRows(db, owner, 'transaction');
    const count = async (table: typeof transactions | typeof smsImportLinks | typeof smsDeduplication) =>
      (await db.select().from(table).where(eq(table.userId, owner))).length;
    const cursor = async () => (await db.select().from(changes).where(eq(changes.userId, owner))).length;

    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values({ id: owner, name: 'Synthetic', email: `${owner}@example.invalid` });
      await bootstrap(db, owner);
      const issued = await createDeviceService(db, randomUUID())
        .issue(owner, { name: 'Phone', source: 'MoMo', wallet_id: '0' });
      device = { ...device, device_id: issued.device.id };

      // A failure before commit leaves no partial result, and the claim expires.
      const first = await deliver();
      const before = await cursor();
      const failing: Database = Object.create(db);
      failing.transaction = ((run: Parameters<Database['transaction']>[0]) => db.transaction(async tx => {
        await run(tx);
        throw new Error('connection lost');
      })) as Database['transaction'];
      const claimed = await processor.claim(first);
      assert.ok(claimed);
      await assert.rejects(createProcessor(failing, cipher).post(claimed), /connection lost/);
      assert.deepEqual([await count(transactions), await count(smsImportLinks),
        await count(smsDeduplication), await cursor()], [0, 0, 0, before]);
      assert.equal((await receipt(first)).state, 'processing');
      assert.equal(await run(first), null, 'A live lease blocks a second processor');
      await db.update(pendingJobs).set({ leaseExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(pendingJobs.receiptId, first));

      const outcomes = await Promise.all(Array.from({ length: 4 }, () => run(first)));
      assert.deepEqual(outcomes.filter(Boolean), ['posted']);
      assert.equal(await processor.post(claimed), null, 'The expired lease can no longer post');
      const [row, ...extra] = await ledger();
      assert.equal(extra.length, 0);
      assert.ok('amount' in row);
      assert.deepEqual({ ...row, id: '' }, {
        id: '', version: '1', wallet_id: '0', category_id: 'uncategorized',
        title: 'Sample Shop 1234567', note: '', amount: '-1000', currency: 'RWF', income: false,
        paid: true, occurred_at: '2026-12-10T15:19:31.000Z', source: 'sms', needs_review: true, fee: '0',
      });
      assert.equal(await cursor(), before + 2);
      const provenance = {
        id: row.id, version: '1', receipt_id: first, sender: 'MoMo', received_at: '2026-12-10T15:20:00.000Z',
        template: 'momo-payment-v1', strategy: 'fallback', contact_id: null, rule_id: null, rule_version: null,
      };
      const page = await changesAfter(db, owner, String(before));
      assert.deepEqual(page.changes, [
        { op: 'upsert', entity: 'transaction', id: row.id, version: '1', record: row },
        { op: 'upsert', entity: 'sms_import', id: row.id, version: '1', record: provenance },
      ]);
      assert.deepEqual((await bootstrap(db, owner)).sms_imports, [provenance]);
      const posted = await receipt(first);
      assert.deepEqual([posted.state, posted.bodyCiphertext], ['posted', null]);
      const [link] = await db.select().from(smsImportLinks).where(eq(smsImportLinks.userId, owner));
      assert.deepEqual([link.receiptId, link.transactionId, (link.matchedReason as { template: string }).template],
        [first, row.id, 'momo-payment-v1']);

      // The same provider reference under new delivery IDs, processed together.
      const copies = await Promise.all([deliver(), deliver()]);
      assert.deepEqual(await Promise.all(copies.map(run)), ['duplicate', 'duplicate']);

      // A correction and then a deletion both survive further deliveries.
      const { id: groceries } = await mutate(db, owner, 'category', 'POST', undefined,
        { operation_id: randomUUID(), record: { name: 'Groceries', income: false } });
      await mutate(db, owner, 'transaction', 'PATCH', row.id,
        { operation_id: randomUUID(), expected_version: '1', record: { category_id: groceries } });
      assert.equal(await run(first), null);
      assert.equal(await run(await deliver()), 'duplicate');
      const [corrected] = await ledger();
      assert.ok('amount' in corrected);
      assert.deepEqual([corrected.category_id, corrected.needs_review, corrected.source, corrected.version],
        [groceries, false, 'sms', '2']);
      assert.deepEqual((await bootstrap(db, owner)).sms_imports, [provenance], 'A correction keeps its origin');
      await mutate(db, owner, 'transaction', 'DELETE', row.id,
        { operation_id: randomUUID(), expected_version: '2' });
      assert.equal(await run(await deliver()), 'duplicate');
      assert.equal((await ledger()).length, 0);
      assert.deepEqual((await bootstrap(db, owner)).sms_imports, []);

      // Anything uncertain waits for review without touching totals.
      const settled = await cursor();
      const variant = (from: string, to: string) =>
        submission.message.replace('TEST00001', randomUUID()).replace(from, to);
      for (const [message, code] of [
        [variant('was completed', 'has failed'), 'non_payment'],
        [variant('1,000 RWF', '10.50 USD').replace('Fee 0 RWF', 'Fee 0 USD'), 'currency_mismatch'],
        [variant('2026-12-10', '2026-02-31'), 'missing_required_field'],
        ['Hello, see you tomorrow', 'no_template'],
      ]) {
        const id = await deliver(message);
        assert.equal(await run(id), 'needs_review', message);
        const stored = await receipt(id);
        assert.equal(stored.errorCode, code, message);
        assert.equal(cipher.open(owner, id, stored), message);
      }
      assert.deepEqual([(await ledger()).length, await cursor()], [0, settled]);

      // A known fee is part of the expense. Copies and recategorization keep it.
      const withFee = variant('Fee 0 RWF', 'Fee 50 RWF');
      const feeReceipt = await deliver(withFee);
      assert.equal(await run(feeReceipt), 'posted');
      assert.equal(await run(await deliver(withFee)), 'duplicate');
      const [charged] = await ledger();
      assert.ok('amount' in charged);
      assert.deepEqual([charged.amount, charged.fee], ['-1050', '50']);
      const [stored] = await db.select().from(smsImportLinks).where(eq(smsImportLinks.receiptId, feeReceipt));
      assert.equal((stored.matchedReason as { principal: string }).principal, '1000');
      await mutate(db, owner, 'transaction', 'PATCH', charged.id,
        { operation_id: randomUUID(), expected_version: '1', record: { category_id: groceries } });
      const [kept] = await ledger();
      assert.ok('amount' in kept);
      assert.deepEqual([kept.amount, kept.fee, kept.category_id], ['-1050', '50', groceries]);
      await mutate(db, owner, 'transaction', 'DELETE', charged.id, { operation_id: randomUUID(), expected_version: '2' });

      // A deleted fallback category is replaced, not revived.
      await mutate(db, owner, 'category', 'DELETE', 'uncategorized',
        { operation_id: randomUUID(), expected_version: '1' });
      assert.equal(await run(await deliver(variant('Fee 0 RWF', 'Thanks'))), 'posted');
      const [fresh] = await ledger();
      assert.ok('amount' in fresh);
      assert.deepEqual([fresh.fee, fresh.amount], [null, '-1000']);
      assert.notEqual(fresh.category_id, 'uncategorized');
      const names = (await listRows(db, owner, 'category')).filter(c => 'name' in c && c.name === 'Uncategorized');
      assert.equal(names.length, 2);
    } finally {
      await db.delete(user).where(eq(user.id, owner));
      await db.delete(loginAttempts).where(eq(loginAttempts.key, 'sms:' + device.device_id));
      await db.$client.end();
    }
  });
