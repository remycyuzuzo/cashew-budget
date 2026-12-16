# API-05 · Backend

## 2026-12-16T20:26:02.064Z | active | api

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Implement a staged, owner-scoped import with validation, dry-run report, resumable chunks, batch identifier and atomic activation. Keep old scanner templates as disabled drafts.

## 2026-12-16T20:33:13.638Z | done | api

- Work · Added a staged import for schema 46 backups: start or resume by file fingerprint, send raw rows in chunks, exclude broken rows, dry-run report with balances per wallet, then one atomic activation. Scanner templates arrive as disabled drafts. Also fixed editing a budget that excludes a deleted transaction.
- Files · backend/src/ledger/{import,import-plan,entities}.ts, backend/src/app/api/v1/imports, contracts/openapi.yaml, cloudflare/worker.mjs, backend/tests/import.test.ts
- Evidence · PostgreSQL 18.4: 45 of 45 backend tests passed. Covers a missing reference refused before activation, an interrupted import resumed, the same batch replayed and two parallel activations, with fixture balances of 7,000 and 2,000 RWF and 12.50 USD. Lint, typecheck, production build, HTTP smoke and worker tests passed. Synthetic rows only; no real backup was tried.
- Next · UX-05: build the wizard on /api/v1/imports. Rows are raw SQLite values and each request must stay under 32 KB. An import is refused if wallet 0 already holds hosted records.
