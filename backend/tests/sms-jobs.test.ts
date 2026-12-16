import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceService } from '../src/auth/devices';
import { connect } from '../src/db/client';
import { loginAttempts, pendingJobs, smsReceipts, user } from '../src/db/schema';
import { listRows } from '../src/ledger/ledger';
import { bootstrap } from '../src/ledger/sync';
import { recoverDaily } from '../src/payments/cron-route';
import { createInbox, createInboxCipher } from '../src/payments/inbox';
import { createJobs, maxAttempts } from '../src/payments/jobs';
import { createProcessor, type Processor } from '../src/payments/process';

const { submission } = JSON.parse(readFileSync('../contracts/examples/payment.json', 'utf8'));
const connectionString = process.env.TEST_DATABASE_URL;

test('the recovery route requires its exact secret', async () => {
  const secret = 'synthetic-cron-secret-'.padEnd(40, 'x');
  const call = (authorization: string, configured: string | undefined = secret) => recoverDaily(
    new Request('https://api.example.invalid/api/cron/recover', { headers: { authorization } }),
    configured, () => ({ recover: async () => 2, purgeExpired: async () => 1 }));
  assert.equal((await call('')).status, 401);
  assert.equal((await call(`Bearer ${secret}x`)).status, 401);
  assert.equal((await call('Bearer short', 'short')).status, 503);
  const accepted = await call(`Bearer ${secret}`);
  assert.deepEqual([accepted.status, await accepted.json()], [200, { recovered: 2, purged: 1 }]);
});

test('missed publishes, crashes and poisoned jobs recover or become visible',
  { skip: !connectionString && 'Requires a disposable cashew_test database' }, async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const db = connect(connectionString!);
    const owner = randomUUID();
    const keys = () => ({ SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'), SMS_FINGERPRINT_KEY: randomUUID() });
    const cipher = createInboxCipher(keys());
    const processor = createProcessor(db, cipher);
    const published: string[] = [];
    const jobs = createJobs(db, processor, async id => { published.push(id); });
    const inbox = createInbox(db, cipher);
    let deviceId = '';
    const deliver = async () => (await inbox.accept({ owner, device_id: deviceId, source: 'MoMo' }, {
      ...submission, delivery_id: randomUUID(), message: submission.message.replace('TEST00001', randomUUID()),
    })).receipt_id;
    const job = async (id: string) => (await db.select().from(pendingJobs)
      .where(and(eq(pendingJobs.userId, owner), eq(pendingJobs.receiptId, id))))[0];
    const makeDue = (id: string) => db.update(pendingJobs).set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(pendingJobs.receiptId, id));
    const total = async () => (await listRows(db, owner, 'transaction')).length;
    const errors: unknown[][] = [];
    const original = console.error;

    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values({ id: owner, name: 'Synthetic', email: `${owner}@example.invalid` });
      await bootstrap(db, owner);
      deviceId = (await createDeviceService(db, randomUUID())
        .issue(owner, { name: 'Phone', source: 'MoMo', wallet_id: '0' })).device.id;
      console.error = (...values: unknown[]) => { errors.push(values); };

      // Queue outage before publish: the job stays pending and a refresh posts it.
      const missed = await deliver();
      const offline = createJobs(db, processor, async () => { throw new Error(submission.message); });
      await offline.dispatch(missed);
      assert.equal((await job(missed)).state, 'pending');
      assert.equal(await jobs.recover({ owner: randomUUID(), limit: 5 }), 0, 'Recovery is scoped to its owner');
      assert.equal(await jobs.recover({ owner, limit: 5 }), 1);
      assert.equal(await total(), 1);

      // Callbacks arrive out of order, then both are replayed.
      const [early, late] = [await deliver(), await deliver()];
      await jobs.dispatch(early);
      await jobs.dispatch(late);
      assert.deepEqual(published, [early, late]);
      assert.equal((await job(early)).state, 'published');
      const delivered = [];
      for (const id of [late, early, early, late]) delivered.push(await jobs.run(id));
      assert.deepEqual(delivered, ['posted', 'posted', null, null]);
      await jobs.dispatch(early);
      assert.equal((await job(early)).state, 'completed', 'A late publish cannot reopen a finished job');
      assert.equal(await total(), 3);

      // The process dies after claiming. The lease expires and recovery takes over.
      const crashed = await deliver();
      assert.ok(await processor.claim(crashed));
      assert.equal(await jobs.recover({ owner, limit: 5 }), 0);
      await db.update(pendingJobs).set({ leaseExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(pendingJobs.receiptId, crashed));
      assert.equal(await jobs.recover({ owner, limit: 5 }), 1);
      assert.equal(await total(), 4);

      // The commit succeeds but its acknowledgement is lost.
      const unacknowledged = await deliver();
      const lossy: Processor = { ...processor, post: async claim => {
        await processor.post(claim);
        throw new Error('response lost');
      } };
      assert.equal(await createJobs(db, lossy, async () => undefined).run(unacknowledged), null);
      assert.equal((await job(unacknowledged)).state, 'completed');
      assert.equal(await jobs.run(unacknowledged), null);
      assert.equal(await total(), 5);

      // A message that can never be read stops retrying and is listed.
      const poisoned = await deliver();
      const broken = createJobs(db, createProcessor(db, createInboxCipher(keys())), async () => undefined);
      const results = [];
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        results.push(await broken.run(poisoned));
        assert.equal(await broken.run(poisoned), null, 'Backoff blocks an immediate retry');
        await makeDue(poisoned);
      }
      assert.deepEqual(results, [...[30, 60, 120, 240].map(retryAfter => ({ retryAfter })), 'failed']);
      assert.equal(await broken.run(poisoned), null);
      assert.equal(await jobs.recover({ owner, limit: 5 }), 0);
      assert.deepEqual(await jobs.unresolved(owner), [{
        id: poisoned, device_id: deviceId, state: 'failed', reason: 'processing_error',
        received_at: '2026-12-10T15:20:00.000Z', attempts: maxAttempts,
      }]);
      assert.equal(await total(), 5);

      // Crashes alone also exhaust the limit instead of looping forever.
      const looping = await deliver();
      await db.update(pendingJobs).set({ attempts: maxAttempts }).where(eq(pendingJobs.receiptId, looping));
      assert.equal(await jobs.run(looping), 'failed');

      await db.update(smsReceipts).set({ bodyExpiresAt: new Date(Date.now() - 1000) })
        .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, poisoned)));
      assert.equal(await jobs.purgeExpired(), 1);
      const [purged] = await db.select().from(smsReceipts)
        .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, poisoned)));
      assert.deepEqual([purged.bodyCiphertext, purged.state], [null, 'failed']);
    } finally {
      console.error = original;
      await db.delete(user).where(eq(user.id, owner));
      await db.delete(loginAttempts).where(eq(loginAttempts.key, 'sms:' + deviceId));
      await db.$client.end();
    }
    assert.deepEqual(errors, [['SMS queue publish failed. The stored job remains pending.']]);
  });
