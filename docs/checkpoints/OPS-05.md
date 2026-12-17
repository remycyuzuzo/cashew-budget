# OPS-05 · Ops

## 2026-12-17T00:00:51.000Z | active | api

- Work · Coordinator assigned the offline parts while OPS-04 is open. Entry written by hand because the tracker refuses to start a task with an unfinished prerequisite
- Files · backend/scripts/backup*, backend/tests/backup.test.ts, backend/tests/privacy.test.ts, docs/backup-and-restore.md
- Evidence · Not run on this attempt
- Next · Write the backup and restore commands, then rehearse them on a disposable database

## 2026-12-17T00:28:54.430Z | blocked | api

- Work · Offline parts finished. Encrypted backup, verify, restore and prune commands, a rehearsed restore, privacy checks and the guide. The real-host parts wait for OPS-04
- Files · backend/scripts/backup.ts, backend/scripts/backup-core.ts, backend/tests/backup.test.ts, backend/tests/privacy.test.ts, docs/backup-and-restore.md
- Evidence · PostgreSQL 18.4 on Windows with synthetic data. A restored copy matched every table digest, wallet total and job state, a waiting payment resumed once, and damaged files, wrong keys and occupied databases were refused. Each command was also run by hand with a 4096-bit key. Logs and the real queue client's requests held no secrets or SMS text. The existing Flutter build and a fresh Next build passed the asset scan. At 9f8e0944 in a fresh clone: 15 repo tests, 49 of 51 backend tests with 2 asset scans skipped before the build, lint, typecheck, migrations and the production build passed
- Next · After OPS-04, do the checks listed under Still to do on the real hosts in docs/backup-and-restore.md. Run the asset scan on a fresh Flutter build. GitHub needs PostgreSQL 18 client tools, or the restore test is skipped there
