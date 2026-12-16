import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDeviceHandler } from '../src/auth/device-route';
import { createDeviceService } from '../src/auth/devices';
import { manageAccount } from '../src/auth/manage';
import { createAuthService } from '../src/auth/service';
import { connect } from '../src/db/client';
import { session, smsDevices, user, wallets } from '../src/db/schema';

const connectionString = process.env.TEST_DATABASE_URL;
test('device credentials are one-time, owner-bound, scoped, expiring and immediately revocable',
  { skip: !connectionString && 'Requires a disposable cashew_test database' },
  async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    assert.equal(url.search, '');
    const db = connect(connectionString!);
    const origin = 'https://budget.example.invalid';
    const secret = randomUUID();
    const auth = createAuthService(db, {
      BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret, DATABASE_URL: connectionString!,
    });
    const devices = createDeviceService(db, secret);
    const handler = createDeviceHandler({ origin, identify: auth.identity, devices });
    const emailA = randomUUID() + '@example.invalid';
    const emailB = randomUUID() + '@example.invalid';
    const password = randomUUID();
    let ownerA = '', ownerB = '';

    async function signIn(email: string) {
      const response = await auth.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, rememberMe: true }),
      }));
      assert.equal(response.status, 200);
      return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    }
    const call = (method: string, cookie: string, body?: unknown, id: string[] = [], from = origin) =>
      handler(new Request(origin + '/api/v1/devices' + (id[0] ? '/' + id[0] : ''), {
        method,
        headers: { origin: from, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), id);

    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      ownerA = await manageAccount(db, 'create', emailA, password);
      ownerB = await manageAccount(db, 'create', emailB, password);
      for (const owner of [ownerA, ownerB]) {
        await db.insert(wallets).values({ userId: owner, id: '0', name: 'MoMo', currency: 'RWF' });
      }
      await db.insert(wallets).values({
        userId: ownerB, id: 'owner-b-wallet', name: 'Private wallet', currency: 'RWF',
      });
      const cookieA = await signIn(emailA);
      const cookieB = await signIn(emailB);
      const draft = { name: 'Fictional iPhone', source: 'MoMo', wallet_id: '0', expires_in_days: 30 };

      assert.equal((await call('POST', cookieA, draft, [], 'https://other.example.invalid')).status, 403);
      assert.equal((await call('POST', cookieA,
        { ...draft, wallet_id: 'owner-b-wallet' })).status, 422);
      const issuedResponse = await call('POST', cookieA, draft);
      assert.equal(issuedResponse.status, 201);
      assert.equal(issuedResponse.headers.get('cache-control'), 'no-store');
      const issued = await issuedResponse.json() as {
        token: string;
        device: { id: string; source: string; wallet_id: string; scope: string; status: string };
      };
      assert.match(issued.token, /^csh_sms_[A-Za-z0-9_-]{43}$/);
      assert.deepEqual({
        source: issued.device.source, wallet: issued.device.wallet_id,
        scope: issued.device.scope, status: issued.device.status,
      }, { source: 'MoMo', wallet: '0', scope: 'sms:submit', status: 'active' });

      const listedResponse = await call('GET', cookieA);
      assert.equal(listedResponse.status, 200);
      const listed = await listedResponse.json() as unknown[];
      assert.equal(listed.length, 1);
      assert.ok(!JSON.stringify(listed).includes(issued.token));
      assert.deepEqual(await (await call('GET', cookieB)).json(), []);
      const [stored] = await db.select({ tokenHash: smsDevices.tokenHash }).from(smsDevices)
        .where(and(eq(smsDevices.userId, ownerA), eq(smsDevices.id, issued.device.id)));
      assert.notEqual(stored.tokenHash, issued.token);
      assert.ok(!stored.tokenHash.includes(issued.token));

      assert.equal(await devices.authorize(new Headers({ cookie: cookieA })), null,
        'A browser cookie cannot authorize phone intake');
      assert.equal(await auth.identity(new Headers({ authorization: `Bearer ${issued.token}` })), null,
        'A phone bearer cannot read browser budget data');
      assert.equal(await devices.authorize(
        new Headers({ authorization: `Bearer ${issued.token}` }), 'budget:read'), null);
      assert.deepEqual(await devices.authorize(
        new Headers({ authorization: `Bearer ${issued.token}`, cookie: cookieA })), {
        owner: ownerA,
        device_id: issued.device.id,
        source: 'MoMo',
        wallet_id: '0',
        scope: 'sms:submit',
      });

      const expired = await devices.issue(ownerA, { ...draft, name: 'Expired fixture', expires_in_days: 1 });
      await db.update(smsDevices).set({
        createdAt: new Date(Date.now() - 3 * 86_400_000),
        expiresAt: new Date(Date.now() - 86_400_000),
      }).where(and(eq(smsDevices.userId, ownerA), eq(smsDevices.id, expired.device.id)));
      assert.equal(await devices.authorize(
        new Headers({ authorization: `Bearer ${expired.token}` })), null);

      const revokedResponse = await call('DELETE', cookieA, undefined, [issued.device.id]);
      assert.equal(revokedResponse.status, 200);
      assert.equal((await revokedResponse.json() as { status: string }).status, 'revoked');
      assert.equal(await devices.authorize(
        new Headers({ authorization: `Bearer ${issued.token}` })), null);
      assert.equal((await call('DELETE', cookieB, undefined, [issued.device.id])).status, 404);

      await db.update(session).set({ createdAt: new Date(Date.now() - 10 * 60_000) })
        .where(eq(session.userId, ownerA));
      assert.equal((await call('POST', cookieA, draft)).status, 401,
        'Issuance requires a fresh browser session');
      assert.equal((await call('GET', cookieA)).status, 200,
        'An unexpired session can still list devices');

      const live = (await devices.issue(ownerA, draft)).token;
      const output: unknown[][] = [];
      const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
      const originals = methods.map(name => console[name]);
      methods.forEach(name => { console[name] = (...values: unknown[]) => { output.push(values); }; });
      try {
        for (const token of [live, issued.token, expired.token, live + 'x']) {
          await devices.authorize(new Headers({ authorization: `Bearer ${token}` }));
        }
        const unavailable = createDeviceHandler({ origin, identify: auth.identity, devices: {
          ...devices, issue: async () => { throw new Error(`database failure ${live}`); },
        } });
        await db.update(session).set({ createdAt: new Date() }).where(eq(session.userId, ownerA));
        const failure = await unavailable(new Request(origin + '/api/v1/devices', {
          method: 'POST', headers: { origin, cookie: cookieA, 'content-type': 'application/json' },
          body: JSON.stringify(draft),
        }));
        assert.deepEqual([failure.status, await failure.json()], [503, { error: 'unavailable' }]);
      } finally {
        methods.forEach((name, index) => { console[name] = originals[index]; });
      }
      assert.deepEqual(output, [], 'Credentials and internal errors never reach the logs');
    } finally {
      const owners = [ownerA, ownerB].filter(Boolean);
      if (owners.length) await db.delete(user).where(inArray(user.id, owners));
      await db.$client.end();
    }
  });
