# Back up and restore the hosted budget

`backend/scripts/backup.ts` writes encrypted logical backups of the PostgreSQL database and restores them into an empty one. It has been rehearsed on disposable local databases only. The checks that need the real hosts are listed under [Still to do on the real hosts](#still-to-do-on-the-real-hosts).

Run every command from `backend/`. PostgreSQL's `bin` folder must be on `PATH`, and `pg_dump` must be at least as new as the server. Use the **owner** connection on Neon's **direct** host, the one without `-pooler`. The API's `cashew_app` login cannot make a backup.

## What a backup holds

- **Included:** every table, the migration history, deleted entries, unfinished SMS jobs and stored messages. Messages keep their own encryption inside the backup.
- **Left out:** sign-in sessions, verification codes and login counters. Everyone signs in again after a restore.
- **Not in the database, so not in any backup:** `BETTER_AUTH_SECRET`, `SMS_ENCRYPTION_KEY`, `SMS_FINGERPRINT_KEY` and `CRON_SECRET`. Keep these in a password manager.

Each file is encrypted with AES-256-GCM under a new random key, and that key is encrypted with your public key. The machine that makes backups never needs the private key. The encrypted part includes row counts and a digest for every table, wallet totals and job states, all read from the same snapshot as the data. The readable header shows only the creation time and a key ID. No unencrypted copy is written to disk.

## 1. Create the keys once

Choose a long passphrase of at least 16 characters and save it in a password manager.

```powershell
$env:CASHEW_BACKUP_PASSPHRASE = Read-Host 'Backup passphrase'
```

```powershell
npx.cmd tsx scripts/backup.ts keys C:\cashew-keys
```

Keep `backup-public.pem` on the machine that makes backups. Put `backup-private.pem` in two separate places, for example the password manager and a USB drive, and then delete it from this machine. Store the passphrase apart from the USB drive.

## 2. Make a backup

```powershell
$env:MIGRATION_DATABASE_URL = Read-Host 'Owner connection'
```

```powershell
$env:CASHEW_BACKUP_PUBLIC_KEY = 'C:\cashew-keys\backup-public.pem'
```

```powershell
npx.cmd tsx scripts/backup.ts create C:\cashew-backups
```

```powershell
Remove-Item Env:\MIGRATION_DATABASE_URL
```

The command prints table, row and job counts, never amounts or names. Copy the file to a second place that does not depend on this PC or on Neon. Make a backup every day you use the budget, and always before a migration or an import.

## 3. Check or restore a backup

Both commands need the private key and its passphrase.

```powershell
$env:CASHEW_BACKUP_PRIVATE_KEY = 'E:\backup-private.pem'
```

```powershell
$env:CASHEW_BACKUP_PASSPHRASE = Read-Host 'Backup passphrase'
```

`verify` reads the whole file and proves it is complete and unchanged. It does not touch a database.

```powershell
npx.cmd tsx scripts/backup.ts verify C:\cashew-backups\FILE.backup
```

`restore` first does the same check, then loads the data in one transaction and compares every table, wallet total and job state with the backup. It refuses a database that already has tables, so it cannot overwrite a live budget. Create a new, empty database first.

```powershell
$env:RESTORE_DATABASE_URL = Read-Host 'Empty database, owner connection'
```

```powershell
npx.cmd tsx scripts/backup.ts restore C:\cashew-backups\FILE.backup
```

```powershell
Remove-Item Env:\RESTORE_DATABASE_URL, Env:\CASHEW_BACKUP_PASSPHRASE, Env:\CASHEW_BACKUP_PRIVATE_KEY
```

If it reports a difference, do not use that database. Repeat this drill with a disposable database every three months and after changing the keys.

### Switch to a restored database

1. Turn off the iPhone Shortcut and stop edits. Keep the old database. Do not delete it.
2. Restore into a new database and wait for `Restored and reconciled`.
3. Run the migrations if the code is newer than the backup. Then create the `cashew_app` login and its permissions again, as in step 2 of the [staging setup](staging-setup.md), because a restore does not copy them.
4. Revoke any phone that was revoked after the backup. Its access is valid again in the restored copy.
5. Compare the old and new databases for entries, edits, deletions and SMS receipts made after the backup, and re-enter what is missing.
6. Point `DATABASE_URL` at the new database and deploy. Keep the same four secrets.
7. Sign in and compare each wallet's balance. Browsers download the whole budget again by themselves.
8. Turn the Shortcut on last. Unfinished jobs resume the next time you open the budget. A message sent again with the same delivery ID returns its first receipt and does not post twice.

## If a key is lost or exposed

| What happened | What it means | What to do |
|---|---|---|
| Private key or passphrase lost | Existing backups cannot be opened by anyone | Create new keys and make a new backup the same day |
| Private key and passphrase exposed | Anyone with a backup file can read the budget | Create new keys, make a new backup, then delete the old files everywhere |
| `SMS_ENCRYPTION_KEY` lost | The budget is intact, but waiting messages cannot be read | Set a new key and enter those payments by hand |
| `SMS_FINGERPRINT_KEY` lost | Older messages are no longer recognized as duplicates | Set a new key. Check for repeats before turning the Shortcut on |
| `BETTER_AUTH_SECRET` lost | Passwords still work, but phone tokens do not | Set a new secret and connect each phone again |

The header's key ID shows which key pair a backup needs. Keep an old private key until the last backup made with it is deleted.

## How long backups are kept

`prune` keeps the newest backup of each of the last seven days that have one, and of each of the last four weeks that have one. It always keeps the newest backup and ignores files with other names. Without `--delete` it only lists what would go.

```powershell
npx.cmd tsx scripts/backup.ts prune C:\cashew-backups
```

```powershell
npx.cmd tsx scripts/backup.ts prune C:\cashew-backups --delete
```

The live database erases SMS text after seven days at most. A backup made before then still holds it, encrypted, until that backup is pruned. With daily backups this is about five weeks. After a restore, the daily recovery job erases text that is past its date. Prune the second copy too.

## What the tests prove

`backend/tests/backup.test.ts` creates its own databases and covers an exact restore, a write after the snapshot, damaged, shortened and altered files, wrong keys, an occupied target, resuming a waiting payment once, and a repeated message. It is skipped if `pg_dump` is missing or older than the server.

`backend/tests/privacy.test.ts` sends synthetic messages through the real intake, job and queue client code with the network replaced. It fails if the logs or queue requests contain a secret, token, password, email, sender, amount or message text. The only exception is the provider token in the queue request's authorization header. The queue body holds only a receipt ID. It also scans `budget/build/web` and `.next/static` for server setting names, database addresses, phone tokens, private keys, source maps and the sample message. Build both first, because a missing build is skipped.

## Still to do on the real hosts

None of these has been done.

- Back up and restore a Neon database over its direct, certificate-checked connection. On Windows, set `PGSSLROOTCERT` to a certificate file if `pg_dump` cannot use the system certificates.
- Schedule the daily backup and the independent second copy.
- Read real Vercel, Cloudflare and queue logs after a test payment.
- Watch database size, compute, transfer and queue use against the free limits.
- Alert on stalled or failed jobs, a growing review list and a missed backup.
- Roll back a deployed version of the API and the web app together.
- Turn off SMS intake on the live service and confirm that the phone is refused.
