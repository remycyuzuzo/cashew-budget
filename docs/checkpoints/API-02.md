# API-02 · Backend

## 2026-12-12T22:27:42.206Z | active | agent-backend

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Implement account-owned wallet, category and transaction list/create/update/delete APIs with a shared posting service. Enforce decimal scale, direction, valid relationships, operation IDs and expected version on edits.

## 2026-12-12T22:30:36.798Z | active | agent-backend

- Work · Implemented manual wallet, category and expense creation, updates, deletion, scoped reads and operation replay with atomic change records. Added HTTP smoke checks.
- Files · backend/src/ledger/ledger.ts, backend/src/app/api/v1/[resource]/[[...id]]/route.ts, backend/drizzle/0002_ledger_operations.sql, backend/tests/ledger.test.ts, backend/scripts/smoke.mjs
- Evidence · PostgreSQL ledger test passed, including concurrent retry and stale edits. Fixed DTO narrowing after first typecheck.
- Next · Run authenticated production HTTP smoke on isolated cashew_test. Confirm 201, 409 and deletion.

## 2026-12-12T22:32:36.243Z | done | agent-backend

- Work · Account-scoped CRUD for wallets, categories and transactions, ordered change records, idempotency and optimistic concurrency
- Files · backend/src/ledger, backend/drizzle/0002_ledger_operations.sql, backend/tests/ledger.test.ts, backend/scripts/smoke.mjs, contracts/openapi.yaml
- Evidence · PG race test passed. Typecheck, lint and Next production build passed. Cookie-authenticated HTTP created wallet and category, posted one -1000 RWF expense twice, verified one result, edited it, rejected a stale edit, deleted and verified 404. Sign-out invalidated session.
- Next · API-03 bootstrap and change pages. Client must not advance its sync cursor from mutation responses.
