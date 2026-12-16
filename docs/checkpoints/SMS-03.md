# SMS-03 · Payments

## 2026-12-16T19:01:49.599Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Claim a receipt, run the initial payment template, resolve fallback category and write through the common posting service. Persist source, fee, parsed time, template version and review reason.

## 2026-12-16T19:02:45.292Z | done | claude

- Work · Added the receipt processor. It claims a job by lease, parses the sealed message, and commits the expense, change record, import link, dedup marker and receipt state in one transaction. Uncertain messages wait in needs_review with a contract reason. Posted bodies are purged.
- Files · backend/src/payments/process.ts, backend/tests/sms-process.test.ts
- Evidence · Disposable PostgreSQL 18.4: four concurrent processors created one -1000 RWF expense with fee 0 and 15:19:31Z; a failure before commit left no rows and recovered after lease expiry; duplicates, a category correction and a deletion survived redelivery; failed, USD, bad-date and unrelated messages changed no totals. Lint and typecheck passed.
- Next · OPS-02: call process(receiptId) from the queue callback and release failed leases with backoff.
