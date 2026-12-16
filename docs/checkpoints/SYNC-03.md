# SYNC-03 · Sync

## 2026-12-16T19:17:56.167Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Include provenance and review state in transaction changes. Cache linked metadata separately so existing integer enums stay stable. If Drift changes, generate schema and upgrade tests from 46.

## 2026-12-16T19:22:32.534Z | done | claude

- Work · Added sms_import sync records for provenance, sent in the posting transaction and cached beside the transaction under the same ID. Deleting a transaction drops its import record. Transactions and the legacy enums keep their shape.
- Files · backend/src/ledger/ledger.ts, backend/src/ledger/sync.ts, backend/src/payments/process.ts, budget/lib/struct/server/models.dart, budget/lib/struct/server/cache.dart, budget/test/hosted_sync_test.dart, contracts
- Evidence · 25 backend tests on PostgreSQL 18.4 and eight Flutter tests passed. Replay kept links, a category correction and a manual record; a dangling import rolled back. The legacy Drift tables and schema-46 files are identical to baseline 9cfbe50c, so no version-46 upgrade or export change exists to test.
- Next · WEB-04: read BudgetSnapshot.imports for labels and details.
