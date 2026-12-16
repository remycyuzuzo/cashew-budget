# Cashew project diary

**Resume here after an interruption.** This file records shared decisions and milestone handoffs. The latest entry in each task's `docs/checkpoints/<ID>.md` records the work actually attempted. The working tree and reproducible tests take precedence over an old entry. Times are in Kigali unless marked UTC.

## Resume in a new Codex chat

Paste this into a new session opened in the same checkout.

> Continue BudgettingApp from AGENTS.md and docs/project-diary.md. Run the status commands, compare the latest task checkpoints with the current files, and resume unfinished work before selecting the next ready task from docs/development-plan.md. Preserve unrelated edits. Complete and verify one small change at a time, record its evidence and next action immediately, and continue within the scope I assigned. Do not publish or migrate real data based only on this handoff.

From the project root in PowerShell, run the following read-only checks.

```powershell
git status --short --branch --untracked-files=all
git log -1 --oneline
git diff --stat
git diff --cached --stat
node scripts/progress.mjs
```

1. Inspect active, paused, blocked and review entries. Run `node scripts/progress.mjs show WEB-01` with the relevant ID. Check the files listed there and any newer changes. Git diff omits untracked files.
2. An active entry can mean a session ended mid-edit. Check whether another agent is still working. If interrupted, rerun the last relevant test, inspect partial output, and record a fresh checkpoint. Preserve any failing reproduction. Never start over solely because the conversation is empty.
3. For an external operation, inspect the actual migration ledger, provider deployment or remote resource first. If its outcome is unknown, record that and reconcile before retrying. If blocked, continue an independent ready task.
4. If no work is underway, start with **SPEC-01**. The first parallel assignments and commands are in the [development plan](development-plan.md). If Node is unavailable, read the plan and checkpoint files directly.

## What to record

The agent working on a task owns its checkpoint file. Record a start **before editing**, then update after each coherent edit, test, decision or failure. Before an operation that may stop a session, capture the intended action first. Keep the latest entry useful by itself. Include paths, evidence, remaining risk and one exact next action. Record a commit or deployment identifier only if it exists. Use `not run` for unverified work. Only the coordinator adds project-wide decisions and milestone results here.

The files survive a chat ending when the checkout survives. Files that have not been committed and pushed are local to this checkout. For a handoff on another machine, include the relevant changes, new files and checkpoints in the normal Git handoff. A new clone cannot reconstruct local-only work. No automatic credit warning or final write is assumed.

## Decision log

| Decision | Agreement or working default | Reason |
|---|---|---|
| D01 · Agreed | Keep Flutter Web on Cloudflare. Build a TypeScript API using Next.js Route Handlers on Vercel. Use Neon PostgreSQL, Drizzle ORM, Better Auth and Vercel Queues. | Continue on Windows with an iPhone Shortcut. No native iOS build is required. The earlier Laravel, Render and Cloudflare Queues proposals are superseded. |
| D02 · Agreed | Server-side templates learn from highlighted examples. Save valid payments automatically, show their origin and allow manual correction. Support contact, time and amount rules. | Each provider format can change independently. No external AI inference service is required. |
| D03 · Proposed default | Personal, non-commercial use. Target zero monthly cost. Use Frankfurt for both API and database if available. Start with an RWF wallet and Africa/Kigali time. | Keep compute near the data. Confirm free quotas and device behavior before rollout. |
| D04 · Agreed | PostgreSQL owns all application records. The Flutter app is hosted-only and uses a separate Drift read cache per account; it has no local/offline mode. Do not silently erase legacy browser data. | The hosted product is the only required version. Server authority prevents two writers, stale browser snapshots and account leakage while retaining a recovery path for old data. |
| D05 · Proposed default | Request 30-day trusted sessions with revocation. Browser calls use the Cloudflare origin. The Shortcut posts directly to the Vercel SMS endpoint using a submit-only token. | Separate browser identity from unattended ingestion. Verify Safari cookies on a real device. |
| D06 · Agreed 2026-12-16 | An SMS expense records principal plus its known fee, exactly. The principal and fee are kept as metadata. Zero adds nothing. A missing fee is unknown: record the principal and warn. Income and entries already posted never change. Uncertain payments stay out of totals. Valid uncategorized payments count immediately. | Remy chose one entry that matches the wallet debit over a separate fee expense. Never record the balance as an expense. |

## Session log

### 2026-12-12 · Planning baseline

- **Checkout** · GitHub fork `remycyuzuzo/cashew-budget`, branch `main`, HEAD `9cfbe50c16d95429891d44faf5f2c77a3abdb93b`. Local root on this PC is `C:\Users\remyc\Desktop\projects\cashew-budget`. Use repository-relative paths below.
- **Preserve** · The two dependency files already had user changes, including `intl: 0.20.2`. Initial Git blob hashes were `5a0394bbf33943738c88e0992500f34ab2a5a095` for `budget/pubspec.yaml` and `742a52403c5028763deacab2d18985d7a7f093fd` for `budget/pubspec.lock`. They are identifiers to compare, never instructions to revert. The two earlier plans were local untracked files.
- **Inspected** · Cashew 5.4.3+416 uses Drift schema 46, a global database, IndexedDB on web, optional Drive sync, Firebase sharing, Android notification scanning and a template editor. The starter widget test is an obsolete counter example. See the [repository map](web-automation-plan.md#2-repository-map).
- **Prior experiment** · A temporary whole-file server was set aside. Never deploy it as the hosted database. A separate debug compilation worked with four dependency updates on Flutter 3.41.7. That experiment was reverted. No successful release build, live browser transaction or device automation has been verified in this checkout. The installed SDK cache was read-only in the previous environment. Reproduce with a writable toolchain if needed.
- **Implementation state** · No Next.js backend, hosted sync, production schema, queue consumer, deployment or iPhone connection has been created here. Planning artifacts are not completed implementation tickets.
- **First test to aim for** · Save one expense from a signed-in Windows browser. Reopen it in a fresh browser without Drive. Follow with a fictional MoMo message sent twice while the browser is closed. Expect one debit and a manual category correction that survives replay.
- **Next** · Start SPEC-01 by recording the request, response, date, amount and identity contracts using the synthetic example in the development plan. WEB-01, API-01 and QA-01 can begin independently.

### 2026-12-12 · Planning handoff verified

- **Delivered** · The root AGENTS.md points new sessions here. The development plan contains 46 delivery tasks across six phases and ten assignable roles. The product and deployment guides now agree on the Next.js stack. The status helper reads the task tables and keeps a separate append-only Markdown history for each started task.
- **Evidence** · On Node 22.16.0, `node --test scripts/progress.test.mjs` passed all four tests using temporary files. Tests covered claim conflicts, recovery across processes, ownership transfer, blocked work, incomplete evidence, reopened dependencies, bad plans and an interrupted checkpoint. A local documentation check resolved 70 internal links including 52 anchors. All 46 tasks are on a dependency path to the final cutover.
- **Trial run** · In a disposable copy of the actual plan, simulating completion of SPEC-01, WEB-01, API-01 and QA-01 unlocked DB-01, OPS-01, SMS-01 and SYNC-01. No trial notes were copied to the real checkout.
- **Actual state** · `node scripts/progress.mjs` reports 0/46 delivery tasks complete, four ready and 42 waiting. No one has claimed a delivery task. Both existing dependency file hashes still match the baseline. The planning files and helper are local and uncommitted. No application build, provider deployment, user data migration or real-device test was performed in this planning session.
- **Resume when implementation is requested** · Run `node scripts/progress.mjs show SPEC-01`. Record the claim with `node scripts/progress.mjs start SPEC-01 agent-contracts`. First save a fictional payment request, its accepted receipt and a conflicting replay as contract examples. Verify the signed RWF amount and timestamp against the reference case. Log the paths, validation outcome and next action before expanding the schemas.

### 2026-12-13 · Local implementation and tests

- **Scope** · Implementation started late on 12 December in Kigali. The project remains on the original Git baseline with local changes. See the [backend setup](../backend/README.md) for Docker, native PostgreSQL, credentials and test commands. The original planning entries above are historical. Use the tracker and actual worktree for status.
- **Delivered** · SPEC-01, WEB-01, API-01, QA-01, DB-01, AUTH-01, SMS-01 and API-02 passed their checks. The Next.js backend now has private cookie authentication and PostgreSQL wallet, category and transaction APIs. The deterministic SMS parser is a standalone function with synthetic tests. It has no intake endpoint yet. Flutter remains in its original local mode.
- **Flutter evidence** · In an isolated copy on Flutter 3.41.7, the original release failed on obsolete carousel, layout and Flutter theme APIs. Pinned four compatible packages and made flutter_test a direct development dependency. Preserved the existing intl 0.20.2 edit and pre-existing lock changes. The release built using the resolved offline package configuration and `--no-pub --release --no-tree-shake-icons --no-wasm-dry-run`. It had 404 assets, largest 12,559,832 bytes. The RestartApp widget test passed. In a fresh browser origin, a fictional USD 123 monthly budget remained after a full reload without Google login. No native iOS or hosted Flutter sign-in was tested.
- **Build limits** · The sandbox denied Pub's active_roots bookkeeping after resolving packages. A normal fresh `flutter pub get` on a writable cache remains a separate check. Pub also flagged existing archive 3.3.7 advisories GHSA-9v85-q87q-g4vg and GHSA-r285-q736-9v95. Review these before enabling real backup imports. Native platform compatibility and old plugin warnings remain unverified.
- **Storage evidence** · Docker Compose configuration validated. Docker engine pipe access was denied in this environment. A dedicated temporary PostgreSQL 18.4 cluster on loopback ran the actual migrations and synthetic database tests. It contains no real account data. The Docker image, Vercel, Neon, Cloudflare, iPhone and real budget have not been used for these tests.
- **Decisions** · Explicit rememberMe sessions have a fixed 30-day lifetime, regular sign-ins use a session cookie with a one-day server limit, and revoking other sessions requires login within five minutes. Provisioning and password recovery are CLI-only. Account ownership comes from the session. Monetary amounts stay decimal strings. Writes use a client UUID per operation and a version string for edits. The account row serializes mutations. A retry returns the original change without reapplying it or advancing a client cursor.
- **Ledger evidence** · A production loopback HTTP test provisioned a fictional account, signed in, created a wallet, category and 1,000 RWF expense, retried the submission, read back one entry, edited it, rejected a stale edit, deleted it, observed 404 and verified logout revoked the cookie. PostgreSQL negative tests also rejected cross-owner references and invalid precision. No live accounts or credentials belong in checkpoints.
- **QA** · Three inventory tests and four tracker tests passed. Source analysis and manual scenarios are in [the regression matrix](../qa/local-regression.md). Hosted browser, phone and real-data acceptance tests are outstanding.

### 2026-12-13 · Verified handoff at 9 of 46

- **API-03 complete** · The server now exposes an initial budget snapshot and ordered pages of subsequent changes. New accounts with zero ledger history receive wallet `0` in RWF and direction-specific Uncategorized categories on first bootstrap. Request bootstrap before manually creating a budget. The sync cursor is per user. Never carry it across sign-ins to different accounts.
- **Final verification** · 13 backend tests passed with the PostgreSQL integrations enabled and none skipped. Lint, TypeScript checking and the production Next.js build passed. Real loopback HTTP verified initial defaults, cookie authentication, an editable RWF expense, duplicate prevention, two pages of changes including a deletion, the final snapshot and session revocation. The PostgreSQL test also inserted while paginating and checked isolation between owners. The private test server and cluster were stopped.
- **Next in a single session** · Run `node scripts/progress.mjs show SYNC-01`. Claim it, then build Dart types and round-trip tests for [the shared synthetic fixture](../contracts/examples/payment.json) under `budget/lib/struct/server/`. Preserve signed decimal strings, UTC and per-user cache keys. Follow with SYNC-02 and WEB-02. The browser still needs the proxy, login screen and read/write wiring before manual hosted budgeting works. No iPhone shortcut is connected.
- **Independent work** · OPS-01 can implement the browser proxy. DB-02 can extend the schema for device tokens, receipts and leased jobs. SPEC-02 can define editable templates and rules. Use separate owners for these scopes. The tracker has four ready tasks, 33 waiting and no active claims at this handoff. The local changes have not been committed or deployed.

### 2026-12-13 — Hosted Flutter budget and browser checks

- **Implementation** — SYNC-01, SYNC-02, WEB-02 and OPS-01 added the typed Dart API, per-account Drift cache, hosted login and Cloudflare routing. WEB-03 added online wallet, category and transaction forms. Hosted mode is opt-in by URL or build flag. PostgreSQL owns each committed record. Server responses check the account expected by the open tab.
- **Checkpoint** — The hosted Flutter release and production Next.js server built. All seven Flutter tests passed, including retention of an expense draft and reuse of its operation ID after a lost response. Three Worker tests and the real PostgreSQL authentication integration passed. Builds used the resolved, offline Flutter dependency set. Existing native-plugin warnings are still present.
- **Browser evidence** — The production Flutter bundle, local Worker routing and Next.js connected to a disposable loopback PostgreSQL 18.4 database. A Windows Chromium tab created a synthetic 1,000 RWF expense and a fresh tab retrieved it. One tab changed the amount to 1,250 RWF. A stale save in the other tab preserved its note and showed both amounts in the conflict dialog. Reloading displayed exactly one expense and a wallet balance of -1,250 RWF.
- **Browser isolation and deletion** — Signing out cleared the first account's tab cache. The second account showed an empty MoMo wallet. Returning to the first recovered its 1,250 RWF expense. Deleting the expense and reloading left a zero balance. Opening local mode displayed the original Cashew onboarding in the same release.
- **Restart evidence** — Both phases of [the recovery test](../qa/hosted-recovery.mjs) passed against a separate synthetic database. PostgreSQL, Next.js and the proxy were stopped and started between phases. Fresh authenticated HTTP sessions retrieved exactly one paid 1,000 RWF expense after restart. The second owner could not retrieve it. A stale edit was rejected, and deletion restored the original total. The temporary services were stopped.
- **Verification limits** — QA-02 is in review. This session had one Chromium profile, with separate tabs, two test accounts and independent HTTP sessions. Clearing site data in an independently installed second browser profile and checking Safari on a physical iPhone are outstanding. Targeted Dart analysis had no errors. It reported the experimental Drift web API and deprecation notices for dart:html and the DropdownButtonFormField value property.
- **Resume at 14 of 46** — WEB-03 is done. Run `node scripts/progress.mjs show QA-02` for the remaining [browser procedure](../qa/local-regression.md). DB-02 is ready for implementation of SMS devices, receipts, deduplication and jobs. SPEC-02 can proceed independently on template and rule contracts. The [hosted setup](../cloudflare/README.md) includes both browser and API origins. Changes are local and uncommitted. Cloud deployment and the iPhone Shortcut intake endpoint are pending.

### 2026-12-13 - Hosted-only Flutter runtime

- **Decision** - The hosted application is now the only required product. D04 supersedes the earlier rollout plan that kept the original local UI available. PostgreSQL remains authoritative and Drift remains only an account-scoped read cache.
- **Implementation** - `budget/lib/main.dart` now launches `HostedApp` unconditionally. Removed the URL/build mode branch, Firebase and legacy database startup, the settings switch, the login-screen local-budget link and the platform redirect helper. User-facing labels now say Budget rather than Hosted budget.
- **Data safety** - This change makes the legacy interface unreachable but does not delete its source or silently erase an existing legacy IndexedDB database. Migration or deletion of old data remains an explicit future operation.
- **Evidence** - Eight targeted Flutter tests passed, including the hosted-only production-root assertion and absence of a local-budget action. The final Flutter 3.41.7 release build completed in 100.2 seconds. Its 2,833,985-byte JavaScript bundle contains the hosted sign-in label and none of `Open local budget`, `mode=local`, `mode=hosted`, `CASHEW_HOSTED` or the legacy default initializer. Whole-source analysis found zero errors; 149 upstream warnings remain in unreachable legacy files. Three Worker and four tracker tests passed.
- **Next** - QA-02 should repeat its two-profile recovery check at the root URL and confirm former mode query parameters still show the hosted sign-in shell. AUTH-02 remains the next independent delivery task.

### 2026-12-16 - SMS server pipeline

- **Implementation** - AUTH-02, DB-03, SMS-02 to SMS-06, OPS-02, UX-01, SYNC-03 and WEB-04 are done, one commit each. A phone message is encrypted, queued and posted once through the ledger. Formats are versioned. A category comes from the contact, then ordered rules, then the format default, then Uncategorized. Owners can approve, correct, reject or mark a message as a duplicate.
- **Interfaces** - New session routes: `devices`, `templates`, `contacts`, `rules` and `receipts`. `POST /api/v1/sms` stays phone-only and outside the browser proxy. Migrations 0004 to 0008 are required; 0008 prepares API-04 and API-05. `BudgetApi.send` is public for feature screens.
- **Evidence** - 37/37 backend tests on a disposable PostgreSQL 18.4 with none skipped, 4/4 Worker tests, production build and loopback smoke. Migration 0008 was applied twice to a fresh and to a populated database. The nine targeted Flutter tests passed after the `send` change.
- **Not verified** - Vercel queue delivery, its callback authentication and cron, the iPhone Shortcut, Safari, and any hosted deployment. The new Flutter screens have widget tests but no release-browser check.
- **Decision** - D06 is settled: a known fee is included in the recorded expense. Rule amount conditions still compare the principal.
- **Next** - API-04 and UX-02 are active. UX-04 can use the `receipts` detail and review routes.

### Template for the next shared milestone

- **Date, owner, task IDs and source revision**
- **Verified outcome and evidence**
- **New decisions, changed interfaces and affected agents**
- **Outstanding failures, unverified operations and rollback point**
- **Next task and first action**
