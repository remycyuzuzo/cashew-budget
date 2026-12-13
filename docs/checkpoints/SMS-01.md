# SMS-01 · Payments

## 2026-12-12T22:05:46.136Z | active | agent-payments

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Build a pure TypeScript parser over a declarative template. Start with the reference case. Return typed candidates, source spans, currency, direction, event time, fee, reference, warnings and a review reason.

## 2026-12-12T22:18:18.415Z | active | agent-payments

- Work · Implemented literal MoMo parsing with exact decimal strings, source spans, time conversion, warning and review paths
- Files · backend/src/payments/parse.ts, backend/tests/parse.test.ts
- Evidence · 4 parser tests passed with tsx. Missed fee anchor, malformed grouping and candidate noise need one more review
- Next · Check fee label ambiguity and filter merchant digits from candidate highlights

## 2026-12-12T22:19:00.436Z | done | agent-payments

- Work · Implemented deterministic first-template parser for Kigali outgoing messages with candidate spans. Fee, balance and principal stay distinct.
- Files · backend/src/payments/parse.ts, backend/tests/parse.test.ts
- Evidence · All four parser tests passed including review cases, aliases, exact decimals, merchant digits and emoji spans. Pure parser only. Intake, persistence and user templates still pending.
- Next · Connect to posting in SMS-03 and use the typed result in SPEC-02.
