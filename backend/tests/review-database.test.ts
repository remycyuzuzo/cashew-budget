import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceService } from '../src/auth/devices';
import { connect } from '../src/db/client';
import { changes, loginAttempts, pendingJobs, smsReceipts, user } from '../src/db/schema';
import { listRows, mutate } from '../src/ledger/ledger';
import { bootstrap } from '../src/ledger/sync';
import { createInbox, createInboxCipher } from '../src/payments/inbox';
import { createJobs } from '../src/payments/jobs';
import { createProcessor } from '../src/payments/process';
import { createReview } from '../src/payments/review';
import { createTemplateService } from '../src/payments/templates';

const connectionString = process.env.TEST_DATABASE_URL;

test('owners settle unresolved messages exactly once and replays cannot undo it',
  { skip: !connectionString && 'Requires a disposable cashew_test database' }, async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const db = connect(connectionString!);
    const [owner, other] = [randomUUID(), randomUUID()];
    const cipher = createInboxCipher({
      SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'), SMS_FINGERPRINT_KEY: randomUUID() });
    const inbox = createInbox(db, cipher);
    const processor = createProcessor(db, cipher);
    const jobs = createJobs(db, processor, async () => undefined);
    const { detail, review, list } = createReview(db, cipher, jobs);
    const templates = createTemplateService(db);
    const devices: Record<string, string> = {};
    const deliver = async (message: string, source = 'MoMo') => {
      const { receipt_id: id } = await inbox.accept({ owner, device_id: devices[source], source }, {
        delivery_id: randomUUID(), sender: source, received_at: '2026-12-11T09:00:00+02:00', message });
      return { id, outcome: await jobs.run(id) };
    };
    const ledger = async () => (await listRows(db, owner, 'transaction')) as
      { id: string; amount: string; title: string; category_id: string; needs_review: boolean; version: string }[];
    const cursor = async () => (await db.select().from(changes).where(eq(changes.userId, owner))).length;

    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values([owner, other].map(id => ({ id, name: 'Synthetic', email: `${id}@example.invalid` })));
      await bootstrap(db, owner);
      await bootstrap(db, other);
      const { id: groceries } = await mutate(db, owner, 'category', 'POST', undefined,
        { operation_id: randomUUID(), record: { name: 'Groceries', income: false } });
      for (const source of ['MoMo', 'Sample Card']) {
        devices[source] = (await createDeviceService(db, randomUUID())
          .issue(owner, { name: source, source, wallet_id: '0' })).device.id;
      }

      // A format without a reference: identical texts need the owner's decision.
      const draft = await templates.create(owner, { name: 'Card', definition: {
        provider: 'card', sender: 'Sample Card', locale: 'en-RW', timezone: 'Africa/Kigali', priority: 1,
        required_phrases: ['Card payment'], excluded_phrases: ['declined'], currency_aliases: { RWF: 'RWF' },
        wallet_id: '0', fallback_category_id: groceries, direction: 'expense', fields: [
          { field: 'principal', required: true, after: 'payment of ', before: ' at ', occurrence: 1 },
          { field: 'title', required: true, after: ' at ', before: '.', occurrence: 1 },
        ],
      } });
      await templates.publish(owner, draft.id, { version: 1, expected_active_version: null });
      const coffee = 'Card payment of 1,500 RWF at Sample Cafe.';
      assert.equal((await deliver(coffee, 'Sample Card')).outcome, 'posted');
      const second = await deliver(coffee, 'Sample Card');
      assert.equal(second.outcome, 'needs_review');
      const shown = await detail(owner, second.id);
      assert.deepEqual([shown.reason, shown.message, shown.preview?.status, shown.wallet_id],
        ['possible_duplicate', coffee, 'matched', '0']);
      assert.ok(!('message' in (await list(owner))[0]), 'The list never carries message text');

      // Concurrent and repeated approval adds one row.
      const approvals = await Promise.all(Array.from({ length: 4 }, () => review(owner, second.id, { action: 'approve' })));
      assert.equal(new Set(approvals.map(a => JSON.stringify(a))).size, 1);
      assert.equal((await ledger()).length, 2);
      const settled = await cursor();
      assert.deepEqual(await review(owner, second.id, { action: 'approve' }), approvals[0]);
      assert.equal(await cursor(), settled);
      await assert.rejects(review(owner, second.id, { action: 'reject', reason: 'dismissed' }), { code: 'version_conflict' });
      await assert.rejects(detail(owner, second.id), { code: 'not_found' });

      // Deleting the approved entry is final.
      const approved = approvals[0] as { transaction_id: string };
      await mutate(db, owner, 'transaction', 'DELETE', approved.transaction_id,
        { operation_id: randomUUID(), expected_version: '1' });
      assert.deepEqual(await review(owner, second.id, { action: 'approve' }),
        { receipt_id: second.id, state: 'posted', transaction_id: null });
      assert.equal((await ledger()).length, 1);

      // An unreadable message needs every missing fact before it can be posted.
      const unknown = await deliver('Purchase ok 2300 francs Kiosk');
      assert.equal(unknown.outcome, 'needs_review');
      await assert.rejects(review(owner, unknown.id, { action: 'approve' }), { code: 'needs_correction' });
      const facts = { title: 'Kiosk', amount: '-2300', currency: 'RWF', income: false, category_id: groceries };
      for (const corrections of [{ title: 'Kiosk' }, { ...facts, amount: '2300' }, { ...facts, amount: '-2300.50' },
        { ...facts, currency: 'USD' }, { ...facts, wallet_id: 'missing' }, { ...facts, fee: '1.5' }, {}]) {
        await assert.rejects(review(owner, unknown.id, { action: 'correct', corrections }),
          (error: { code?: string; name: string }) => error.code === 'invalid_input' || error.name === 'ZodError');
      }
      assert.equal((await ledger()).length, 1);
      const corrected = await review(owner, unknown.id, { action: 'correct', corrections: facts });
      assert.deepEqual(await review(owner, unknown.id, { action: 'correct', corrections: { ...facts, title: 'Later' } }), corrected);
      const kiosk = (await ledger()).find(row => row.title === 'Kiosk')!;
      assert.deepEqual([kiosk.amount, kiosk.needs_review, kiosk.version], ['-2300', false, '1']);
      const origin = (await bootstrap(db, owner)).sms_imports.find(row => row.id === kiosk.id);
      assert.deepEqual([origin?.strategy, origin?.template], ['manual', null]);
      const again = await deliver('Purchase ok 2300 francs Kiosk');
      assert.equal((await detail(owner, again.id)).reason, 'possible_duplicate');

      // Recategorizing a posted entry keeps its amount and adds nothing.
      const count = (await ledger()).length;
      const momo = (reference: string, shop = 'Sample Shop') =>
        `TxId:${reference}*S*Your payment of 1,000 RWF to ${shop} was completed at 2026-12-10 17:19:31. Fee 0 RWF.*EN#`;
      await deliver(momo('R1'));
      const posted = (await ledger()).find(row => row.title === 'Sample Shop')!;
      assert.equal(posted.needs_review, true);
      await mutate(db, owner, 'transaction', 'PATCH', posted.id,
        { operation_id: randomUUID(), expected_version: '1', record: { category_id: groceries } });
      const moved = (await ledger()).find(row => row.id === posted.id)!;
      assert.deepEqual([moved.amount, moved.needs_review, (await ledger()).length], ['-1000', false, count + 1]);

      // Correcting a fee recalculates the total. A corrected amount is the total.
      for (const [corrections, total] of [
        [{ fee: '100' }, '-1600'], [{ fee: '100', amount: '-1700' }, '-1700'], [{ title: 'Renamed' }, '-1500'],
      ] as const) {
        const { id } = await deliver(coffee, 'Sample Card');
        const { transaction_id } = await review(owner, id, { action: 'correct', corrections }) as { transaction_id: string };
        assert.equal((await ledger()).find(row => row.id === transaction_id)?.amount, total);
      }

      // Rejected, duplicate and failed messages settle without a ledger change.
      const before = await cursor();
      const unresolved = async (message: string) => {
        const { id } = await deliver(message);
        assert.ok((await list(owner)).some(item => item.id === id), message);
        return id;
      };
      const failedText = momo('R2').replace('was completed', 'has failed');
      const rejected = await unresolved(failedText);
      const rejection = await review(owner, rejected, { action: 'reject', reason: 'not_payment' });
      assert.deepEqual(rejection, { receipt_id: rejected, state: 'rejected', transaction_id: null });
      assert.deepEqual(await review(owner, rejected, { action: 'reject', reason: 'not_payment' }), rejection);
      await assert.rejects(review(owner, rejected, { action: 'approve' }), { code: 'version_conflict' });
      assert.equal((await deliver(failedText)).outcome, 'rejected', 'A resent rejection stays rejected');

      const copy = await unresolved('Second notice for an earlier purchase');
      const [target] = await db.select().from(smsReceipts)
        .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.state, 'posted'))).limit(1);
      for (const id of [copy, rejected, randomUUID()]) {
        await assert.rejects(review(owner, copy, { action: 'mark_duplicate', duplicate_of_receipt_id: id }), { code: 'invalid_input' });
      }
      assert.equal((await review(owner, copy, { action: 'mark_duplicate', duplicate_of_receipt_id: target.id }) as
        { state: string }).state, 'duplicate');

      const stuck = await deliver('Temporary failure sample');
      await db.update(smsReceipts).set({ state: 'processing' }).where(eq(smsReceipts.id, stuck.id));
      await assert.rejects(review(owner, stuck.id, { action: 'reject', reason: 'dismissed' }), { code: 'version_conflict' });
      await db.update(smsReceipts).set({ state: 'failed' }).where(eq(smsReceipts.id, stuck.id));
      await db.update(pendingJobs).set({ state: 'failed' }).where(eq(pendingJobs.receiptId, stuck.id));
      await review(owner, stuck.id, { action: 'reject', reason: 'dismissed' });
      assert.equal(await cursor(), before);

      // Retry preview evaluates a chosen version and writes nothing.
      const changed = await deliver('Card payment of 900 RWF at Sample Kiosk - ref', 'Sample Card');
      assert.equal(changed.outcome, 'needs_review');
      const { examples: _, template_id: __, version: ___, immutable: ____, ...definition } = draft.versions[0];
      void [_, __, ___, ____];
      await templates.addVersion(owner, draft.id, { definition: { ...definition,
        fields: definition.fields.map(f => f.field === 'title' ? { ...f, before: ' -' } : f) } });
      const retry = (template_version: number, as = owner) =>
        review(as, changed.id, { action: 'retry_preview', template_id: draft.id, template_version });
      const statuses = [await retry(1), await retry(2)].map(result => 'status' in result && result.status);
      assert.deepEqual(statuses, ['review', 'matched']);
      await assert.rejects(retry(9), { code: 'not_found' });
      assert.equal(await cursor(), before);
      assert.equal((await detail(owner, changed.id)).state, 'needs_review');

      // Another account can neither see nor settle it. Without text it can still be corrected.
      await assert.rejects(retry(1, other), { code: 'not_found' });
      await assert.rejects(detail(other, changed.id), { code: 'not_found' });
      assert.deepEqual(await list(other), []);
      await db.update(smsReceipts).set({ bodyExpiresAt: new Date(0) }).where(eq(smsReceipts.id, changed.id));
      await jobs.purgeExpired();
      await assert.rejects(retry(2), { code: 'body_expired' });
      assert.equal((await detail(owner, changed.id)).message, null);
      await review(owner, changed.id, { action: 'correct', corrections: { ...facts, title: 'Late', amount: '-900' } });
      assert.equal((await ledger()).filter(row => row.title === 'Late').length, 1);
    } finally {
      await db.delete(user).where(inArray(user.id, [owner, other]));
      await db.delete(loginAttempts).where(inArray(loginAttempts.key, Object.values(devices).map(id => 'sms:' + id)));
      await db.$client.end();
    }
  });
