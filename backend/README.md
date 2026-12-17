# Cashew API development

The Next.js project serves the hosted Flutter budget. You can sign in, manage wallets and categories, and record manual transactions in PostgreSQL. The payment parser has standalone tests. Connecting it to incoming Shortcut messages is a later milestone. See the [hosted web setup](../cloudflare/README.md) and [project diary](../docs/project-diary.md).

## First local setup on Windows

Use Node 22.16 or newer and Docker Desktop with Linux containers. Run from the repository root. This starts an isolated PostgreSQL 18 service on 127.0.0.1 port 55432. It stores development data in a named Docker volume. Use unique development credentials and avoid real payment messages.

The following PowerShell block creates a new ignored environment file. It stops if the file already exists. Keep the file private and use the same database password on subsequent starts.

```powershell
if (Test-Path -LiteralPath backend/.env.local) { throw "Keep the existing environment file. Use the restart steps." }
$env:CASHEW_DB_PASSWORD = [guid]::NewGuid().ToString('N')
$authSecret = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$localDb = "postgresql://cashew_dev:$($env:CASHEW_DB_PASSWORD)@127.0.0.1:55432/cashew_dev"
@(
  "DATABASE_URL=$localDb"
  "BETTER_AUTH_URL=http://127.0.0.1:8787"
  "BETTER_AUTH_SECRET=$authSecret"
  "SMS_ENCRYPTION_KEY=$([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))"
  "SMS_FINGERPRINT_KEY=$([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))"
) | Set-Content -Encoding ascii -LiteralPath backend/.env.local
docker compose up -d --wait db
if ($LASTEXITCODE -ne 0) { throw "Check Docker Desktop before continuing." }
docker compose exec -T db createdb -U cashew_dev cashew_test
Set-Location backend
npm.cmd ci
npm.cmd run db:migrate
```

For a native PostgreSQL instance, provision empty, dedicated `cashew_dev` and `cashew_test` databases with separate development credentials. Fill in `.env.local` using [.env.example](.env.example). Use a trusted direct URL in `MIGRATION_DATABASE_URL` when migrating a remote database. No remote migration is required for development.

## Create a private development account

From `backend/`, supply a fictional email and a unique password of 12 to 128 characters. The password prompt below keeps the value out of command history. Only the CLI provisions accounts. Changing `create` to `reset` rotates the password for an existing account and revokes all its web sessions.

```powershell
$credential = Get-Credential -UserName 'demo@example.invalid' -Message 'Choose a local Cashew test password'
try {
    $env:CASHEW_ACCOUNT_PASSWORD = $credential.GetNetworkCredential().Password
    npm.cmd run account -- create $credential.UserName
} finally {
    Remove-Item Env:\CASHEW_ACCOUNT_PASSWORD -ErrorAction SilentlyContinue
    Remove-Variable credential
}
npm.cmd run dev -- --hostname 127.0.0.1
```

The API health route is [http://localhost:3000/api/health](http://localhost:3000/api/health). The root URL has no page. The browser client must send the exact configured Origin for auth writes. Set the public origin to the Cloudflare host when deploying through the proxy.

| Method and route | What it does |
|---|---|
| `GET /api/health` | Process liveness without a database connection |
| `POST /api/auth/sign-in/email` | JSON with email, password and explicit boolean rememberMe. Returns cookies and a success flag. |
| `GET /api/v1/me` | Identity and timezone from the cookie, or 401 after revocation or expiry |
| `POST /api/auth/sign-out` | Revoke the current session |
| `POST /api/auth/revoke-other-sessions` | Keep this session and sign out the rest. Requires sign-in within five minutes. |
| `GET /api/v1/{resource}` | List active records of the signed-in user. Resources are wallets, categories, transactions, objectives, budgets, category-limits, associated-titles, recurrences and scanner-drafts. |
| `GET /api/v1/{resource}/{id}` | Read a single record |
| `POST /api/v1/{resource}` | Create with a new operation UUID and a record |
| `PATCH /api/v1/{resource}/{id}` | Edit supplied fields using an operation UUID and expected version |
| `DELETE /api/v1/{resource}/{id}` | Soft delete using an operation UUID and expected version. Parent records still in use return 409. |
| `POST /api/v1/batch` | Up to 100 creates, updates and deletes that commit together or not at all. A create may supply its own UUID so later commands can refer to it. |
| `POST`, `PATCH`, `DELETE /api/v1/transfers` | Write both sides of a transfer between wallets of one currency. A single side cannot be edited through transactions. |
| `POST /api/v1/corrections` | State a wallet's real balance. The server records the difference under Balance Correction. |
| `/api/v1/imports` | Move a schema 46 backup across: start, send rows, exclude broken ones, validate for a dry-run report, then activate in one commit. Resumable by file fingerprint. |
| `GET /api/v1/settings`, `PUT /api/v1/settings/{key}` | Portable preferences. The last write wins. |
| `GET /api/v1/bootstrap` | Consistent snapshot plus a cursor. A new account with no ledger history gets wallet 0 in RWF and two Uncategorized categories. |
| `GET /api/v1/changes?after=3&limit=100` | Ordered upserts and deletions since the last applied cursor. Apply each page and its cursor together. Repeat while has_more is true. A 410 requires a fresh snapshot. |
| `GET`, `POST`, `DELETE /api/v1/devices` | List, issue or revoke phone credentials. Issuing requires a sign-in within five minutes and shows the token once. |
| `POST /api/v1/sms` | Phone only, with a device bearer token. Returns 202 after the encrypted message and its pending job commit. Call the API origin directly; the browser proxy does not route it. |
| `/api/v1/templates` | Message formats: list, create, add a version, publish or roll back, enable and preview. Published formats are tried first. The built-in MoMo payment format reads messages that match none of them. |
| `/api/v1/contacts` | List, create, replace or delete contacts, their verified identifiers and the category each one always uses. |
| `/api/v1/rules` | Ordered category rules: list, create, replace, delete, `order` and `simulate`. The order is contact, rule, format default, then Uncategorized. |
| `GET /api/v1/receipts` | Unresolved messages for the signed-in user: state, reason and attempts, never the text. |
| `GET /api/v1/receipts/{id}` | One unresolved message with its text and current preview, until it is settled or expires. |
| `POST /api/v1/receipts/{id}/review` | Approve, correct, reject, mark as a duplicate, or preview again with a chosen format version. Repeating a decision is harmless. |
| `GET /api/cron/recover` | Daily recovery and purge. Requires `Authorization: Bearer` with `CRON_SECRET`. |

A stored message is published to the Vercel queue after commit. Without a queue, as in local development, the job stays pending and is processed when the owner next loads `bootstrap` or `changes`. Five failed attempts mark it failed and visible in `receipts`.

Use `wallets`, `categories` or `transactions` for the resource. For example, first create a wallet with `{"name":"MoMo","currency":"RWF"}` and a category with `{"name":"Food","income":false}` as their respective records. Use the returned IDs in the following illustrative transaction body.

```json
{
  "operation_id": "874ecf45-eab7-4310-9fc3-4f67b88d720f",
  "record": {
    "wallet_id": "returned-wallet-id",
    "category_id": "returned-category-id",
    "title": "Sample Shop",
    "amount": "-1000",
    "currency": "RWF",
    "income": false,
    "occurred_at": "2026-12-10T17:19:31+02:00"
  }
}
```

Every write requires the session cookie, the configured Origin and JSON content type. Reuse the same UUID and body when retrying a single write. A different body with the same UUID returns 409. PATCH and DELETE also require `expected_version` as a string, e.g. `"1"`. Refresh after a conflict. A replay returns the original change, which may predate a later edit or deletion.

In this development version, trusted sessions have a fixed 30-day limit. Other logins use a browser session cookie with a one-day server limit. Login attempts share a PostgreSQL counter per email and an application-wide limit for personal use. Eight attempts per address or 100 total attempts in five minutes exhaust the corresponding limit. Use separate environments for tests and development.

## Check the implementation

Run the following from `backend/` in a shell with the local development database available. The connection example uses the generated URL from first setup. The database tests apply migrations to `cashew_test` only. The tests skip database integrations when TEST_DATABASE_URL is absent. The auth test writes a temporary account and rate counters. The ledger test rolls its two accounts back.

```powershell
$localDb = ((Get-Content -LiteralPath .env.local | Where-Object { $_ -like 'DATABASE_URL=*' }) -split '=',2)[1]
$env:TEST_DATABASE_URL = $localDb -replace '/cashew_dev$', '/cashew_test'
npm.cmd test
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
npm.cmd run smoke
node --test ../qa/inventory.test.mjs ../scripts/progress.test.mjs
```

Run the production build with the dev server stopped. The default smoke test starts a temporary loopback server, checks HTTP status, allowed method and caching, then exits. For authenticated smoke tests the script also accepts SMOKE_EMAIL and SMOKE_PASSWORD for a disposable identity when DATABASE_URL explicitly targets a loopback `cashew_test` database.

## Restart and stop

From the root, recover the generated Compose password from the local file. These steps assume the default URL from the first setup and keep the database volume intact.

```powershell
$localDb = ((Get-Content -LiteralPath backend/.env.local | Where-Object { $_ -like 'DATABASE_URL=*' }) -split '=',2)[1]
$env:CASHEW_DB_PASSWORD = ([uri]$localDb).UserInfo.Split(':')[1]
docker compose up -d --wait db
```

Run `docker compose stop db` in the same shell when finished. For code changes, keep the Drizzle schema and generated migrations together. Run `npm.cmd run db:generate -- --name descriptive_name` from `backend/` and inspect the generated SQL before applying it.
