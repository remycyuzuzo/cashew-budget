# AUTH-02 · Auth

## 2026-12-13T21:32:44.583Z | active | agent-auth-devices

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Add session-only device issuance, list, expiry and revoke. Display a random submit-only token once and store its hash. Bind source and wallet to the authenticated owner.

## 2026-12-16T18:58:15.463Z | done | agent-auth-devices

- Work · Verified session-only issuance, list, expiry and revoke. Replaced a log assertion that could not fail with one that captures every console method during live, revoked, expired and malformed token use and an injected server failure.
- Files · backend/src/auth/devices.ts, backend/src/auth/device-route.ts, backend/src/app/api/v1/devices, backend/tests/auth-devices.test.ts
- Evidence · Disposable PostgreSQL 18.4: device test passed with no skips. Revoked, expired, wrong-scope and cookie-only credentials rejected; a phone bearer has no browser identity. Lint and typecheck passed.
- Next · SMS-02: call authorize() from POST /api/v1/sms. UX-01 can use the devices API.
