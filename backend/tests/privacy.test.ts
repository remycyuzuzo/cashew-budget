import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceService } from '../src/auth/devices';
import { createAuthService } from '../src/auth/service';
import { database } from '../src/db/client';
import { pendingJobs, smsReceipts, user } from '../src/db/schema';
import { bootstrap } from '../src/ledger/sync';
import { createInboxCipher } from '../src/payments/inbox';
import { payments } from '../src/payments/runtime';
import { createSmsHandler } from '../src/payments/sms-route';

const { submission } = JSON.parse(readFileSync('../contracts/examples/payment.json', 'utf8'));
const connectionString = process.env.TEST_DATABASE_URL;

test('logs and queue messages never carry secrets, tokens or SMS text',
  { skip: !connectionString && 'Requires a disposable cashew_test database' }, async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    const claims = { exp: Math.floor(Date.now() / 1000) + 3600 };
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const secrets = {
      BETTER_AUTH_SECRET: randomBytes(32).toString('hex'), SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      SMS_FINGERPRINT_KEY: randomBytes(32).toString('hex'), CRON_SECRET: randomBytes(32).toString('hex'),
      VERCEL_OIDC_TOKEN: `${part({ alg: 'none' })}.${part(claims)}.${randomBytes(16).toString('base64url')}`,
    };
    const settings = { ...secrets, DATABASE_URL: connectionString!, BETTER_AUTH_URL: 'http://localhost:8787',
      VERCEL_REGION: 'fra1', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
    const saved = Object.keys(settings).map(name => [name, process.env[name]] as const);
    Object.assign(process.env, settings);

    const db = database();
    const owner = randomUUID();
    const email = `${owner}@example.invalid`;
    const password = randomUUID();
    const marker = 'PRIVATE' + randomBytes(6).toString('hex').toUpperCase();
    const message = submission.message.replace('TEST00001', marker);
    let logs = '';
    const sent: { target: string; headers: string; body: string }[] = [];
    let queueStatus = 201;
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name => [name, console[name]] as const);
    const writers = [process.stdout, process.stderr].map(stream => [stream, stream.write] as const);
    const { fetch } = globalThis;
    const inspectable = (value: unknown) => value instanceof Error
      ? `${value.stack} ${JSON.stringify(value, Object.getOwnPropertyNames(value))} ${value.cause}` : JSON.stringify(value) ?? '';

    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      await db.insert(user).values({ id: owner, name: 'Synthetic', email });
      await bootstrap(db, owner);
      const devices = createDeviceService(db, secrets.BETTER_AUTH_SECRET);
      const { token, device } = await devices.issue(owner, { name: 'Phone', source: 'MoMo', wallet_id: '0' });

      for (const [name] of consoles) console[name] = (...values: unknown[]) => { logs += values.map(inspectable).join(' ') + '\n'; };
      for (const [stream, write] of writers) {
        stream.write = ((...args: Parameters<typeof write>) => { logs += String(args[0]); return write.apply(stream, args); }) as typeof write;
      }
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init && { ...init, duplex: 'half' } as RequestInit);
        const headers = new Headers(request.headers);
        assert.equal(headers.get('authorization'), `Bearer ${secrets.VERCEL_OIDC_TOKEN}`);
        headers.delete('authorization');
        sent.push({ target: request.url, headers: JSON.stringify([...headers]), body: await request.text() });
        return Response.json({ messageId: 'synthetic' }, { status: queueStatus, headers: { 'Vqs-Message-Id': 'synthetic' } });
      };

      const { inbox, jobs } = payments();
      const waiting: Promise<unknown>[] = [];
      const handler = createSmsHandler({ devices, inbox, dispatch: id => waiting.push(jobs.dispatch(id)) });
      const submit = async (body: object, bearer = token) => {
        const response = await handler(new Request('http://localhost/api/v1/sms', { method: 'POST', body: JSON.stringify(body),
          headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` } }));
        await Promise.all(waiting.splice(0));
        return { status: response.status, body: await response.json() as { receipt_id: string } };
      };
      const fresh = () => ({ ...submission, delivery_id: randomUUID(), message });

      const accepted = await submit(fresh());
      assert.equal(accepted.status, 202);
      assert.equal(sent.length, 1, 'The real queue client published once');
      assert.deepEqual(JSON.parse(sent[0].body), { receipt_id: accepted.body.receipt_id });
      const published = await db.select().from(pendingJobs).where(eq(pendingJobs.receiptId, accepted.body.receipt_id));
      assert.equal(published[0].state, 'published');
      assert.equal(await jobs.run(accepted.body.receipt_id), 'posted');

      // Every failure below reaches a catch block that could log its cause.
      queueStatus = 500;
      const unpublished = await submit({ ...fresh(), message: message + ' ' });
      assert.equal(unpublished.status, 202);
      assert.match(logs, /SMS queue publish failed/);
      const sealed = createInboxCipher({ ...secrets, SMS_ENCRYPTION_KEY: randomBytes(32).toString('hex') });
      await db.update(smsReceipts).set(sealed.seal(owner, unpublished.body.receipt_id, message))
        .where(and(eq(smsReceipts.userId, owner), eq(smsReceipts.id, unpublished.body.receipt_id)));
      await jobs.run(unpublished.body.receipt_id);
      assert.equal((await submit(fresh(), token + 'x')).status, 401);
      assert.equal((await submit({ ...fresh(), message: `Your OTP is 123456 ${marker}` })).status, 422);
      assert.equal((await submit({ ...fresh(), extra: marker })).status, 422);
      const auth = createAuthService(db, { DATABASE_URL: connectionString!, BETTER_AUTH_URL: settings.BETTER_AUTH_URL,
        BETTER_AUTH_SECRET: secrets.BETTER_AUTH_SECRET });
      const signIn = await auth.handle(new Request(settings.BETTER_AUTH_URL + '/api/auth/sign-in/email', { method: 'POST',
        headers: { origin: settings.BETTER_AUTH_URL, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, rememberMe: false }) }));
      assert.equal(signIn.status, 401);

      const forbidden = { ...secrets, token, marker, email, password, sender: submission.sender, amount: '1,000' };
      const wire = sent.map(({ target, headers, body }) => target + headers + body).join('\n');
      for (const [name, value] of Object.entries(forbidden)) {
        assert.ok(!logs.includes(value), name + ' reached the logs');
        assert.ok(!wire.includes(value), name + ' reached the queue');
      }
      for (const id of [owner, device.id]) assert.ok(!wire.includes(id), 'Only the receipt is identified');
    } finally {
      globalThis.fetch = fetch;
      for (const [name, original] of consoles) console[name] = original;
      for (const [stream, write] of writers) stream.write = write;
      await db.delete(user).where(eq(user.id, owner));
      await db.$client.end();
      for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

// Run after `flutter build web` or `npm run build`. Missing builds are skipped.
for (const root of ['../budget/build/web', '.next/static']) {
  test('no server secret or source map is in ' + root, { skip: !existsSync(root) && 'Not built' }, () => {
    const names = readFileSync('.env.example', 'utf8').match(/^\w+(?==)/gm)!;
    const pattern = new RegExp([...names, 'postgres(?:ql)?://', 'csh_sms_[\\w-]{43}', 'PRIVATE KEY-----'].join('|'));
    const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(file => file.isFile());
    assert.ok(files.length > 0);
    for (const file of files) {
      const path = join(file.parentPath, file.name);
      const text = readFileSync(path, 'latin1');
      assert.ok(!file.name.endsWith('.map'), path);
      assert.ok(!pattern.test(text), 'Server setting or secret in ' + path);
      assert.ok(!text.includes(submission.message), 'SMS text in ' + path);
    }
  });
}
