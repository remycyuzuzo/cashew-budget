# WEB-02 · Flutter

## 2026-12-12T22:57:36.936Z | active | agent-flutter

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Add explicit hosted/local mode and sign-in shell. Resolve identity before budget rendering. Gate default initialization, cloud hooks, cleanup, Google login and legacy write links in hosted mode.

## 2026-12-12T23:00:42.730Z | active | agent-flutter

- Work · Added hosted bootstrap before the local Firebase and Drift startup, session restoration, login, logout and a local/hosted switch
- Files · budget/lib/main.dart, budget/lib/pages/hosted, budget/lib/pages/settingsPage.dart
- Evidence · UI compilation and session-change checks pending
- Next · Build web release and test actual login.

## 2026-12-13T15:43:15.311Z | done | agent-flutter

- Work · Added opt-in hosted entry, private session restoration, credential form, local switch and account-scoped application lifetime.
- Files · budget/lib/main.dart, budget/lib/pages/settingsPage.dart, budget/lib/pages/hosted/hosted_app.dart, budget/test/hosted_app_test.dart
- Evidence · Flutter widget test passed for offline arrival, session retry, sign-in, account replacement on refresh, sign-out, cached view removal. Local mode follows existing startup. Real browser confirmation in QA-02.
- Next · Exercise manual writes and API deployment configuration.

## 2026-12-13T21:04:27.920Z | paused | agent-flutter

- Work · User replaced the opt-in hosted/local requirement with a hosted-only application.
- Files · budget/lib/main.dart, budget/lib/pages/settingsPage.dart, budget/lib/struct/server/platform*.dart, hosted UI and rollout documentation
- Evidence · Existing implementation and checkpoints show local mode is selected by query/build flags and remains reachable from settings.
- Next · Make HostedApp the sole entry point, remove mode selectors and align tests and documentation without deleting legacy browser data.

## 2026-12-13T21:04:28.253Z | active | agent-flutter

- Work · Resumed. Inspect the previous entry before editing.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Make HostedApp the sole entry point, remove mode selectors and align tests and documentation without deleting legacy browser data.

## 2026-12-13T21:18:38.270Z | done | agent-flutter

- Work · Replaced the opt-in dual-mode shell with a hosted-only production entry point and removed every reachable local-mode selector and redirect.
- Files · budget/lib/main.dart, budget/lib/pages/hosted, budget/lib/pages/settingsPage.dart, budget/lib/struct/server/platform*.dart, budget/test, cloudflare, docs, qa/local-regression.md
- Evidence · Eight Flutter tests passed. Targeted analysis had no errors. Flutter 3.41.7 release built in 105.2 seconds; its 2,833,985-byte JS contains the hosted sign-in and none of the former local-mode labels, query routes or build flag. Three Worker and four tracker tests passed.
- Next · QA-02 should repeat the root and former-query-path checks in two browser profiles; then continue AUTH-02 independently.

## 2026-12-13T21:24:17.121Z | done | agent-flutter

- Work · Kept the hosted-only runtime while restoring whole-repository analyzability through lazy deprecated symbols for unreachable upstream files.
- Files · budget/lib/main.dart, docs/project-diary.md
- Evidence · Whole-source Dart analysis reports zero errors. Final Flutter 3.41.7 release built in 100.2 seconds; the 2,833,985-byte bundle contains the hosted sign-in and excludes all former mode selectors, flags and the legacy default initializer.
- Next · QA-02 should validate the root and former query paths in two browser profiles. AUTH-02 remains ready independently.
