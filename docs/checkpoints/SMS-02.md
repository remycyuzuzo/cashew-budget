# SMS-02 · Payments

## 2026-12-16T18:58:18.303Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Implement `POST /api/v1/sms` with size, source, credential and rate checks. Store the encrypted receipt and pending job together. Return 202 after commit, stable replay identity and 409 for reused IDs with changed content.

## 2026-12-16T19:01:48.592Z | done | claude

- Work · Added POST /api/v1/sms. It checks the device token, source, size, schema and a per-device limit, refuses one-time codes, then commits an AES-256-GCM sealed receipt and its pending job together.
- Files · backend/src/payments/inbox.ts, backend/src/payments/sms-route.ts, backend/src/app/api/v1/sms/route.ts, backend/src/config.ts, backend/.env.example, backend/README.md, backend/tests/sms-intake.test.ts
- Evidence · Disposable PostgreSQL 18.4: rollback before commit stored nothing and returned 503; racing and repeated deliveries returned one receipt; changed content returned 409; no message or token appeared in rows or logs. Lint and typecheck passed.
- Next · SMS-03: claim pending_jobs rows, open the body with createInboxCipher and post through saveTransaction.
