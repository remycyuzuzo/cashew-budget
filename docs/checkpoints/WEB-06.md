# WEB-06 · Flutter

## 2026-12-16T23:54:19.865Z | active | ux

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Connect the import wizard in settings. Migrate the remaining writable screens and bulk/import paths inventoried in QA-01. Remove legacy scheduling, silent Google uploads and unsafe cleanup from hosted operation.

## 2026-12-17T00:10:40.995Z | done | ux

- Work · Added a More menu: move money, correct a balance, budgets/goals/schedules, import a backup (the budget refreshes when a page closes). Either side of a transfer opens the pair. Scheduled entries can be skipped, schedules stopped, imported records deleted. Subcategories save with their parent and are hidden from pickers that take a main category. Adding or changing budgets, goals, limits, saved titles and schedules is not built; the page says so.
- Files · budget/lib/pages/hosted/{hosted_budget,record_editor,ledger_write,transfer_editor,balance_editor,plans_page}.dart, category filters in budget/lib/pages/automations, budget/test/hosted_records_test.dart, budget/web/index.html
- Evidence · check.mjs repo and web passed: 36 Flutter tests, release web build, asset limits. A second release build, after web/index.html stopped starting the upstream Firebase project, opened in a browser with made-up data: the budget, menu, transfer form, plans and import page displayed at desktop or phone size. Not tested: saving against the real server, choosing a file in the browser, sql.js reading it. Plugin registration still loads Google's sign-in script and links unused Firebase code; nothing signs in or uploads. Original local flows are unreachable, so they were not tested.
- Next · QA-05: import a synthetic backup in a release browser, then transfer, correct, skip and stop a schedule against PostgreSQL. CSV import, bulk edits and bill splitting do not exist in the hosted app. Removing the Google and Firebase plugins means removing the legacy code that imports them.
