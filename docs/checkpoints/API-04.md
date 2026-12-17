# API-04 · Backend

## 2026-12-16T19:46:35.143Z | active | api

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Implement remaining entity writes, batch operations, paired transfers, balance corrections, recurring entries and change records. Assign one server owner for scheduled work with a unique occurrence key.

## 2026-12-16T20:17:36.889Z | active | api

- Work · Added writes for goals, budgets, limits, titles, recurrences, category and wallet details, plus atomic batches, transfers, balance corrections, settings and server-owned recurring entries. All emit change records and appear in the bootstrap.
- Files · backend/src/ledger/*.ts, backend/src/app/api/v1/{batch,transfers,corrections,settings,bootstrap,changes}, cloudflare/worker.mjs, backend/tests/ledger-entities.test.ts
- Evidence · PostgreSQL 18.4: 42 of 42 backend tests passed, including parallel opens, retries, rollback and feed-versus-snapshot equality. Worker 5 of 5. Lint, typecheck, production build and HTTP smoke passed.
- Next · Describe the new records in contracts/openapi.yaml once the main lane commits its edits there.

## 2026-12-16T20:26:01.023Z | done | api

- Work · Described batches, transfers, corrections, settings and the new records in the contract. Tests now check every bootstrap and change page against it.
- Files · contracts/openapi.yaml, contracts/examples/payment.json, backend/tests/ledger-entities.test.ts
- Evidence · PostgreSQL 18.4: contract tests and the four ledger entity tests passed (10 of 10). Full suite passed 42 of 42 at the previous checkpoint. Not tested in a browser; the Flutter client needs SYNC-04 to read the new records.
- Next · SYNC-04: read the new records in the client. API-05: staged import.

## 2026-12-17T00:14:58.820Z | done | api

- Work · Review fixes. A scheduled entry can no longer change direction or currency (422 instead of 503), and a wallet stays while an active phone posts to it
- Files · backend/src/ledger/ledger.ts, entities.ts, tests/ledger-entities.test.ts
- Evidence · Import and ledger entity tests passed on PostgreSQL 18.4 with new cases for each fix. Lint and typecheck clean
- Next · Full backend suite and production build run with OPS-05
