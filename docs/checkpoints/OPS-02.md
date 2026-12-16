# OPS-02 · Ops

## 2026-12-16T19:02:46.113Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Wire Vercel Queues publishing and the authenticated callback. Send only a receipt ID. Implement bounded retries, lease expiry, failed-job inspection, pending-job reconciliation on authenticated refresh and daily scheduled recovery.

## 2026-12-16T19:09:51.949Z | done | claude

- Work · Publishes only the receipt ID after commit. The queue callback, authenticated refresh and daily cron all use one lease-based runner with five attempts and backoff. Failed jobs are listed at GET /api/v1/receipts, and expired message bodies are purged.
- Files · backend/src/payments/jobs.ts, backend/src/payments/runtime.ts, backend/src/payments/cron-route.ts, backend/src/app/api/queues, backend/src/app/api/cron, backend/src/app/api/v1/receipts, backend/vercel.json, backend/tests/sms-jobs.test.ts
- Evidence · Disposable PostgreSQL 18.4: failures before publish, after claim and after commit recovered without a second expense; out-of-order and replayed jobs were harmless; a poisoned job stopped after five attempts and was listed. Production build and loopback HTTP passed: with no queue available, a refresh posted one -1000 RWF expense. Real Vercel Queue delivery, its callback authentication and cron are untested until OPS-04.
- Next · UX-01: use /api/v1/devices and the last receipt state.
