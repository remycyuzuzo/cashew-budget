import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceService } from '../src/auth/devices';
import { connect } from '../src/db/client';
import { pendingJobs, session, smsReceipts, transactions, user } from '../src/db/schema';
import { mutate } from '../src/ledger/commands';
import { bootstrap, changesAfter } from '../src/ledger/sync';
import { createInbox, createInboxCipher } from '../src/payments/inbox';
import { createJobs } from '../src/payments/jobs';
import { createProcessor } from '../src/payments/process';
import {
  backupName, createBackup, createKeys, expired, privateKey, publicKey, readHeader, restoreBackup, verifyBackup,
} from '../scripts/backup-core';

const { submission } = JSON.parse(readFileSync('../contracts/examples/payment.json', 'utf8'));
const connectionString = process.env.TEST_DATABASE_URL;

async function reasonToSkip() {
  if (!connectionString) return 'Requires a disposable cashew_test database';
  const db = connect(connectionString);
  try {
    const server = Number((await db.$client.query('SHOW server_version_num')).rows[0].server_version_num) / 10_000;
    const dump = Number(/\) (\d+)/.exec(execFileSync('pg_dump', ['--version'], { encoding: 'utf8' }))?.[1]);
    return dump < Math.floor(server) && 'pg_dump is older than the server';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'Requires pg_dump on PATH';
    throw error;
  } finally {
    await db.$client.end();
  }
}

test('retention keeps one backup for each of seven days and four weeks', () => {
  const names = Array.from({ length: 60 }, (_, day) => backupName(new Date(Date.UTC(2026, 10, 1 + day, 3))));
  const extra = backupName(new Date(Date.UTC(2026, 11, 30, 1)));
  const gone = expired([...names, extra, 'notes.txt', 'backup-public.pem']);
  const kept = names.filter(name => !gone.includes(name));
  assert.deepEqual(kept.map(name => name.slice(7, 15)), ['20261213', '20261220', '20261224', '20261225', '20261226',
    '20261227', '20261228', '20261229', '20261230']);
  assert.ok(gone.includes(extra), 'An earlier backup on the same day is replaced by the later one');
  assert.ok(!gone.includes('notes.txt'));
  assert.deepEqual(expired(names.slice(0, 1)), []);
});

test('a backup restores exactly, resumes its jobs and stays closed without its keys', async t => {
  const skip = await reasonToSkip();
  if (skip) return t.skip(skip);
  const url = new URL(connectionString!);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/cashew_test');
  const admin = connect(connectionString!);
  const suffix = randomBytes(4).toString('hex');
  const names = ['source', 'target', 'broken'].map(name => `cashew_backup_${name}_${suffix}`);
  const at = (name: string) => Object.assign(new URL(url), { pathname: '/' + name }).href;
  const [sourceUrl, targetUrl, brokenUrl] = names.map(at);
  const dir = mkdtempSync(join(tmpdir(), 'cashew-backup-'));
  const file = join(dir, backupName(new Date()));
  for (const name of names) await admin.execute(sql.raw(`CREATE DATABASE "${name}"`));
  const source = connect(sourceUrl);
  const target = connect(targetUrl);
  try {
    await migrate(source, { migrationsFolder: './drizzle' });
    const owner = randomUUID();
    const token = randomUUID();
    await source.insert(user).values({ id: owner, name: 'Synthetic', email: `${owner}@example.invalid` });
    await source.insert(session).values({ id: randomUUID(), userId: owner, token, expiresAt: new Date(Date.now() + 1e8) });
    const { wallets: [wallet], categories } = await bootstrap(source, owner) as unknown as
      { wallets: { id: string }[]; categories: { id: string; income: boolean }[] };
    const add = async (amount: string) => {
      const { record } = await mutate(source, owner, 'transaction', 'POST', undefined, { operation_id: randomUUID(), record: {
        wallet_id: wallet.id, category_id: categories.find(row => !row.income)!.id, title: 'Sample Shop', amount,
        currency: 'RWF', income: false, occurred_at: '2026-12-10T17:19:31+02:00' } });
      return (record as { id: string }).id;
    };
    const kept = await add('-1000');
    await mutate(source, owner, 'transaction', 'DELETE', await add('-250'), { operation_id: randomUUID(), expected_version: '1' });

    const smsKeys = { SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'), SMS_FINGERPRINT_KEY: randomUUID() };
    const cipher = createInboxCipher(smsKeys);
    const device = (await createDeviceService(source, randomUUID())
      .issue(owner, { name: 'Phone', source: 'MoMo', wallet_id: wallet.id })).device.id;
    const deliver = async (message: string) => (await createInbox(source, cipher).accept(
      { owner, device_id: device, source: 'MoMo' }, { ...submission, delivery_id: randomUUID(), message })).receipt_id;
    const done = await deliver(submission.message);
    await createJobs(source, createProcessor(source, cipher), async () => undefined).run(done);
    const waiting = await deliver(submission.message.replace('TEST00001', 'TEST00002'));

    const passphrase = randomUUID();
    const keys = createKeys(passphrase, 2048);
    const reader = privateKey(keys.privateKey, passphrase);
    assert.throws(() => publicKey(keys.privateKey), /public key only/);
    assert.throws(() => privateKey(keys.privateKey, 'wrong passphrase'), /passphrase is wrong/);
    assert.throws(() => createKeys('short'), /16 characters/);

    const manifest = await createBackup(sourceUrl, publicKey(keys.publicKey), file);
    assert.deepEqual(readdirSync(dir), [file.slice(dir.length + 1)], 'No partial or unencrypted file is left behind');
    assert.deepEqual([manifest.balances, manifest.jobs, manifest.deleted], [
      [{ user_id: owner, wallet_id: wallet.id, currency: 'RWF', paid: true, total: '-2000', entries: '2' }],
      [{ state: 'completed', jobs: '1' }, { state: 'pending', jobs: '1' }], [{ transactions: '1' }]]);
    const bytes = readFileSync(file);
    for (const text of ['Sample Shop', 'pending_jobs', 'PGDMP', owner, token]) assert.ok(!bytes.includes(text), text);

    // Anyone can write a file. Only an intact one for this key is accepted.
    const { header, head } = await readHeader(file);
    const damage = async (change: (copy: Buffer) => Buffer) => {
      const copy = join(dir, 'damaged');
      writeFileSync(copy, change(Buffer.from(bytes)));
      await assert.rejects(restoreBackup(copy, reader, brokenUrl), /damaged|not a complete/);
      rmSync(copy);
    };
    await damage(copy => { copy[copy.length >> 1] ^= 1; return copy; });
    await damage(copy => copy.subarray(0, copy.length - 100));
    await damage(copy => Buffer.from(copy.toString('latin1').replace(header.created_at, '2020-01-01T00:00:00.000Z'), 'latin1'));
    await damage(copy => copy.subarray(0, head.length));
    const other = createKeys(passphrase, 2048);
    await assert.rejects(verifyBackup(file, privateKey(other.privateKey, passphrase)), /made for key/);
    const empty = connect(brokenUrl);
    const tables = await empty.$client.query(`SELECT 1 FROM pg_tables WHERE schemaname IN ('public', 'drizzle')`);
    await empty.$client.end();
    assert.equal(tables.rowCount, 0, 'A rejected backup never reaches the database');

    // Writes after the snapshot must not affect reconciliation.
    await add('-5');
    const seen = (await bootstrap(source, owner)).cursor;
    assert.deepEqual(await restoreBackup(file, reader, targetUrl), manifest);
    await assert.rejects(restoreBackup(file, reader, targetUrl), /already has tables/);
    await assert.rejects(restoreBackup(file, reader, sourceUrl), /already has tables/);

    await assert.rejects(changesAfter(target, owner, seen), { code: 'invalid_cursor' });
    const restored = await bootstrap(target, owner);
    assert.equal(restored.transactions.length, 2);
    assert.deepEqual((await changesAfter(target, owner, restored.cursor)).changes, []);

    assert.equal((await target.select().from(session)).length, 0, 'Old sign-ins are not restored');
    const history = await target.select({ id: transactions.id }).from(transactions);
    assert.ok(history.some(row => row.id === kept));
    await migrate(target, { migrationsFolder: './drizzle' });

    // The pending message still needs the separately kept SMS key.
    const stateOf = async () => (await target.select({ state: pendingJobs.state }).from(pendingJobs)
      .where(eq(pendingJobs.receiptId, waiting)))[0].state;
    const jobs = (keySet: typeof smsKeys) =>
      createJobs(target, createProcessor(target, createInboxCipher(keySet)), async () => undefined);
    await jobs({ ...smsKeys, SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex') }).run(waiting);
    assert.equal(await stateOf(), 'pending');
    await target.update(pendingJobs).set({ nextAttemptAt: new Date(0) }).where(eq(pendingJobs.receiptId, waiting));
    assert.equal(await jobs(smsKeys).recover({ owner, limit: 5 }), 1);
    assert.equal(await stateOf(), 'completed');
    assert.equal(await jobs(smsKeys).recover({ owner, limit: 5 }), 0);
    assert.equal((await target.select().from(transactions)).length, history.length + 1, 'The payment posts once');

    // A phone that resends an older message gets its original receipt back.
    const before = (await target.select().from(smsReceipts)).length;
    const [{ deliveryId }] = await target.select().from(smsReceipts).where(eq(smsReceipts.id, done));
    const replay = await createInbox(target, cipher).accept({ owner, device_id: device, source: 'MoMo' },
      { ...submission, delivery_id: deliveryId });
    assert.equal(replay.receipt_id, done);
    assert.equal((await target.select().from(smsReceipts)).length, before);
  } finally {
    await source.$client.end();
    await target.$client.end();
    for (const name of names) await admin.execute(sql.raw(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
    await admin.$client.end();
    rmSync(dir, { recursive: true, force: true });
  }
});
