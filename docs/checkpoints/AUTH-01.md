# AUTH-01 · Auth

## 2026-12-12T22:18:18.567Z | active | agent-auth

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Mount Better Auth under `/api/auth/*`. Add private account provisioning, email/password login, sign-out, reset or private recovery, revocation, rate limits and CSRF/origin checks. Define a 30-day trusted-device option and require fresh login for sensitive actions.

## 2026-12-12T22:24:36.449Z | active | agent-auth

- Work · Created private account and recovery CLI, sign-in, sign-out, revoke-other-sessions, session identity and SQL rate limits
- Files · backend/src/auth, backend/src/app/api, backend/scripts/account.ts, backend/drizzle/0001_login_attempts.sql, backend/tests/auth.test.ts
- Evidence · Passed test with PostgreSQL 18.4 using ephemeral credentials. Wrong origin, signup disabled, token exclusion, secure cookie, 30-day and short sessions, freshness, logout, reset, revocation, throttle verified.
- Next · Test the production build with live loopback HTTP and PostgreSQL. Document local setup.

## 2026-12-12T22:27:14.108Z | done | agent-auth

- Work · Implemented private credentials, recovery, hard session expiry, auth endpoint allowlist, origin enforcement and login throttling.
- Files · backend/src/auth, backend/src/app/api/auth, backend/src/app/api/v1/me, backend/scripts/account.ts, backend/scripts/smoke.mjs, backend/drizzle/0001_login_attempts.sql, backend/README.md
- Evidence · Full 11-test backend suite passed with PostgreSQL. Next production build plus HTTP smoke confirmed cookie login, me, logout and immediate 401 on replay. CLI provisioning tested. Browser proxy and Flutter sign-in remain.
- Next · Use authService().identity for API-02. Use identity(headers, true) before credentials in AUTH-02.
