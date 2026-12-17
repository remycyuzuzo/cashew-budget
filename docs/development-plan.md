# Cashew Web development plan

**Goal** · On an iPhone, a payment message creates one editable, correctly signed expense in the same budget that opens on Windows. This must work with the browser closed. A user can teach new message formats, automate categories, reverse mistakes and recover from failures.

**Start with one vertical slice.** Log in, create a wallet, save a manual expense and read it in a clean browser. Then deliver one synthetic SMS to the same wallet. Complete the visual template builder, advanced rules and the full migration after both paths are proven. The first slice uses test data. Real money records remain in the original app until reconciliation passes.

[Resume diary](project-diary.md) · [Repository map and product behavior](web-automation-plan.md) · [Deployment and rollback](free-deployment-plan.md) · [Task handoffs](#task-handoffs)

## Assign work

Run `node scripts/progress.mjs` from the repository root. This reports delivery work only. Each task has a stable ID, a responsible role, a list of prerequisites, a bounded output and an observable completion check. The tables below define the work. Per-task checkpoints record current status. A missing checkpoint means unstarted unless the tree shows unrecorded work.

| Initial assignment | Owner | Start here | Expected handoff |
|---|---|---|---|
| SPEC-01 | Integration lead | Read the SMS example and Drift fields | Wire formats shared by Flutter, TypeScript and tests |
| WEB-01 | Flutter engineer | Reproduce the current web build on an isolated dependency copy | Build log, dependency delta and smoke test |
| API-01 | Backend engineer | Create the isolated Next.js project | Runnable API, test commands and lockfile |
| QA-01 | Test engineer | Map the existing mutations, cleanup and backup flows | Regression matrix and independent synthetic cases |

These four can start together in separate sessions. With one agent, take them in the listed order. Review interrupted tasks before opening new ones. Assignments describe roles that one agent can combine.

### Batching work when credits are limited

| Available agents | First assignments | Next handoff |
|---|---|---|
| One | Finish SPEC-01 first, then WEB-01, API-01 and QA-01 | Take one ready task at a time. Favor the manual expense path through QA-02. |
| Two | One handles SPEC-01 then API-01. The other handles WEB-01 then QA-01. | Pair DB-01 with SYNC-01, then schedule authentication and proxy work. |
| Four | Assign the four independent rows above | Once all four pass, DB-01, SYNC-01, SMS-01 and OPS-01 can run in parallel. |

After that, use the live tracker for handoffs. A phase groups related tasks. The Needs column controls when work can begin across phases. Spend any remaining session on a small test or handoff if a new task would spread the work too thin.

### Ownership and integration

| Role | Primary write scope | Coordination rule |
|---|---|---|
| Lead | `contracts/`, shared decisions, integration notes | Own API revisions. Version incompatible changes and list affected IDs. |
| Flutter | `budget/lib/main.dart`, navigation, settings, session and transaction UI, Flutter dependencies | Own Flutter wiring, including registering new pages. The application is hosted-only; Drift is an account-scoped read cache, not an offline mode. |
| Sync | `budget/lib/database/`, `budget/lib/struct/server/` and local migration adapters | Own Drift migrations and regenerated files. Coordinate the interface to the app shell with Flutter. |
| Backend | `backend/package*.json`, common runtime, ledger, sync and migration APIs | Serialize dependency and lockfile updates here. Expose service functions for automation. |
| Data | `backend/src/db/`, `backend/drizzle/` and schema tests | Sole migration writer, including auth and SMS tables. Coordinate foreign keys and generated schema with Auth. |
| Auth | `backend/src/auth/`, auth handlers, sessions and device credentials | Coordinate Better Auth schema with Data and origin settings with Ops. |
| Payments | `backend/src/payments/`, SMS, template, rules and review routes | Keep parser and classifier pure. Use Backend's ledger writer and Data's migrations. |
| UX | `budget/lib/pages/automations/` and matching widget tests | Build against fixtures, hand screen entry points to Flutter. |
| Ops | `cloudflare/`, `backend/vercel.json`, CI, deployment docs | Own hosting config. Isolate queue callback paths and environment variables. |
| QA | `qa/`, integration fixtures, acceptance reports | Verify observable outcomes independently. Send defects to the owner for correction. |

Task-specific scope below refines the table. Owners also write tests beside their own modules. Use separate branches or worktrees if available. A shared checkout is workable if paths and generated files do not overlap. A single integrator reconciles package installs, shared entry points and schema generation. A prerequisite counts as delivered when the consuming checkout has the change and can reproduce its checks. Do not publish, create paid resources or run a live migration as part of local planning or a local test.

## Architecture and contracts

```mermaid
flowchart TD
  App["Flutter Web on Cloudflare"] -->|Same origin| Proxy["Worker for browser API"]
  Proxy --> API["Next.js on Vercel"]
  Phone["iPhone Shortcut"] -->|Device token| SMS["Next.js SMS endpoint"]
  API -->|Session and edits| DB[("Neon PostgreSQL")]
  SMS -->|Commit receipt and pending job| DB
  SMS -->|Receipt ID| Queue["Vercel Queues"]
  Queue --> Job["Parse and classify"]
  Job -->|Atomic result| DB
  DB -->|Changes through API| Cache["Per-user Drift cache"]
  Cache --> App
```

The browser proxy holds no PostgreSQL credentials. Next.js Route Handlers own the API. Drizzle migrations define the database. Better Auth handles browser login. A separate token can submit receipts only. Use a committed inbox plus a pending-job row so an interrupted publish or queue outage cannot lose an accepted message. See [decision log](project-diary.md#decision-log).

### Reference case for every team

Use the following **synthetic** message. The format mirrors the provided payment example while replacing identifiers and names. Keep actual messages out of the repository.

```text
TxId:TEST00001*S*Your payment of 1,000 RWF to Sample Shop 1234567 was completed at 2026-12-10 17:19:31. Balance: 6,327 RWF. Fee 0 RWF.*EN#
```

| Field | Expected behavior |
|---|---|
| Match | Sender or device source matches the configured provider. The payment template recognizes “Your payment of” and “was completed at”. Other formats use other templates. |
| Principal | First currency amount anchored immediately after “Your payment of”. Expense amount on the API is the string `"-1000"`, currency `RWF`, paid true and income false. |
| Title | Trim the text between “ to ” and “ was completed at ”. Preserve `Sample Shop 1234567` unless a template explicitly extracts a separate contact ID. |
| Fee and balance | Match the amount after “Fee”. Expect `"0"`. The literal phrase “Your payment of Fee” is absent. A missing fee is null. Ignore 6,327 RWF in all posting and classification decisions. |
| Time | Parse the payment time in Africa/Kigali. Expect `2026-12-10T15:19:31Z`. The receipt time may be later. |
| Category | Without rules, post once to a real expense Uncategorized category with Needs review. A verified contact rule outranks a time-and-amount rule. Manual changes survive future deliveries. |
| Replay | Same delivery ID and same body return the original receipt. A new delivery ID carrying the same reliable provider reference still yields one expense. A changed payload on the same delivery ID is a conflict. |

## Task register

**How to read the tables** · Dependencies are task IDs. A dash means independent. Finish one acceptance check at a time. Subdivide a long row into named steps inside its checkpoint. Do not mark a task done because files exist. Keep the five-column table format and stable IDs so the tracker can read this section. Run `node scripts/progress.mjs` and `node --test scripts/progress.test.mjs` after editing task structure.

### A. Establish a reproducible baseline

| ID | Owner | Needs | Deliverable | Completion check |
|---|---|---|---|---|
| SPEC-01 | Lead | - | Write `contracts/openapi.yaml` and synthetic JSON examples for login/session, money, IDs, versions, receipts, sync and common errors. Define private ownership and server authority. | Examples validate against the schemas. Include negatives for amount precision, replay mismatch, wrong account and unknown currency. |
| WEB-01 | Flutter | - | Reproduce the failing web build before upgrading the four packages in the build findings. Preserve the local intl edit. Replace the obsolete counter smoke test with a real app-shell fixture. | Record SDK, dependency diff, release build, largest asset and passing widget test. Smoke-test the local budget through reload. |
| API-01 | Backend | - | Scaffold `backend/` with Next.js App Router, TypeScript strict mode, Node runtime, pinned dependencies, lint, tests, type check, build and safe example environment. Include Drizzle, Better Auth and Vercel Queues dependencies. | A fresh install builds, tests pass and a minimal liveness route works with no DB query. Missing production secrets fail clearly on protected routes. |
| QA-01 | QA | - | Inventory the schema-46 tables, side effects and direct write sites. Cover startup cleanup, Google paths, scheduled writes, bulk edits, imports, transfers and recurring entries. Create redacted expected outcomes in `qa/`. | Every table and mutation family has a test ID and named owner. Include a baseline local-mode regression checklist and sample wallet totals. |

### B. Identity and persistent manual transactions

| ID | Owner | Needs | Deliverable | Completion check |
|---|---|---|---|---|
| DB-01 | Data | SPEC-01, API-01 | Design Better Auth tables, users, wallets, categories, signed NUMERIC transactions, record versions, deletion markers and per-account change cursor. Add disposable Postgres setup, Drizzle migrations and two private seed accounts. | Empty DB migrates twice safely. Wallet ID 0 can occur in both accounts. Cross-owner category and wallet references fail. Exact amounts round-trip. |
| AUTH-01 | Auth | DB-01 | Mount Better Auth under `/api/auth/*`. Add private account provisioning, email/password login, sign-out, reset or private recovery, revocation, rate limits and CSRF/origin checks. Define a 30-day trusted-device option and require fresh login for sensitive actions. | Test invalid credentials, wrong origin, expiry, password reset, revocation and logout with a test clock. Session cookies are Secure and HttpOnly in hosting. No public signup. |
| OPS-01 | Ops | SPEC-01, API-01 | Create `cloudflare/` asset routing and same-origin proxy. Pin the upstream HTTPS host, preserve cookies and CSRF headers, disable API caching and keep the phone-only intake and internal callbacks out of browser routing. | Proxy tests cover deep links, 401 JSON, multiple Set-Cookie headers, origin restrictions and rejected arbitrary upstreams. No Worker DB secret. |
| SYNC-01 | Sync | SPEC-01, QA-01, WEB-01 | Specify the hosted repository boundary. Implement typed Dart DTOs, decimal/date conversion, API error mapping, account-scoped storage and a fake transport. Preserve generic local DB and temporary Drive DB behavior. | Round-trip fixtures in Dart. Switch between two accounts without leaking rows, settings or cursors. A network error cannot initialize an empty replacement ledger. |
| API-02 | Backend | AUTH-01 | Implement account-owned wallet, category and transaction list/create/update/delete APIs with a shared posting service. Enforce decimal scale, direction, valid relationships, operation IDs and expected version on edits. | Exercise authenticated CRUD, duplicate creates, two stale edits, invalid IDs and another user's IDs against Postgres. Mutations and ordered change records commit together. |
| API-03 | Backend | API-02 | Implement consistent bootstrap and paginated changes with stable account-scoped cursors, tombstones, invalid-cursor recovery and defaults created once. | Insert during pagination and commit changes in competing transactions. Repeated pulls converge without missing, leaking or reviving deleted rows. |
| WEB-02 | Flutter | WEB-01, AUTH-01, SYNC-01 | Make the hosted sign-in shell the only application entry point. Resolve identity before budget rendering and remove the legacy local startup, mode selectors, cloud hooks, cleanup, Google login and legacy write links from the reachable app. | Test cold login, refresh, server unavailability, expiry, account switch and sign-out. Query parameters and build flags cannot open the legacy UI, while existing legacy browser data is not erased. |
| SYNC-02 | Sync | SYNC-01, API-03 | Hydrate Drift from the API, apply parents first and deletions safely. Preserve server IDs on upsert. Commit cursor and rows atomically. Pull on open, resume, manual refresh and save. | Kill a pull mid-page, restart and replay. Keys and balances remain stable. No write-back loop, duplicate defaults or lost transactions from orphan cleanup. |
| WEB-03 | Flutter | WEB-02, SYNC-02 | Route manual wallet, category and transaction forms through the hosted API. Await commit, update Drift and expose retry or stale-version resolution. Keep legacy mutation paths unreachable from the hosted-only shell. | Add an RWF expense, edit it and delete it. A clean browser sees each change. A failed save preserves the draft and an older tab cannot overwrite a newer change. |
| QA-02 | QA | WEB-03, OPS-01 | Exercise the complete manual path using two browser profiles and separate test accounts. Document Windows browser tests and any Safari gaps. | Compare per-wallet totals after clearing only the disposable test profile, after server restart and after a concurrent edit. Verify account isolation and that no URL or build flag opens a local mode. |

**Milestone 1** · A fresh profile can recover a manual budget with no Drive connection. This is the first useful delivery and the prerequisite for a real-data rollout.

### C. One SMS from phone to ledger

Payment logic and synthetic tests can start while the manual budgeting screens are being built.

| ID | Owner | Needs | Deliverable | Completion check |
|---|---|---|---|---|
| SMS-01 | Payments | SPEC-01, API-01, QA-01 | Build a pure TypeScript parser over a declarative template. Start with the reference case. Return typed candidates, source spans, currency, direction, event time, fee, reference, warnings and a review reason. | Test the reference row exactly, repeated amounts, no fee, unknown currency, malformed date, pending, failed, reversed and ambiguous messages. Never post a balance. |
| DB-02 | Data | DB-01 | Add device hashes, template versions, rules, contacts, encrypted inbox, pending jobs, import links and minimal deduplication markers. Define receipt states and allowed transitions. | Race two identical inserts. Enforce owner/device/delivery and scoped reliable provider-reference uniqueness. Keep a duplicate marker across transaction deletion and body purge. |
| AUTH-02 | Auth | AUTH-01, DB-02 | Add session-only device issuance, list, expiry and revoke. Display a random submit-only token once and store its hash. Bind source and wallet to the authenticated owner. | Reject revoked, expired or wrong-scope tokens, cookie-only intake and bearer reads of budget data. Check immediate revocation and redacted logs. |
| SMS-02 | Payments | SMS-01, AUTH-02 | Implement `POST /api/v1/sms` with size, source, credential and rate checks. Store the encrypted receipt and pending job together. Return 202 after commit, stable replay identity and 409 for reused IDs with changed content. | Simulate a DB rollback and loss of the HTTP response. Retry returns one receipt. Secrets, OTPs and unrelated messages never enter logs or the ledger. |
| SMS-03 | Payments | SMS-02, API-02 | Claim a receipt, run the initial payment template, resolve fallback category and write through the common posting service. Persist source, fee, parsed time, template version and review reason. | Concurrent processors create one expense. Receipt, transaction, import link and sync change commit atomically. Invalid messages affect no totals. Repeat after a manual correction and deletion. |
| OPS-02 | Ops | SMS-03 | Wire Vercel Queues publishing and the authenticated callback. Send only a receipt ID. Implement bounded retries, lease expiry, failed-job inspection, pending-job reconciliation on authenticated refresh and daily scheduled recovery. | Inject failures before publish, after claim and after commit. Replay jobs out of order, recover a missed publish and prove a poisoned job is visible for review. |
| UX-01 | UX | AUTH-02, SYNC-01, WEB-01 | Build the devices page with named wallet binding, one-time token display, last receipt status and revoke. Write Shortcut steps with test and resend paths, no real secrets. | Create and revoke using a fake account. Verify the UI cannot redisplay a saved token. A failed delivery can be retried with its original UUID. |
| SMS-07 | Payments | SMS-02, UX-01 | Hold payments on the iPhone until they are sent, without an app. The Shortcut saves each message with its delivery ID, sends what is waiting on every payment, Wi-Fi join and set time, and sets aside messages the server refuses. The phone reports how many are waiting, and the devices page shows that with the last contact. | A retry with the same UUID returns the same receipt. Reject a negative or fractional count, accept requests without one and keep the last report. Show the count and warn when a device is silent for 24 hours. Real-phone checks belong to QA-06. |
| SYNC-03 | Sync | SYNC-02, SMS-03 | Include provenance and review state in transaction changes. Cache linked metadata separately so existing integer enums stay stable. If Drift changes, generate schema and upgrade tests from 46. | Upgrade a disposable version-46 copy. Replayed changes preserve links, user categories and non-SMS records. Check old export compatibility. |
| WEB-04 | Flutter | WEB-03, SYNC-03, UX-01 | Register devices in web settings. Add Automated · SMS and Needs review labels, filters, fee and source details. Keep saved edits attached to the same transaction. | Test the labels with showMethodAdded disabled. An uncategorized payment counts once and resolving it removes only the review flag. |
| QA-03 | QA | QA-02, OPS-02, WEB-04 | Run a simulated Shortcut POST with all Flutter windows closed. Reopen and correct the category. Replay the same request and another delivery with the same provider reference. | Show one −1,000 RWF expense, fee zero, correct UTC time and one preserved correction. Verify recovery after a simulated queue outage and no second debit. |

**Milestone 2** · A server-accepted SMS becomes one editable expense. This is a synthetic integration test. Real-device verification has its own ticket.

### D. Teach formats and automate classification

| ID | Owner | Needs | Deliverable | Completion check |
|---|---|---|---|---|
| SPEC-02 | Lead | SPEC-01, SMS-01 | Extend contracts for immutable template versions, span offsets, rule conditions, matched reasons, simulation results and review actions. Define how to handle ties and missing fields. | Validate two dissimilar expense formats and one income example. Include KSh to KES, USD decimals, multi-byte text and a missing fee. |
| SMS-04 | Payments | SPEC-02, SMS-03 | Generalize parsing for multiple templates, exclusions, localized decimal/grouping, currency aliases, required fields and explicit priorities. Add versioned create, preview, publish and rollback APIs. | Preview and live results match for the same version. Preview never writes money. A tie, incomplete extraction or wallet mismatch enters review. New versions leave old approvals intact. |
| SMS-05 | Payments | SMS-04 | Define contacts, verified aliases and ordered AND conditions. Add rule CRUD, ordering and simulation. Resolve manual decisions, then explicit contact, ordered rule, template fallback and finally Uncategorized. | Test overlapping criteria, absolute ranges, directions, currency, weekdays, day boundaries, midnight windows, and delayed deliveries. Save decision reason and rule version. |
| SMS-06 | Payments | SMS-05 | Add review listing and correction, reject, mark duplicate, preview retry and approve endpoints. Distinguish an unposted receipt from a posted entry needing categorization. | Repeated approval is idempotent. Recategorization never inserts a second row or changes amount/sign. Reject and delete cannot be undone by replay. |
| UX-02 | UX | SPEC-02, UX-01 | Adapt the existing text-selection workflow into an SMS template editor. Highlight principal, title, fee, timestamp and reference. Show money candidates and excluded balance, validation and negative examples. | In a small viewport, create two draft formats without regex, change a boundary and compare previews. A failed case remains visible before publishing. |
| UX-03 | UX | UX-02, SMS-05 | Implement rule editor, verified contact mapping, ordering, explanations, overlap warnings and preview against sample inputs. Wire live preview and publish to the server. | A user can configure a contact rule and a competing time/amount rule. Show the winner and the reason. A disabled rule never wins. |
| UX-04 | UX | UX-03, SMS-06 | Build the review inbox and editor actions for a single correction, a future contact mapping or a new conditional rule. Include retry, dismiss and duplicate handling. | One-off corrections do not train rules. Future mapping applies only after confirmation. Resolve both unmatched messages and unclassified transactions. |
| WEB-05 | Flutter | UX-04, WEB-04 | Wire the web automation routes, review count and transaction edit actions into existing navigation. Add localized labels and accessibility descriptions. | Reach each workflow on mobile and desktop, including keyboard use. New rules affect future messages. Existing native and local screens still open. |
| QA-04 | QA | WEB-05, QA-03 | Run the complete rules and template acceptance suite through the API and app. Include a second account and identical names with different contact identifiers. | Verify 499, 500, 1,500 and 1,501 RWF at 16:59, 17:00, 17:59 and 18:00. Check a 22:00–02:00 window, zero vs missing fee and category history after replay. |

**Milestone 3** · A user can teach a new payment format, correct an auto-posted expense and predict exactly which rule will apply next time.

### E. Cover the remaining Cashew data and migrate safely

| ID | Owner | Needs | Deliverable | Completion check |
|---|---|---|---|---|
| DB-03 | Data | DB-02, QA-01 | Extend mappings to category limits, budgets, associated titles, settings allowlist, scanner drafts, objectives, linked transfers, recurrence, attachments metadata, deletion history and import batches. | Reconcile all ten source tables with a target or documented exclusion. Migrate fresh and populated databases without breaking SMS links. |
| API-04 | Backend | DB-03, API-03 | Implement remaining entity writes, batch operations, paired transfers, balance corrections, recurring entries and change records. Assign one server owner for scheduled work with a unique occurrence key. | Retries and two browser opens generate one scheduled occurrence. Paired transfers net correctly. Invalid batch rolls back and all valid changes sync. |
| SYNC-04 | Sync | SYNC-03, API-04 | Extend sync DTOs, local upserts and deletion ordering to every hosted entity. Reconcile decimal precision, budgets, objectives and paid/upcoming transactions. | Compare a clean bootstrap with incremental sync against the same seed. Parent references, original IDs, totals and deletion state agree. |
| API-05 | Backend | API-04 | Implement a staged, owner-scoped import with validation, dry-run report, resumable chunks, batch identifier and atomic activation. Keep old scanner templates as disabled drafts. | Reject a bad reference before activation. Stop halfway, resume, then replay the same batch. No duplicate rows or partial active account. |
| UX-05 | UX | API-05, SYNC-04, UX-04 | Build the backup-copy import wizard, per-wallet reconciliation and explicit activation. Separate attachment exceptions, settings exclusions and currencies. | Preview differences, cancel safely, resume a partial import and verify the original SQLite export remains untouched. |
| WEB-06 | Flutter | WEB-05, SYNC-04, UX-05 | Connect the import wizard in settings. Migrate the remaining writable screens and bulk/import paths inventoried in QA-01. Remove legacy scheduling, silent Google uploads and unsafe cleanup from hosted operation. | Every hosted mutation has a server write or an explicitly explained disabled control. Test the original Google/local flows separately. |
| WEB-07 | Flutter | WEB-06, SYNC-04 | Add hosted forms to create and edit budgets, goals and loans, category limits, saved titles and recurring schedules through the API-04 endpoints. | New records and edits are accepted by the server. Edits send only what changed. Percentage limits stay percentages. Schedule timing stays fixed once saved. |
| QA-05 | QA | WEB-06, WEB-07, UX-05, QA-04 | Test migration with a schema-46 synthetic budget, replay/delete history, mixed currencies, budgets, loans, paired entries and identity switches. | Match record counts and balances by currency, wallet and paid status. Document supported exclusions. Verify rollback plus reconciliation of later receipts. |

### F. Hosting and release

| ID | Owner | Needs | Deliverable | Completion check |
|---|---|---|---|---|
| OPS-03 | Ops | OPS-02, WEB-01 | Add reproducible checks for Flutter release, Node build, tests, Drizzle migrations, Worker routing and asset sizes. Isolate preview settings and avoid inherited Firebase deploy targets. | Fresh local CI run uses a disposable database. Preview cannot read production secrets or deploy to the original Firebase project. |
| OPS-04 | Ops | OPS-03, QA-03 | Prepare a separate private staging environment using the deployment plan, including secrets, HTTPS, queue consumer and usage limits. Record external actions separately from code. | With staging access, verify cold starts, cookies, queue delivery, pending recovery and free-tier usage. If access is absent, record exactly which checks remain. |
| QA-06 | QA | OPS-04, QA-04 | Test on the actual iPhone with Safari and Home Screen launch. Use a test sender, airplane mode recovery, locked screen, no open app and mobile data. Check private log and cookie behavior. | Record device and iOS version, permissions, received fields, repeat delivery, correction, session persistence and revoked token. Identify what was simulated. |
| OPS-05 | Ops | OPS-04, DB-03 | Document and rehearse encrypted logical backups, key recovery, retention, quota monitoring, stalled-job alerts, version rollback and disabling intake. | Restore into a disposable database. Reconcile counts, balances and pending jobs. Prove secrets, SMS and tokens are absent from logs, queue payloads, client assets and reports. |
| REL-01 | Lead | QA-05, QA-06, OPS-05 | Assemble the release report, open risks, signed-off data mapping, rollback plan, quota evidence and selected migration source. | Each required check has evidence and an owner. List unresolved issues explicitly. A prepared report alone authorizes no production change. |
| REL-02 | Lead | REL-01 | At authorized cutover, export a verified source copy, pause conflicting writers, activate the reconciled batch, verify hosted edits and enable the payment Shortcut last. | Verify a fresh login and a test payment exactly once. Confirm independent recovery and original backup. Record final revision, counts, observed issues and rollback window. |

**Release boundary** · Staging can proceed before all migration work is finished. Production depends on both feature verification and migration rehearsal. If the iPhone or hosting credentials are unavailable, complete the local work and label the external test pending. A simulated result never counts as a device pass.

## Task handoffs

Use Node 22 or later, with no package install for this helper. Run these commands from the repository root. The task ID, agent label, paths and test output below illustrate the workflow. Run the write commands only when actually beginning or updating a task.

```powershell
node scripts/progress.mjs
node scripts/progress.mjs show SPEC-01
node scripts/progress.mjs start SPEC-01 agent-contracts
node scripts/progress.mjs log SPEC-01 active "Drafted receipt body" "contracts/openapi.yaml" "Not run" "Add the replay-conflict example"
node scripts/progress.mjs log SPEC-01 paused "Added error examples" "contracts/openapi.yaml" "Schema validation failing on amount" "Fix amount type and rerun validation"
```

- **start** creates the first handoff or records a new owner when resuming. Inspect the current owner before taking over. Only one writer updates a given checkpoint file. The script reads dependencies in this checkout and reports active owners. It is not a cross-machine lock.
- **log** takes ID, state, work completed or attempted, paths, evidence and next action in that order. Use `active`, `paused`, `blocked`, `review` or `done`. A review entry should name the consumer and how to test. A done entry should record the acceptance evidence, remaining limits and the next dependency it unlocks. Record failed and skipped tests honestly.
- **show** prints the assignment, prerequisites and task history. A task with no entry is ready when all its predecessors are done. An active task after an interruption is a recovery candidate, never proof of completion. A partially written checkpoint should be repaired from the working tree and its preceding complete entry.
- **Coordination** · Before starting a parallel batch, assign one owner per lane and share the same baseline. Bring task files and work back together. Review changes in dependency order. If a previously completed prerequisite is reopened, explicitly log affected tasks as paused or in review until their tests pass again. If a shared contract changes, add a dated decision to the diary and rerun impacted checks. When merging worktrees, include new source files and their checkpoint files together.
- **Credit protection** · Record small checkpoints while working, including after a failing test. Before expensive work, write the exact command and the expected result. Keep build logs local and summarize them without sensitive values. When little credit remains, finish the checkpoint before beginning another edit. Use a stable commit ID when available, otherwise label the changes uncommitted.

### Copyable assignment

> Take task **[ID]** as **[owner]** in this checkout. Read AGENTS.md, the diary, and the row printed by `node scripts/progress.mjs show [ID]`. Check existing edits and dependencies. Record your start before editing. Work inside the assigned scope and coordinate shared files with their owner. Implement and test the acceptance check using synthetic data. Record progress while working, including paths, commands, failures, remaining risks and the next exact action. Return the evidence and task state. Do not claim live or device verification without observing it.

### Done means

1. The deliverable is present, matches the agreed contract and can be found by the next agent.
2. The row's check and relevant regression tests have been run. Record evidence and any remaining limitations. A partial pass stays active, paused, blocked or in review.
3. A consuming agent can reproduce the result. Record the handoff and any interface or schema changes. For changes to money, identity, data deletion or migrations, include a negative case and a recovery check.
4. External effects are distinguished from plans. Keep deployment IDs, receipts from synthetic tests and rollback references when applicable. Never store credentials or customer data in a handoff.
