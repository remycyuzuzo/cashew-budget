# WEB-04 · Flutter

## 2026-12-16T19:22:33.682Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Register devices in web settings. Add Automated · SMS and Needs review labels, filters, fee and source details. Keep saved edits attached to the same transaction.

## 2026-12-16T19:27:10.322Z | done | claude

- Work · Added the SMS devices entry, All, Automated and Needs review filters with a count, and a source, time, fee and category-reason card in the transaction editor. Labels do not depend on any preference.
- Files · budget/lib/pages/hosted/hosted_budget.dart, budget/lib/pages/hosted/record_editor.dart, budget/test/hosted_app_test.dart
- Evidence · Three hosted app widget tests passed. An uncategorized -1000 RWF payment counted once in a -1500 RWF wallet; choosing a category sent the same amount, cleared only the review flag and kept the Automated label. A release-browser check is part of QA-03.
- Next · QA-03 after QA-02. SMS-04 is ready.
