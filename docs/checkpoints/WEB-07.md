# WEB-07 · Flutter

## 2026-12-17T00:23:57.921Z | active | ux

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Add hosted forms to create and edit budgets, goals and loans, category limits, saved titles and recurring schedules through the API-04 endpoints.

## 2026-12-17T00:25:36.002Z | done | ux

- Work · The Budgets, goals and schedules page can add and edit schedules, budgets, category limits, goals, loans and saved titles. Edits send only what changed. New budgets use amounts for their limits; budgets from a backup keep percentage limits, which are now shown as percentages instead of money.
- Files · budget/lib/pages/hosted/{plan_editor,plans_page,category_names,record_editor}.dart, budget/test/{plan_editor,hosted_records}_test.dart
- Evidence · 40/40 Flutter tests, run with SMS-07 edits in progress in the tree. The five create requests recorded from the form, and six hand-written edits covering each kind, were accepted by the real server functions on a disposable PostgreSQL. Not run: release build and browser check after this change.
- Next · QA-05 can use the forms. Not built: progress towards budgets and goals, linking a transaction to a goal, loan or budget, and filling in saved titles.
