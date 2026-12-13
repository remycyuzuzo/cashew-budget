import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq } from 'drizzle-orm';
import { connect } from '../src/db/client';
import { session, user } from '../src/db/schema';
import { manageAccount } from '../src/auth/manage';
import { createAuthService } from '../src/auth/service';

const connectionString = process.env.TEST_DATABASE_URL;
test('private login, bounded sessions, fresh checks, revocation, recovery and throttle',
  { skip: !connectionString && 'Requires a disposable cashew_test database' },
  async () => {
    const url = new URL(connectionString!);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/cashew_test');
    assert.equal(url.search, '');
    const db = connect(connectionString!);
    const origin = 'https://budget.example.invalid';
    const email = randomUUID() + '@example.invalid';
    const password = randomUUID();
    const replacement = randomUUID();
    const auth = createAuthService(db, {
      BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomUUID(), DATABASE_URL: connectionString!,
    });
    function post(path: string, body: object, cookie = '', from = origin) {
      return auth.handle(new Request(origin + '/api/auth/' + path, {
        method: 'POST', headers: { origin: from, cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }));
    }
    const login = (secret = password, rememberMe = true) =>
      post('sign-in/email', { email, password: secret, rememberMe });
    const asHeaders = (cookie: string) => new Headers({ cookie });
    async function signIn(secret = password, trusted = true) {
      const result = await login(secret, trusted);
      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), { success: true });
      const cookies = result.headers.getSetCookie();
      const token = cookies.find(c => c.startsWith('__Secure-better-auth.session_token='));
      assert.ok(token, 'Missing secure session cookie');
      for (const attribute of [/; Secure/i, /; HttpOnly/i, /; SameSite=Lax/i]) {
        assert.ok(attribute.test(token), 'Missing cookie flag');
      }
      if (trusted) assert.ok(/Max-Age=2592000/.test(token));
      else assert.ok(!/Max-Age|Expires/i.test(token));
      return cookies.map(c => c.split(';')[0]).join('; ');
    }
    try {
      await migrate(db, { migrationsFolder: './drizzle' });
      const id = await manageAccount(db, 'create', email, password);
      assert.equal((await post('sign-up/email', { email, password })).status, 404);
      assert.equal((await post('sign-in/email', {}, '', 'https://other.example.invalid')).status, 403);
      assert.equal((await post('sign-in/email', {}, '', '')).status, 403);
      assert.equal((await login(randomUUID())).status, 401);
      const first = await signIn();
      const second = await signIn();
      const owner = { id, email, timezone: 'Africa/Kigali' };
      assert.deepEqual(await auth.identity(asHeaders(first)), owner);
      assert.equal(await auth.identity(new Headers({ cookie: first, 'x-cashew-account': 'another-account' })), null);
      assert.deepEqual(await auth.identity(new Headers({ cookie: first, 'x-cashew-account': id })), owner);
      assert.deepEqual(await auth.identity(asHeaders(second), true), owner);
      assert.equal((await post('revoke-other-sessions', {}, second)).status, 200);
      assert.equal(await auth.identity(asHeaders(first)), null);
      // Age the fixture rows without waiting in real time.
      await db.update(session).set({ createdAt: new Date(Date.now() - 3600_000) }).where(eq(session.userId, id));
      assert.equal(await auth.identity(asHeaders(second), true), null);
      assert.deepEqual(await auth.identity(asHeaders(second)), owner);
      assert.equal((await post('revoke-other-sessions', {}, second)).status, 401);
      await db.update(session).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(session.userId, id));
      assert.equal(await auth.identity(asHeaders(second)), null);
      const temporary = await signIn(password, false);
      assert.equal((await post('sign-out', {}, temporary)).status, 200);
      assert.equal(await auth.identity(asHeaders(temporary)), null);
      const beforeReset = await signIn();
      await manageAccount(db, 'reset', email, replacement);
      assert.equal(await auth.identity(asHeaders(beforeReset)), null);
      assert.equal((await login(password)).status, 401);
      assert.deepEqual(await auth.identity(asHeaders(await signIn(replacement))), owner);
      assert.equal((await login(replacement)).status, 200);
      assert.equal((await login(replacement)).status, 429);
    } finally {
      await db.delete(user).where(eq(user.email, email));
      await db.$client.end();
    }
  });
