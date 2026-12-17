import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceService } from '../src/auth/devices';
import { requireSmsKeys } from '../src/config';
import { connect, type Database } from '../src/db/client';
import { loginAttempts, pendingJobs, smsReceipts, transactions, user, wallets } from '../src/db/schema';
import { createInbox, createInboxCipher } from '../src/payments/inbox';
import { createSmsHandler } from '../src/payments/sms-route';

const { submission, replay_conflict: changed } =
  JSON.parse(readFileSync('../contracts/examples/payment.json', 'utf8'));
const connectionString = process.env.TEST_DATABASE_URL;

test('SMS keys fail closed without echoing their values', () => {
  assert.throws(() => requireSmsKeys({ SMS_ENCRYPTION_KEY: 'short', SMS_FINGERPRINT_KEY: 'short' } as never),
    (error: Error) => /SMS_ENCRYPTION_KEY, SMS_FINGERPRINT_KEY/.test(error.message) && !error.message.includes('short'));
});

test('SMS intake commits once, replays safely and rejects untrusted input',
  { skip: !connectionString && 'Requires a disposable cashew_test database' }, async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const db = connect(connectionString!);
    const owner = randomUUID();
    const cipher = createInboxCipher({
      SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'), SMS_FINGERPRINT_KEY: randomUUID(),
    });
    const devices = createDeviceService(db, randomUUID());
    const dispatched: string[] = [];
    const handler = createSmsHandler({ devices, inbox: createInbox(db, cipher), dispatch: id => dispatched.push(id) });
    let token = '', deviceId = '';
    const request = (body: unknown, headers: Record<string, string> = {}) =>
      new Request('https://api.example.invalid/api/v1/sms', {
        method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
      });
    const status = async (response: Promise<Response>) => (await response).status;
    const receipts = () => db.select().from(smsReceipts).where(eq(smsReceipts.userId, owner));
    const jobs = () => db.select().from(pendingJobs).where(eq(pendingJobs.userId, owner));

    const output: unknown[][] = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const originals = methods.map(name => console[name]);
    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values({ id: owner, name: 'Synthetic', email: `${owner}@example.invalid` });
      await db.insert(wallets).values({ userId: owner, id: '0', name: 'MoMo', currency: 'RWF' });
      const issued = await devices.issue(owner, { name: 'Phone', source: 'MoMo', wallet_id: '0' });
      token = issued.token;
      deviceId = issued.device.id;
      methods.forEach(name => { console[name] = (...values: unknown[]) => { output.push(values); }; });

      assert.equal(await status(handler(request(submission, { authorization: '' }))), 401);
      assert.equal(await status(handler(request(submission, { authorization: '', cookie: 'session=x' }))), 401);
      assert.equal(await status(handler(request({ ...submission, sender: 'Bank' }))), 403);
      assert.equal(await status(handler(request({ ...submission, owner_id: 'other' }))), 422);
      assert.equal(await status(handler(request('{not json'))), 422);
      assert.equal(await status(handler(request(submission, { 'content-type': 'text/plain' }))), 422);
      assert.equal(await status(handler(request({ ...submission, message: 'x'.repeat(2049) }))), 422);
      assert.equal(await status(handler(request({ ...submission, message: 'x'.repeat(20_000) }))), 413);
      for (const message of ['Your OTP is 483920', '483920 is your verification code', 'PIN: 4839']) {
        assert.equal(await status(handler(request({ ...submission, message }))), 422, message);
      }
      for (const pending_count of [-1, 1.5, '2', null, 1_000_001]) {
        assert.equal(await status(handler(request({ ...submission, pending_count }))), 422, String(pending_count));
      }
      assert.equal((await receipts()).length, 0);
      const pending = async () => (await devices.list(owner))[0].pending_count;
      assert.equal(await pending(), null);

      // Fail after both inserts, immediately before commit.
      const failing: Database = Object.create(db);
      failing.transaction = ((run: Parameters<Database['transaction']>[0]) => db.transaction(async tx => {
        await run(tx);
        throw new Error('connection lost');
      })) as Database['transaction'];
      const broken = createSmsHandler({ devices, inbox: createInbox(failing, cipher), dispatch: id => dispatched.push(id) });
      const unavailable = await broken(request(submission));
      assert.deepEqual([unavailable.status, await unavailable.json()], [503, { error: 'unavailable' }]);
      assert.deepEqual([(await receipts()).length, (await jobs()).length], [0, 0]);
      assert.deepEqual(dispatched, [], 'Nothing is published before a commit');

      // Three deliveries whose responses the phone never saw, two of them racing.
      const raced = await Promise.all([handler(request(submission)), handler(request(submission))]);
      const again = await handler(request({ ...submission, received_at: '2026-12-10T15:20:00Z' }));
      const bodies = await Promise.all([...raced, again].map(response => response.json()));
      assert.deepEqual([...raced, again].map(response => response.status), [202, 202, 202]);
      assert.equal(new Set(bodies.map(body => body.receipt_id)).size, 1);
      assert.deepEqual(Object.keys(bodies[0]), ['receipt_id']);
      // The phone's count changes between attempts, and older Shortcuts omit it.
      for (const [count, expected] of [[3, 3], [0, 0], [2, 2], [undefined, 2]]) {
        const replay = await handler(request({ ...submission, pending_count: count }));
        assert.deepEqual([replay.status, await replay.json(), await pending()], [202, bodies[0], expected]);
      }
      const conflict = await handler(request({ ...changed, pending_count: 9 }));
      assert.deepEqual([conflict.status, await conflict.json()], [409, { error: 'delivery_conflict' }]);
      assert.equal(await pending(), 2, 'A refused request changes nothing');
      assert.ok((await devices.list(owner))[0].last_used_at);

      const [row, ...extra] = await receipts();
      assert.equal(extra.length, 0);
      assert.deepEqual((await jobs()).map(job => [job.receiptId, job.state]), [[row.id, 'pending']]);
      assert.equal(row.state, 'accepted');
      assert.deepEqual((await devices.list(owner)).map(device => device.last_receipt),
        [{ state: 'accepted', received_at: row.createdAt.toISOString() }]);
      assert.deepEqual(dispatched, Array(7).fill(row.id));
      assert.equal(cipher.open(owner, row.id, row), submission.message);
      assert.throws(() => cipher.open(owner, randomUUID(), row), 'Ciphertext is bound to its receipt');
      const stored = JSON.stringify(row);
      for (const secret of ['Sample Shop', 'TEST00001', '6,327', token]) assert.ok(!stored.includes(secret));
      assert.equal((await db.select().from(transactions).where(eq(transactions.userId, owner))).length, 0);

      // A safety footer on a genuine payment is not a one-time code.
      assert.equal(await status(handler(request({ ...submission, delivery_id: randomUUID(),
        message: submission.message + ' Balance 6327 RWF, never share your PIN' }))), 202);

      await db.update(loginAttempts).set({ attempts: 60 }).where(eq(loginAttempts.key, 'sms:' + deviceId));
      assert.equal(await status(handler(request(submission))), 429);
      await devices.revoke(owner, deviceId);
      assert.equal(await status(handler(request(submission))), 401);
    } finally {
      methods.forEach((name, index) => { console[name] = originals[index]; });
      await db.delete(user).where(eq(user.id, owner));
      await db.delete(loginAttempts).where(eq(loginAttempts.key, 'sms:' + deviceId));
      await db.$client.end();
    }
    assert.deepEqual(output, [], 'Messages and tokens never reach the logs');
  });
