import { createHmac } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { sql, lt } from 'drizzle-orm';
import { z } from 'zod';
import { requireConfig } from '../config';
import { database, type Database } from '../db/client';
import * as schema from '../db/schema';
import { emailAddress } from './manage';

const freshMs = 5 * 60 * 1000;
const trustedSeconds = 30 * 86400;
const login = z.strictObject({
  email: emailAddress,
  password: z.string().min(1).max(128),
  rememberMe: z.boolean(),
});
const knownPaths = new Set(['/api/auth/sign-in/email', '/api/auth/sign-out', '/api/auth/revoke-other-sessions']);

export function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function createAuthService(db: Database, config: ReturnType<typeof requireConfig>) {
  const origin = config.BETTER_AUTH_URL;
  const auth = betterAuth({
    appName: 'Cashew',
    baseURL: origin,
    secret: config.BETTER_AUTH_SECRET,
    trustedOrigins: [origin],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    user: { additionalFields: { timezone: { type: 'string', input: false, required: false } } },
    session: { expiresIn: trustedSeconds, disableSessionRefresh: true,
      freshAge: freshMs / 1000, cookieCache: { enabled: false } },
    advanced: {
      useSecureCookies: origin.startsWith('https:'),
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', path: '/' },
    },
    logger: { disabled: true },
  });

  // The same limit applies across server instances and unknown accounts.
  // No client-controlled forwarded IP header is trusted.
  async function allowLogin(email: string) {
    const key = createHmac('sha256', config.BETTER_AUTH_SECRET).update('login:' + email).digest('hex');
    const table = schema.loginAttempts;
    await db.delete(table).where(lt(table.expiresAt, sql`now()`));
    for (const [bucket, max] of [['global', 100], [key, 8]] as const) {
      const [row] = await db.insert(table).values({
        key: bucket, expiresAt: sql`now() + interval '5 minutes'`, attempts: 1,
      }).onConflictDoUpdate({
        target: table.key,
        set: { attempts: sql`${table.attempts} + 1` },
        setWhere: sql`${table.attempts} < ${max}`,
      }).returning({ attempts: table.attempts });
      if (!row) return false;
    }
    return true;
  }

  async function identity(headers: Headers, fresh = false) {
    const result = await auth.api.getSession({ headers, query: { disableRefresh: true } });
    if (!result || (fresh && Date.now() - result.session.createdAt.getTime() >= freshMs)) return null;
    // A second tab can replace the cookie while the first tab is editing.
    const expected = headers.get('x-cashew-account');
    if (expected !== null && expected !== result.user.id) return null;
    return { id: result.user.id, email: result.user.email, timezone: result.user.timezone ?? 'Africa/Kigali' };
  }

  async function handle(request: Request) {
    const path = new URL(request.url).pathname;
    if (!knownPaths.has(path) || request.method !== 'POST') return fail(404, 'not_found');
    if (request.headers.get('origin') !== origin || request.headers.get('sec-fetch-site') === 'cross-site') {
      return fail(403, 'forbidden');
    }
    const headers = new Headers({ origin, 'content-type': 'application/json' });
    const cookie = request.headers.get('cookie');
    if (request.headers.has('x-cashew-account') && path !== '/api/auth/sign-in/email' &&
        !await identity(request.headers)) return fail(401, 'unauthorized');
    if (cookie) headers.set('cookie', cookie);
    let body = '{}';
    if (path === '/api/auth/sign-in/email') {
      if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return fail(422, 'invalid_input');
      if (Number(request.headers.get('content-length')) > 4096) return fail(413, 'too_large');
      const input = login.safeParse(await request.json().catch(() => null));
      if (!input.success) return fail(422, 'invalid_input');
      if (!await allowLogin(input.data.email)) return fail(429, 'rate_limited');
      body = JSON.stringify(input.data);
    } else if (path === '/api/auth/revoke-other-sessions' && !await identity(headers, true)) {
      return fail(401, 'unauthorized');
    }
    const response = await auth.handler(new Request(origin + path, { method: 'POST', headers, body }));
    if (!response.ok) {
      if (response.status === 429) return fail(429, 'rate_limited');
      if (response.status >= 500) return fail(503, 'unavailable');
      return fail(401, 'unauthorized');
    }
    // Keep the library's raw session token out of the JSON visible to Flutter.
    const result = Response.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } });
    for (const cookie of response.headers.getSetCookie()) result.headers.append('Set-Cookie', cookie);
    return result;
  }
  return { identity, handle };
}

export type AuthService = ReturnType<typeof createAuthService>;

let service: AuthService | undefined;
export function authService() {
  return service ??= createAuthService(database(), requireConfig());
}
