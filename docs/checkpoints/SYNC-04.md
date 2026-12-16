# SYNC-04 · Sync

## 2026-12-16T20:34:58.785Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Extend sync DTOs, local upserts and deletion ordering to every hosted entity. Reconcile decimal precision, budgets, objectives and paid/upcoming transactions.

## 2026-12-16T20:36:19.357Z | done | claude

- Work · The app reads, caches and validates every hosted record type; unknown fields are kept; unknown types and expired cursors trigger a full download; version 1 caches are downloaded again
- Files · budget/lib/struct/server/{models,cache,repository}.dart; budget/test/hosted_sync_test.dart; budget/test/fixtures/sync_feed.json
- Evidence · 10/10 sync tests, 25/25 in the last full Flutter run before the import test was added; a feed recorded from the server code, applied one change at a time, equals a clean bootstrap with the same IDs, parents, totals and deletions
- Next · Screens should use ServerTransaction.countsInTotals for spending and hide ServerCategory.isReserved from pickers
