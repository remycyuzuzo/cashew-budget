# OPS-03 · Ops

## 2026-12-16T19:58:34.828Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Add reproducible checks for Flutter release, Node build, tests, Drizzle migrations, Worker routing and asset sizes. Isolate preview settings and avoid inherited Firebase deploy targets.

## 2026-12-16T20:19:43.309Z | paused | claude

- Work · Inspected build, CI and deploy configuration; no files changed
- Files · None
- Evidence · Not run on this attempt
- Next · Add scripts/check.mjs (lint, typecheck, tests and migrations on a disposable database, worker, tracker, Flutter release, 25 MiB/20000-file asset limits); replace .github/workflows/firebase-hosting-pull-request.yml, which deploys PRs to budget-app-flutter; neutralize budget/.firebaserc and the firebase deploy line in scripts/deploy_and_build_windows.bat

## 2026-12-16T20:34:16.741Z | active | api

- Work · Resumed. Inspect the previous entry before editing.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Add scripts/check.mjs (lint, typecheck, tests and migrations on a disposable database, worker, tracker, Flutter release, 25 MiB/20000-file asset limits); replace .github/workflows/firebase-hosting-pull-request.yml, which deploys PRs to budget-app-flutter; neutralize budget/.firebaserc and the firebase deploy line in scripts/deploy_and_build_windows.bat

## 2026-12-16T20:50:05.405Z | done | api

- Work · Added one command for all release checks and a secret-free pull request workflow. Disabled the inherited Firebase PR deploy and gave the preview Worker its own name with no backend. Inherited Firebase files stay until Remy decides at cutover
- Files · scripts/check.mjs, scripts/hosting.test.mjs, backend/scripts/schema-drift.mjs, backend/package.json, .github/workflows, cloudflare/wrangler.jsonc, cloudflare/README.md
- Evidence · Fresh clone of 15d1bbb0 plus these files on Windows with npm ci and a temporary PostgreSQL 18.4: 15 repo, 45 backend (0 skipped) and 26 Flutter tests, lint, typecheck, schema drift, migrations twice, Next build, Flutter release with 404 assets. Planted .env.local database URLs were not used. Final hosting files retested after the run. An added table and a re-enabled Firebase job both failed as intended. Wrangler 4.172.1 dry run accepted both environments. Not run: the workflow on GitHub, any deploy, Vercel preview settings
- Next · OPS-04: scope Vercel secrets to Production and give previews their own database. At cutover Remy decides on the Firebase files; scripts/deploy_and_build_windows.bat still runs firebase deploy by hand

## 2026-12-17T00:35:35.076Z | done | api

- Work · Install the PostgreSQL 18 client in the backend workflow so the OPS-05 restore test is not skipped on GitHub
- Files · .github/workflows/checks.yml
- Evidence · The same install commands gave pg_dump 18.7 in an ubuntu:24.04 container. Hosting tests passed. Not run on GitHub
- Next · After the next pull request, confirm the backend job ran the restore test
