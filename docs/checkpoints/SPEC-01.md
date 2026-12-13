# SPEC-01 · Lead

## 2026-12-12T21:52:49.581Z | active | agent-contracts

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Write `contracts/openapi.yaml` and synthetic JSON examples for login/session, money, IDs, versions, receipts, sync and common errors. Define private ownership and server authority.

## 2026-12-12T21:55:53.203Z | active | agent-contracts

- Work · Added fictional request, receipt, conflicting replay and ledger examples
- Files · contracts/examples/payment.json
- Evidence · Synthetic case only, schemas pending
- Next · Define OpenAPI 3.1 and validate example fixtures

## 2026-12-12T22:02:41.564Z | done | agent-contracts

- Work · Defined account identity, login, SMS replay, decimal strings, sync, change and failure contracts
- Files · contracts/openapi.yaml, contracts/examples/payment.json, backend/tests/contracts.test.ts
- Evidence · Backend npm test passed 3 contract tests including OpenAPI, fixtures, sign, invalid currencies and client ownership. Runtime duplicate protection remains SMS-02.
- Next · Use these fixtures unchanged for SMS-01 and database mappings.
