# SPEC-02 · Lead

## 2026-12-13T21:33:12.180Z | active | agent-contracts-v2

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Extend contracts for immutable template versions, span offsets, rule conditions, matched reasons, simulation results and review actions. Define how to handle ties and missing fields.

## 2026-12-13T21:38:48.446Z | done | agent-contracts-v2

- Work · Defined immutable template versions, deterministic half-open UTF-8 byte spans, typed AND rule conditions, durable matched reasons, side-effect-free simulation outcomes and idempotent review actions. Ties and missing required fields enter explicit review without a proposed transaction.
- Files · contracts/openapi.yaml, contracts/examples/automation.json, backend/tests/contracts.test.ts
- Evidence · Six contract tests passed. Swagger/OpenAPI references validated. Three simulations cover two dissimilar expenses and one income; byte spans round-trip accented and emoji text; KSh normalizes to KES; USD decimals stay strings; missing fee remains null with fee_missing. Template/rule ties and missing fields validate as review outcomes.
- Next · SMS-04 must convert SMS-01 UTF-16 indices to half-open UTF-8 byte offsets at the API boundary and use the new simulation and review schemas; SMS-01 remains unchanged.

## 2026-12-13T21:41:50.189Z | done | agent-contracts-v2

- Work · Narrowed the review-result assertion without weakening runtime schema validation.
- Files · backend/tests/contracts.test.ts
- Evidence · All six contract tests passed and full backend TypeScript checking completed with zero errors.
- Next · SMS-04 must convert SMS-01 UTF-16 indices to half-open UTF-8 byte offsets at the API boundary; SMS-01 remains unchanged.
