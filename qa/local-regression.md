# Cashew hosted regression matrix

Use a disposable profile and synthetic data. Start from schema 46. Run `node --test qa/inventory.test.mjs` to check the source mapping and fixture calculations. Run `node qa/writes.mjs` to list candidate write calls by path and line. The scanner is a review aid. Confirm changes to aliases, raw queries, exported files, indirect callbacks and remote side effects manually.

## Table coverage

All paths are relative to `budget/lib/`. Drift write implementations are in `database/tables.dart`. QA owns the cross-browser check in each row. The named owner implements and verifies the underlying behavior. Each scenario is a required future regression check. The existence of this matrix does not establish a passing application test.

| Test | Drift table | Owner | Entry points and mutations | Expected result in hosted mode |
|---|---|---|---|---|
| L01 | wallets | Flutter | addWalletPage, editWalletsPage, onBoardingPage, initializeDefaultDatabase, homePageWalletSwitcher. Create, archive via UI when supported, move, reorder, currency, delete and move dependents. | Create defaults once per owner. Wallet 0 in another account is unrelated. Reassign or reject dependencies atomically. |
| L02 | categories | Backend | addCategoryPage, editCategoriesPage, selectCategory, initializeDefaultDatabase. Parent, child, income direction, merge, reorder, delete. | Preserve subcategory and income constraints. Keep balance correction ID 0 reserved. Relink titles and transactions once. |
| L03 | objectives | Backend | addObjectivePage, editObjectivesPage, objectivePage, homePageObjectives, upcomingTransactionsFunctions. Loan or goal, archive, link, delete, batch and reorder. | Goal totals reconcile. Paid and outstanding loan entries keep links. |
| L04 | transactions | Flutter | addTransactionPage, transactionEntryTypeButton, activityPage, billSplitter, selectedTransactionsAppBar. Single, paired, split, duplicate, date shift, batch move and delete. | Save with operation ID and expected version. Test stale tab, retry, paid status, signs and deletion. Deleting an automated row cannot trigger re-import. |
| L05 | budgets | Backend | addBudgetPage, editBudgetPage, homePageBudgets, onBoardingPage, sharedBudgetSettings. Reorder, limits, filters, excluded transactions and deletion. | Totals respect filters. No orphan category limits. Shared features are disabled until mapped. |
| L06 | category_budget_limits | Backend | categoryLimits, editBudgetPage, editBudgetLimitsPage. Set, delete, fix wandering limits and cascade. | Limit belongs to a valid budget, wallet and category. Reject a cross-account link. |
| L07 | associated_titles | Sync | editAssociatedTitlesPage, addAssociatedTitlePage, addTransactionPage, navigationFramework. Match, rename, reorder, bulk import and deduplicate. | Distinct matches and exact-match flags survive sync. Never silently create an SMS contact rule. |
| L08 | app_settings | Sync | struct/settings.dart, defaultPreferences and database initialization. Preferences, current wallet and cloud flags. | Allowlist portable settings. Isolate device-local preferences, secrets, active account and cursor. |
| L09 | scanner_templates | Payments | addEmailTemplate, autoTransactionsPageEmail. Match, ignore, add, edit, delete and prefill. | Migrate only disabled drafts. No email rule can silently authorize an SMS posting. |
| L10 | delete_logs | Sync | activityPage, syncClient, delete helpers, debugPage and generatePreviewData. Delete log, purge and undo. | Apply tombstones after dependent rows. A stale client cannot revive a deletion. Keep provider deduplication separate. |

## Hosted storage mapping

Each source table has a PostgreSQL target. The importer (API-05) records every row under its source name in `import_batch_records`, as imported, skipped or error.

| Source table | PostgreSQL target | Not carried over |
|---|---|---|
| wallets | `wallets` | Home-page widget layout |
| categories | `categories`, `category_parents` | `methodAdded` |
| objectives | `objectives` | - |
| transactions | `transactions`, `transfer_pairs`, `recurrence_schedules`, `budget_transaction_exclusions`, `transaction_attachments` | Firebase sharing fields and local notification flags |
| budgets | `budgets`, `budget_wallets`, `budget_categories` | Firebase sharing and member fields |
| category_budget_limits | `category_budget_limits` | - |
| associated_titles | `associated_titles` | - |
| app_settings | `account_settings` | Every key outside the portable allowlist, including secrets, active account and cursors |
| scanner_templates | `scanner_drafts` | Activation. Drafts are always disabled |
| delete_logs | `deletion_history` | - |

## Side effects and bypass paths

| Test | Owner | Action and source | Assertion |
|---|---|---|---|
| X01 | Flutter | Start from empty, populated and half-hydrated caches. Inspect main.dart, initializeDefaultDatabase and navigationFramework. | The hosted shell is the sole entry point. Legacy default creation, deleteWanderingTransactions, deleteWanderingTitles and duplicate cleanup are unreachable. |
| X02 | Sync | Exercise accountAndBackup, syncClient, pullDownToRefreshSync, importDB and exportDB. Simulate cancellation and an interrupted Drive restore. | The reachable app cannot replace a ledger with a SQLite file or upload another account's cache. Legacy browser storage remains untouched. |
| X03 | Backend | Receive remote changes through shareBudget, sharedBudgetSettings and Firestore listeners. | Gate legacy sharing and queued remote writes before activating hosted mode. No echo or cross-user merge. |
| X04 | Backend | Open two tabs around a due date. Run upcomingTransactionsFunctions and notificationsSettings. Pay, skip and repeat. | One occurrence per schedule key. Only paid records enter balances. |
| X05 | Flutter | Check widgets/util/appLinks.dart, autoTransactionsPageEmail, notification scanning and manual transaction suggestions. | No reachable path bypasses authenticated writes; legacy local prefilling is unreachable. |
| X06 | Sync | Try importCSV, exportCSV, importDB, mass edits in selectedTransactionsAppBar and backup restoration. | Validate IDs, signed amounts and dates. A retry is idempotent. No partial activation. |
| X07 | Backend | Move funds, edit a paired leg, add balance correction, split a bill and reverse a deletion. | Both legs commit or roll back. Transfers net to zero within one currency. Corrections stay separate from spending. |
| X08 | Flutter | Try debugPage, generatePreviewData, aboutPage reset, logout and switching accounts. | No destructive debug or local-mode path is reachable. Keep old browser data untouched, isolate account caches and erase signed-out private cache data. |

## Expected balances

The fixture uses integer minor units, RWF francs and USD cents. The first wallet has 10,000 RWF income, a 1,000 RWF expense and 2,000 RWF transferred to savings. Its upcoming 500 RWF expense is unpaid. Expected paid balances are 7,000 RWF in MoMo, 2,000 RWF in savings and USD 12.50 in the USD wallet. Never sum across currencies.

Before release, verify repeated bootstrap and incremental sync in a clean hosted profile. Confirm `?mode=local` and any former build flag still open the hosted sign-in shell without erasing a legacy IndexedDB database. Record actual outcomes by test ID, revision and browser in the respective task checkpoint. Keep customer data outside this folder.

## Hosted manual budget recovery

Start the [local hosted stack](../cloudflare/README.md) using a disposable database. Provision two different `@example.invalid` accounts. The recovery test creates its own RWF wallet in the first account. It signs in through the Worker proxy, retries a payment and verifies the second account cannot read the wallet or transaction.

In a PowerShell terminal at the repository root, set `CASHEW_QA_EMAIL_A` and `CASHEW_QA_EMAIL_B` to those emails. Supply their passwords through the two prompts below. Keep this terminal open between phases.

```powershell
$env:CASHEW_QA_ORIGIN = 'http://127.0.0.1:8787'
$env:CASHEW_QA_RUN = [guid]::NewGuid().ToString()
$env:CASHEW_QA_PASSWORD_A = (Get-Credential -UserName $env:CASHEW_QA_EMAIL_A -Message 'First disposable account').GetNetworkCredential().Password
$env:CASHEW_QA_PASSWORD_B = (Get-Credential -UserName $env:CASHEW_QA_EMAIL_B -Message 'Second disposable account').GetNetworkCredential().Password
node qa/hosted-recovery.mjs before-restart
```

Restart the local API, proxy and database using the same configuration and database volume. Run the second phase. It checks for exactly one paid 1,000 RWF expense using fresh sessions, edits it, rejects a stale revision and removes the synthetic records.

```powershell
try { node qa/hosted-recovery.mjs after-restart } finally {
  Remove-Item Env:\CASHEW_QA_PASSWORD_A, Env:\CASHEW_QA_PASSWORD_B
}
```

## Browser profiles, device tokens and SMS

With the same terminal variables and fresh accounts, set `$env:CASHEW_QA_API_ORIGIN = 'http://127.0.0.1:3000'` and run any script below. Run them before removing the passwords.

| Script | What it checks |
|---|---|
| `node qa/two-profiles.mjs` | Opens two temporary Chrome profiles. Old mode URLs show sign-in and leave a stand-in legacy IndexedDB database alone. An added expense reaches the other profile. A stale edit keeps its draft and asks for review. Clearing site data affects one profile, and signing in recovers the total. The second account sees only its own wallet. |
| `node qa/device-rejections.mjs` | Phone tokens can submit an SMS and nothing else. Bad credentials, wrong sources, budget reads, cross-site issuance and another account's revocation are refused. Expiry needs a changed clock, so `backend/tests/auth-devices.test.ts` covers it. |
| `node qa/closed-app-sms.mjs` | Submits a payment as the Shortcut would while the browser is closed. It appears once as an expense of 1,000 RWF, keeps a category corrected in the app, and ignores replays. The local stack has no queue, so recovery is tested and the hosted queue callback is not. Set `CASHEW_QA_CRON_SECRET` to the API's `CRON_SECRET` and use a new first account. |
| `node qa/rules-api.mjs` | Checks formats, amount and time limits, overnight windows, fees, contacts, rule order, ties, history and account isolation over HTTP. Needs `CASHEW_QA_CRON_SECRET` and two new accounts. |
| `node qa/automation-ui.mjs` | Teaches a format by selecting text, publishes it, sets up a contact, reorders rules by mouse and keyboard, settles inbox messages and opens each page at phone size. Needs a new first account and takes about two minutes. |

Set `CASHEW_QA_BROWSER_2` to the full path of `msedge.exe` to use Edge as the second profile. The first account must start at zero RWF. The API allows eight sign-ins per account in five minutes, so running every script in a row can return 429.

Safari is not covered. On a real iPhone, using the deployed HTTPS address, sign in, add and edit an expense, close Safari, reopen it, then clear that site's data and sign in again. The total must match at each step.
