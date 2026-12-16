# Cashew Web · Payment automation plan

**Recommended approach** · Keep Flutter Web and Cashew's reports. Put hosted records in Neon PostgreSQL, accessed through a Next.js API on Vercel. Use Cloudflare Workers Static Assets for the web app. The iPhone can submit payments while every browser is closed.

[Assignable tasks and acceptance tests](development-plan.md) · [Resume diary](project-diary.md) · [Deployment and rollback](free-deployment-plan.md)

This is a proposed design for the fork at `9cfbe50c`, database schema 46. It requires no custom iOS build. The existing App Store app would continue using its own storage and would not automatically see this new database. Use the hosted web app on the iPhone to access the same budget as on the PC.

[Repository map](#2-repository-map) · [Architecture](#3-target-architecture) · [SMS parsing](#4-from-an-sms-to-a-saved-transaction) · [Rules and review](#5-categorization-and-review) · [Migration](#6-sync-migration-and-recovery) · [Build order](#7-implementation-order-and-acceptance-tests)

## 1. What a payment should look like

This fictional SMS is a second format to teach the app. Start implementation with the [1,000 RWF reference payment](development-plan.md#reference-case-for-every-team).

> You paid 5,000 RWF to Green Market at 12:35 on 12/12/2026. Fee 50 RWF. Balance 87,450 RWF. Ref TX98241.

| What happens | Expected result |
|---|---|
| iPhone | A Messages automation sends the matching text once to the private HTTPS endpoint. |
| Server | The active payment template finds a successful outgoing payment, merchant Green Market, principal 5,000 RWF, fee 50 RWF and reference TX98241. It excludes the balance. |
| Classification | An exact Green Market rule assigns Groceries. A broader lunch rule also matches but has lower priority. |
| Cashew | An editable **−5,050 RWF** entry (principal plus fee) appears in the MoMo wallet with **Automated · SMS** and the rule that chose Groceries. |
| Correction | Choosing Dining changes this purchase. Choosing **Always use Dining for Green Market** also updates the future rule after confirmation. |
| Retry | Another delivery with the same provider reference returns the existing result. It cannot duplicate the expense or undo the correction. |

The example assumes a separately reported fee. The recorded expense is principal plus fee, here 5,050 RWF, and both parts are kept with the import (D06). Without a stated fee, only the principal is recorded with a warning. Confirm with a real statement that the provider does not already include the fee in the principal.

## 2. Repository map

Links point to the current source. Line numbers refer to this snapshot. The main Flutter application is under `budget/`. I found no application backend or incoming SMS HTTP route in this checkout.

| Area | Existing code | Reuse or change |
|---|---|---|
| Startup | [main.dart](../budget/lib/main.dart#L44) · [databaseGlobal.dart](../budget/lib/struct/databaseGlobal.dart) | Startup initializes Firebase, preferences and one global `FinanceDatabase`. In hosted mode, resolve the signed-in user before opening that user's cache or showing financial screens. |
| Web persistence | [platform/web.dart](../budget/lib/database/platform/web.dart#L9) · [shared.dart](../budget/lib/database/platform/shared.dart) | Drift runs SQLite through sql.js and stores the main database in IndexedDB where supported. Temporary sync databases can be in memory. Retain the local query layer and isolate it by account. |
| Database schema | [tables.dart](../budget/lib/database/tables.dart#L679) · [v46 snapshot](../budget/drift_schemas/drift_schema_v46.json) | Ten registered tables cover wallets, transactions, categories, category limits, associated titles, budgets, settings, scanner templates, deletion logs and objectives. This is the migration inventory. |
| Startup and cleanup | [navigationFramework.dart](../budget/lib/widgets/navigationFramework.dart#L428) · [initializeDefaultDatabase.dart](../budget/lib/database/initializeDefaultDatabase.dart#L9) · [cleanup](../budget/lib/database/tables.dart#L7397) | Default records are created locally. Startup can delete transactions with missing categories. Bootstrap the server account first, apply parents before children and suspend cleanup during partial sync. |
| User preferences | [settings.dart](../budget/lib/struct/settings.dart#L226) · [backupSettings](../budget/lib/struct/settings.dart#L324) | Preferences normally live in SharedPreferences. Only sync an allowlist of account settings. Keep device preferences local and never copy credentials into settings backups. |
| Google features | [accountAndBackup.dart](../budget/lib/widgets/accountAndBackup.dart#L76) · [firebaseAuthGlobal.dart](../budget/lib/struct/firebaseAuthGlobal.dart#L21) · [shareBudget.dart](../budget/lib/struct/shareBudget.dart#L19) | Google sign-in, Drive and Firestore sharing already exist. Their identity and permissions are separate from the proposed login. Keep optional integrations separate from core startup. |
| Existing sync | [syncClient.dart](../budget/lib/struct/syncClient.dart#L201) · [processSyncLogs](../budget/lib/database/tables.dart#L3601) · [cloud orchestration](../budget/lib/widgets/navigationFramework.dart#L305) | Drive sync reads other SQLite files, compares modification dates and applies batches. Reuse its entity coverage and batch approach. Use server revisions for hosted sync. |
| Incoming messages | [autoTransactionsPageEmail.dart](../budget/lib/pages/autoTransactionsPageEmail.dart#L38) · [appLinks.dart](../budget/lib/widgets/util/appLinks.dart#L257) | The notification listener is Android-only. The debug-gated `messageToParse` app link opens a prefilled form or template editor. Gmail scanning is a separate client flow. None processes an HTTP POST while the app is closed. |
| Template editor | [addEmailTemplate.dart](../budget/lib/pages/addEmailTemplate.dart#L156) · [template schema](../budget/lib/database/tables.dart#L489) | The user already selects matching text, amount and title. The UI captures up to eight surrounding characters. Extract a reusable selection widget and add semantic fields, multiple examples and server previews. |
| Parsing | [queueTransactionFromMessage](../budget/lib/pages/autoTransactionsPageEmail.dart#L91) · [field extraction](../budget/lib/pages/autoTransactionsPageEmail.dart#L612) · [template order](../budget/lib/database/tables.dart#L2457) | The oldest matching template wins. Extraction uses literal boundaries, strips all characters except digits and periods from amounts, and changes title case. Preserve these simple patterns as draft imports. Use a single tested parser on the server for SMS. |
| Existing categorization | [AssociatedTitles](../budget/lib/database/tables.dart#L395) · [title search](../budget/lib/database/tables.dart#L2011) · [addAssociatedTitles](../budget/lib/pages/addTransactionPage.dart#L3001) | Text matching can suggest a category. It is too broad for an automatic contact guarantee. Keep explicit automation rules separate from suggestions. |
| Saving and editing | [addTransactionPage.dart](../budget/lib/pages/addTransactionPage.dart#L553) · [createOrUpdateTransaction](../budget/lib/database/tables.dart#L3427) | Keep the editor. A normal `insert: true` discards the supplied primary key. Apply remote rows through a dedicated upsert that preserves IDs and avoids Google side effects. |
| List and filters | [transactionEntries.dart](../budget/lib/widgets/transactionEntries.dart#L179) · [entry tags](../budget/lib/widgets/transactionEntry/transactionEntryTag.dart#L14) · [filters](../budget/lib/pages/transactionFilters.dart#L790) | Lists react to Drift streams. Add a visible source badge and separate review filter. The existing `showMethodAdded` preference defaults to false. |
| Settings and hosting | [settingsPage.dart](../budget/lib/pages/settingsPage.dart#L582) · [firebase.json](../budget/firebase.json) | The notification settings are Android/debug gated. Add a web **Automations** section. Send browser API calls through the Cloudflare Worker before the Flutter fallback to `index.html`. Leave the original Firebase project untouched. |

### Three implementation details worth checking first

1. [Gmail's transaction builder](../budget/lib/pages/autoTransactionsPageEmail.dart#L542) signs the amount according to the category. SMS direction should come from the payment text, so reclassifying an expense cannot change it into income.
2. [The source enum](../budget/lib/database/tables.dart#L122) and [the editor](../budget/lib/pages/addTransactionPage.dart#L674) already track where an entry came from. [The display setting](../budget/lib/struct/defaultPreferences.dart#L198) hides this by default. Expose automation status on the normal transaction row.
3. [The web app link handler](../budget/lib/widgets/util/appLinks.dart#L51) reads the page URL when the app opens. A Shortcut using **Get Contents of URL** needs a server endpoint. Putting a payment SMS in a query string can also leave it in history and logs.

## 3. Target architecture

See the [architecture and contracts](development-plan.md#architecture-and-contracts) for the system diagram.

- Flutter uses relative API paths on the same Cloudflare host. A Worker forwards allowed browser requests to a fixed Next.js origin. The API validates session, origin and ownership. Its Drizzle queries access Neon PostgreSQL.
- The phone sends filtered messages directly to the Vercel intake route. Store the encrypted message and pending job in one database transaction. Publish only the receipt ID to Vercel Queues after commit. A failed publish leaves a durable job that a scheduled check or an authenticated refresh can recover.
- A queue callback claims the receipt and runs the selected template and classification rules. It posts one transaction or flags an unresolved message. The inbox, budget, review state and sync history belong to the same database. Parsing and classification require no external AI service.

**Why record-level writes matter.** A tab opened at 10:00 can still hold yesterday's balance after the phone submits a payment at 10:05. Uploading that tab's whole SQLite file at 10:10 could erase the new payment. Send only the edited records, compare their versions and fetch changes since the last successful sync.

### Proposed code locations

| New location | Responsibility |
|---|---|
| `contracts/` | Shared HTTP schemas, synthetic inputs and expected responses |
| `cloudflare/` | Flutter static files configuration, browser API routing and cache policies |
| `backend/src/app/api/` and `backend/src/auth/` | Next.js Route Handlers, Better Auth sessions, input validation, ownership, throttling and separate device-only intake |
| `backend/src/payments/` | Template matching, money parsing, classification and review. Use the same posting service as manual edits. |
| `backend/src/app/api/queues/process-payment/route.ts` | Authenticate the callback, claim a receipt, post once or request review, and retry transient failures |
| `backend/src/db/`, `backend/drizzle/` and `backend/tests/` | Database constraints, migrations, parser fixtures and integration tests |
| `budget/lib/struct/server/` | Session client, account bootstrap, record mapping and sync coordinator |
| `budget/lib/pages/automations/` | Devices, template editor, rules, simulated imports and review inbox |

### Authentication and device access

- **Browser** · Start with a private account created during setup. Use Better Auth with email and password, throttling, recovery and database-backed sessions. Set the public auth URL to the browser-facing Cloudflare origin and validate allowed origins and CSRF protections for writes. Preserve all Set-Cookie headers through the proxy. Invalidate sessions on logout.
- **Stay signed in** · Offer **Trust this device for 30 days** as a suggested default. Enforce expiry and revocation on the server, including a hard limit if sessions renew. Require fresh authentication to issue a Shortcut credential, change a password or export all data. List sessions with last activity and a revoke action. Use Secure, HttpOnly, SameSite cookies and keep secrets out of local storage.
- **Shortcut** · Create a named device such as “Remy's iPhone” and show its random bearer token once. Store its hash, owner, allowed source, expiry and last-use timestamp. Permit only `sms:submit`. Require a real device token at intake and reject browser-cookie authentication there. Require browser sessions for budget reads and account changes. Revoking the phone must not log the browser out.
- **Data separation** · Resolve the account from authentication on every request. Check ownership of referenced wallets, contacts, rules and categories. Separate each account's local DB, settings and cursor. Close and remove private cached data on logout. Never open the old generic `db` under a different login automatically.

### PostgreSQL records

| Records | Important fields and safeguards |
|---|---|
| Users, sessions, trusted devices and phone credentials | User ID, timezone, expiry, revocation and restricted abilities |
| Wallets, categories, budgets, category limits, objectives and associated titles | Preserve Cashew IDs as text within each account. IDs such as wallet `0` repeat across accounts. Use composite ownership constraints. |
| Transactions | Stable ID, owner, wallet, category, subcategory, signed exact amount, currency, occurrence time, title, note, paid flag, income flag, source, review state and revision. Preserve other Cashew fields, including paired transfers, recurrence and budget links. |
| SMS inbox and import links | Receipt ID, owner, device, sender, receipt time, encrypted body with expiry, keyed fingerprint, provider reference, processing state, parser version, applied rule, transaction ID and error code |
| Pending jobs | Opaque receipt ID, dispatch state, lease expiry, next attempt, retry count and sanitized error. Reconcile unprocessed receipts after a missed publish or callback. |
| Templates and versions | Provider, allowed sender, required and excluded phrases, field definitions, locale, direction, wallet, fallback category, timezone, priority, test examples and active version |
| Contacts, aliases and rules | Stable contact identity, scoped aliases, enabled flag, priority, typed conditions and target category or subcategory |
| Change log and import batches | Account, monotonically ordered revision, entity type, stable key, operation, record version, deletion marker and migration batch ID |

Use PostgreSQL `NUMERIC` and decimal strings at the API boundary. Validate precision by currency. Convert to Cashew's existing real-valued amount only at the Drift boundary. Store payment time in UTC and retain the source timezone and original timestamp for audit.

## 4. From an SMS to a saved transaction

### Connect the iPhone

1. In the proposed **Settings → Automations → Devices** screen, create a token and select the sending service and intended wallet. Show the endpoint, a test action and the time of the last successful submission.
2. In Shortcuts, create a **Message** automation. Restrict it by sender and a payment-specific phrase where possible. Choose automatic execution if available. Test the exact sender on the iPhone, especially for an alphanumeric sender ID. Use a distinct automation for each format if the available filters require it.
3. Pass the incoming message's text to **Get Contents of URL**. Select `POST`, JSON body and the bearer header. Supply the sender from the message if available, otherwise configure the source on the device. Use a fresh UUID for a delivery and reuse it for retries of that delivery. Include an ISO timestamp with an offset. Label the Shortcut run time separately if the true receipt time is unavailable.
4. Test with a fictional payment while the browser is closed. Verify the server receipt, then test with the screen locked and on mobile data. First-run permissions and the installed iOS version can affect unattended execution. Add a manual resend shortcut for missed deliveries. A server cannot recover a message that never reached it.

Proposed request with fictional data

```http
POST /api/v1/sms
Authorization: Bearer <device-token>
Content-Type: application/json

{
  "delivery_id": "874ecf45-eab7-4310-9fc3-4f67b88d720f",
  "sender": "MoMo",
  "received_at": "2026-12-12T12:36:00+02:00",
  "message": "You paid 5,000 RWF to Green Market at 12:35 on 12/12/2026. Fee 50 RWF. Balance 87,450 RWF. Ref TX98241."
}
```

**Receipt contract** · Return `202` and an opaque receipt ID only after the database commits the inbox record and pending job together. Return the same receipt for a delivery retry. Return `409` for a reused delivery ID with a different payload. Return `401` for an invalid credential, `403` for a wrong scope, `422` for malformed input and `429` for throttling. The phone gets no budget or balance data.

**Privacy** · Filter for payment confirmations on the phone. Exclude PINs, OTPs, login alerts and unrelated SMS before sending. Repeat checks at intake before saving. Use HTTPS, a small request limit and rate limits per device. Exclude message bodies, tokens, phone numbers and balances from access logs, analytics, worker payloads and errors. Pass only receipt IDs to jobs. Encrypt retained message text and redact training examples. Suggested defaults are deletion after successful extraction and up to seven days for unresolved messages, with explicit opt-in to retain redacted examples. Keep minimal deduplication and audit metadata.

### Teach the parser by example

The user should be able to configure a new provider without writing a regular expression. Start with deterministic templates. A single server parser should power both preview and live processing.

1. **Paste examples.** Choose provider, sender, wallet, language, timezone and message type. Include multiple successful examples with different merchants and amounts plus a failed payment or balance inquiry as a negative example.
2. **Label fields.** Highlight the amount, currency, merchant or contact, provider reference, payment date/time and optional fee. Mark balance as excluded. Show the inferred stable words around each field. Let the user edit anchors or choose a particular occurrence. Avoid depending on offsets or a fixed eight-character window.
3. **Preview.** Highlight all candidate values in different colors and show the resulting signed transaction, rule match and reasons for rejecting other amounts. A changed example must update the preview without saving any money movement.
4. **Publish.** Run all saved examples, show failures and require confirmation before activating a version. Keep the previous version available. A correction can become another redacted example. Changes apply to new or explicitly retried receipts, leaving approved transactions intact.

| Parsing decision | Proposed behavior |
|---|---|
| Eligibility | Match sender, provider, success phrase, exclusions and direction. Reject failed or pending payments. Route reversals and transfers for separate handling to avoid double counting. Ambiguous template matches go to review. |
| Money candidates | Find numbers beside a configured currency, before or after, allowing optional spaces and case differences. Recognize `5,000 RWF`, `USD 12.50`, `2500Ksh` and `RWF 5 000`. Normalize `KSH` and `KSh` to `KES` internally. Define aliases per provider. |
| Separators | Use the template locale for grouping and decimal separators. Validate the entire number before converting. If `1,250` could mean two different values under the allowed formats, require a more specific template. |
| Multiple amounts | Prefer the labeled principal in its payment context. Exclude fees, balances, tax and limits. Never select the first or largest amount just because it has a currency. A currency match alone is a suggestion until a payment template validates it. |
| Direction and wallet | An outgoing 5,000 RWF payment without a fee maps to `amount = -5000`, `income = false` and `paid = true`. A receipt is positive. Verify the wallet currency and category direction. Never silently convert USD into RWF or infer direction from the chosen category. |
| Event time | Prefer the provider timestamp. Use the configured timezone for a local timestamp. Fall back to actual message receipt time with an explicit flag. If time is unreliable, skip time-dependent rules. |
| Missing information | Unknown category with a sound payment goes into a real, direction-compatible Uncategorized category. Missing wallet, ambiguous amount, uncertain direction or currency mismatch goes to the review inbox without affecting balances. Never use category `0`, which Cashew reserves for balance corrections. |

### Prevent duplicates and preserve corrections

- Enforce uniqueness for `(owner, device, delivery_id)`. Also enforce a unique provider reference scoped to the owner and payment account when the provider supplies a reliable ID. A later automation run may generate a fresh delivery UUID for the same SMS.
- Without a reliable reference, use a keyed fingerprint of normalized provider, message and stable event details to detect possible repeats. If two legitimate identical payments remain possible, flag a possible duplicate for review. Amount and merchant alone are insufficient.
- Claim each inbox row once. In one database transaction, resolve the category, insert the financial record, link the receipt, mark it processed and append the change. Use database constraints as the final check against racing workers. Retry a stalled job from the stored receipt. Record failed attempts without logging the SMS.
- Keep a minimal duplicate marker after a user deletes or rejects an automated entry so replay cannot resurrect it. A manual correction always wins over subsequent reprocessing. A separate **Reprocess** action must preview any proposed changes.

## 5. Categorization and review

Keep extraction and classification separate. One template handles the payment provider. Rules handle what a particular payment means to the user.

**Rule editor** · Provide an enabled switch, name, priority, conditions, target category, optional subcategory, preview and drag-to-reorder. Every populated condition in a rule must match. Support contact or merchant, wallet, provider, direction, currency, absolute amount, weekday and local time. A saved phone contact can be a user-defined alias for an identifier in the SMS. Do not assume access to the iPhone address book.

| Evaluation order | Example | Outcome |
|---|---|---|
| 1. Existing manual choice | You changed this transaction to Dining | Preserve Dining on retry or sync |
| 2. Explicit contact mapping | Exact merchant ID for Green Market or a verified alias | Always Groceries for that contact and direction |
| 3. Ordered conditional rules | Outgoing payment in RWF, 2,000–8,000 inclusive, from 11:30 until 14:00 in Kigali | Dining, unless a higher rule matched |
| 4. Template default | Electricity purchase template | Utilities |
| 5. Fallback | Successful payment with no matching category | Uncategorized and Needs review |

Use the user's timezone, initially `Africa/Kigali`. Compare rule amounts as magnitudes and require matching currency. Time windows include the start and exclude the end. A window from 22:00 to 02:00 spans midnight. Prefer stable contact IDs or phone numbers over display names. Warn about overlapping rules and ambiguous aliases. Store the winning rule ID and version so the editor can explain the decision.

**Review experience**

- **Automated · SMS** is permanent provenance. **Needs review** is a separate status that disappears when resolved. A valid automated payment appears in the ordinary transaction list and budget totals immediately. A message awaiting extraction appears only in the inbox.
- Extend the existing transaction editor with source, matched rule, fee and timestamp details. Add **Save this transaction only**, **Always use this category for this contact** and **Create a rule from this payment**. Preview matches before applying a new rule to history. Never turn a one-off correction into a permanent rule silently.
- Add filters for automated entries and unresolved items. Show a count beside **Automations**. The inbox should support correcting fields, creating a template, retrying, marking a duplicate and dismissing a non-payment.
- Cashew stores `MethodAdded` as an integer enum. Preserve existing values. Keep SMS provenance in a linked metadata table in the hosted cache and join it into the list query. If later adding `MethodAdded.sms`, append it and test older backup readers before exporting that value. The badge must remain visible regardless of the debug display preference.

## 6. Sync, migration and recovery

**First release** · Require a connection for edits. Keep Drift only as an account-scoped read cache. Acknowledge a save as complete only after PostgreSQL commits. There is no local/offline application mode and no offline conflict engine. Leave pre-existing legacy browser storage untouched until an explicit migration or deletion action is designed.

| Operation | Proposed API and behavior |
|---|---|
| Session | Better Auth under `/api/auth/*` for sign-in and sign-out. `GET /api/v1/me` restores the current identity before loading its cache. |
| First load | `GET /api/v1/bootstrap` returns account records and a consistent revision cursor. Hydrate wallets and categories before dependent transactions. Create defaults once on the server. |
| Changes | `GET /api/v1/changes?after=…` returns ordered upserts and deletions. Pull after launch, resume, save and manual refresh. Avoid constant polling on the free plan. Apply each page and its cursor atomically in Drift. Re-bootstrap if the cursor has expired. |
| Edits | `POST /api/v1/transactions` and `PATCH` or `DELETE /api/v1/transactions/{id}`. Use a client operation ID for retries and the expected row version for edits. A conflict should show both versions and preserve the user's draft. |
| Configuration | Session-only APIs for devices, templates, template previews, contact mappings, rules, rule simulations and inbox review. An example preview never writes to the ledger. |
| SMS | `POST /api/v1/sms` is the only device-token endpoint. Accept messages even if no browser session exists. |

**Avoid two writers.** Put hosted write operations behind a repository or service interface. Inventory all direct Drift mutations, including batch edits, imports, recurring transactions, transfers, automatic cleanup and default initialization. Move scheduled mutations to the server or make them idempotent there. Apply remote records without echoing them as new edits. Disable Drive's automatic two-way sync and legacy app-link writes in hosted mode. Keep explicit file exports. Do not enable hosted editing on screens whose writes still go only to Drift.

**Migration checklist**

1. Export an untouched SQLite backup from the original browser. If multiple devices use Drive, reconcile them before choosing one migration source. Use the old app's restore flow to open a Drive backup if needed.
2. In a signed-in migration wizard, read a copy locally, validate its schema version and show counts. Preserve IDs within each user, dates, signs, paired transfers, wallet currencies, budgets, category limits, objectives, recurrence, links and deletion state. Bring old scanner templates across as disabled drafts. Review attachment links separately.
3. Stage account-owned records under a migration batch. Validate references and compare counts and balances **per wallet and currency**, including paid versus upcoming items. Show any differences before switching modes. Make a repeated import of the same batch harmless.
4. Commit the batch, hydrate a fresh account cache and verify on another browser with no existing site data. Never clear the original database during migration. During rollback, freeze hosted writes and reconcile any payments submitted after cutover before switching back.
5. Back up PostgreSQL separately from the running server. Use encrypted backups, a retention policy, restore drills and monitoring for failed jobs, missed deliveries and an increasing review backlog. A persistent volume alone cannot recover an accidental deletion.

## 7. Implementation order and acceptance tests

Use the [task register](development-plan.md#task-register) to select work. Integration tests cover manual persistence (QA-02), one automated payment (QA-03), templates and rules (QA-04), migration (QA-05) and the real iPhone (QA-06). For the additional Green Market example above, test 1,999, 2,000, 8,000 and 8,001 RWF at 11:29, 11:30, 13:59 and 14:00. Test the time rule both with and without the matching contact.

**Build finding.** With the installed Flutter 3.41.7 SDK, the starting web build failed in older versions of `carousel_slider`, `device_preview`, `flutter_sticky_header` and `home_widget`, including a transitive layout dependency. A temporary compatibility test compiled with versions 5.1.2, 1.3.1, 0.8.0 and 0.10.0 respectively, retaining `intl` 0.20.2. Treat these as candidates for a dedicated build-fix change. Runtime and native compatibility still need testing. The planning change leaves the existing dependency files as found.

**Deployment shape.** Use a disposable local PostgreSQL database, then a separate staging project with HTTPS for the iPhone. The [deployment guide](free-deployment-plan.md) covers the Cloudflare, Vercel and Neon configuration, quota checks, recovery and rollback.

**First milestone to implement** · A signed-in web user creates one RWF wallet and expense. A fresh browser retrieves both. A test Shortcut then submits a payment with the browser closed and the user can correct its category after reopening. Expand the rule editor once this path is reliable.

## References

- Apple Shortcuts guides to [message conditions](https://support.apple.com/en-jo/guide/shortcuts/apdd711f9dff/ios), [running automations](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios) and [HTTP requests with JSON](https://support.apple.com/en-lamr/guide/shortcuts/apd58d46713f/ios)
- [Next.js Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers), [Better Auth sessions](https://www.better-auth.com/docs/concepts/session-management) and [Vercel Queues](https://vercel.com/docs/queues)
- OWASP [session management guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- PostgreSQL guides to [exact numeric types](https://www.postgresql.org/docs/current/datatype-numeric.html) and [unique constraints](https://www.postgresql.org/docs/current/ddl-constraints.html)
- Cashew's [Drift migration instructions](../README.md#migrate-database). Update `tables.dart`, bump the schema when needed, generate the new snapshot and migration steps, and test upgrading a copy of schema 46. Avoid editing generated Dart files by hand.
