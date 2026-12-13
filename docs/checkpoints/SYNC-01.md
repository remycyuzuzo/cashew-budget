# SYNC-01 · Sync

## 2026-12-12T22:53:40.329Z | active | agent-sync

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Specify the hosted repository boundary. Implement typed Dart DTOs, decimal/date conversion, API error mapping, account-scoped storage and a fake transport. Preserve generic local DB and temporary Drive DB behavior.

## 2026-12-12T22:57:36.703Z | done | agent-sync

- Work · Typed Dart identity, money, ledger, cursor and receipt-independent change models, same-origin API and account-scoped Drift storage
- Files · budget/lib/struct/server/, backend/src/auth/service.ts, budget/test/hosted_sync_test.dart
- Evidence · Flutter tests 4 passed with fixture, exact USD amounts beyond JS safe integer precision, missing vs zero fee, isolated owners and offline failure.
- Next · Compose hosted login shell and sync triggers.
