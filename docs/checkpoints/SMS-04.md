# SMS-04 · Payments

## 2026-12-16T19:27:11.183Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Generalize parsing for multiple templates, exclusions, localized decimal/grouping, currency aliases, required fields and explicit priorities. Add versioned create, preview, publish and rollback APIs.

## 2026-12-16T19:34:32.967Z | done | claude

- Work · Added a pure format engine with literal anchors, exclusions, locale-aware amounts and dates, currency aliases, priorities and explicit ties. Added versioned create, preview, publish with example checks, and rollback APIs. Live processing uses the owner's published formats and falls back to the built-in MoMo format.
- Files · backend/src/payments/template.ts, backend/src/payments/templates.ts, backend/src/payments/builtin.ts, backend/src/payments/process.ts, backend/src/auth/owner-route.ts, backend/drizzle/0005_template_active_version.sql, backend/tests/template.test.ts, backend/tests/templates-database.test.ts, contracts, cloudflare/worker.mjs
- Evidence · PostgreSQL 18.4: the preview equalled the posted transaction, preview wrote no change, ties, incomplete text and wallet mismatch went to review, a new version left earlier transactions unchanged and rollback restored version 1. Both contract simulations without contacts matched exactly. Lint and typecheck passed.
- Next · SMS-05: add contact and rule decisions in decide().
