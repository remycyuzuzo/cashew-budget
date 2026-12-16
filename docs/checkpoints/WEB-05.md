# WEB-05 · Flutter

## 2026-12-16T20:35:42.491Z | active | ux

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Wire the web automation routes, review count and transaction edit actions into existing navigation. Add localized labels and accessibility descriptions.

## 2026-12-16T20:40:29.648Z | active | ux

- Work · Review inbox shows how many items wait, on the wide icons and in the phone menu. Errors and test results are announced to screen readers, switches are named, and rules can be reordered from their menu without dragging. Reserved balance correction categories are hidden from pickers and the category list.
- Files · budget/lib/pages/automations, budget/lib/pages/hosted/{hosted_budget,record_editor}.dart, budget/test/{hosted_app,rules_page}_test.dart
- Evidence · 14 widget tests passed (inbox, hosted_app, rules, formats, devices), including opening the inbox by keyboard and the phone menu at 360x640; dart analyze adds no errors. Not checked in a real browser or with a real screen reader.
- Next · Labels are English only: the hosted app has no localization set up. Get Remy's choice on translating or staying English. Then add the UX-05 import entry when its page exists.
