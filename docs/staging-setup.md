# Set up private staging

This creates a private copy of the hosted budget on your own accounts, for testing with made-up data. It costs nothing while you stay within the free allowances. Nothing has been deployed yet, and these steps have not been tried on real accounts. Background: [hosting plan](free-deployment-plan.md).

**Keep it separate.** Use no real SMS, balances or backups here. Staging has its own database, keys and addresses, and production will get different ones later.

## What is already in the repository

| File | What it sets |
|---|---|
| `backend/vercel.json` | Runs the API in Frankfurt (`fra1`), stops Git pushes from deploying, connects the `sms-receipts` queue to its handler and runs recovery daily at 03:00 UTC |
| `cloudflare/wrangler.jsonc` | A separate `cashew-web-staging` Worker, selected with `--env staging` |
| `backend/.env.example` | Every setting the API uses, with no values |

Staging is a **separate Vercel project**, and it uses that project's Production environment. Vercel runs daily jobs only for production deployments, and the address stays the same.

## Before you start

You need free accounts at [Neon](https://neon.com), [Vercel](https://vercel.com) (Hobby, for personal use) and [Cloudflare](https://dash.cloudflare.com), plus Node 22.16 or later and Flutter 3.41.7.

Keep every password and key in your password manager. Never put them in this repository, a chat or a screenshot. Open PowerShell in the repository folder and deploy from a clean copy. This way, only committed files are deployed and your local `.env.local` stays out of it.

```powershell
git clone --branch Hosted_Cashew_App . ../cashew-staging
```

```powershell
Set-Location ../cashew-staging/backend
```

```powershell
npm.cmd ci
```

## 1. Choose the two addresses

| Address | Where it comes from | Example |
|---|---|---|
| Web address | Cloudflare dashboard, **Workers & Pages**, your `workers.dev` subdomain | `https://cashew-web-staging.SUBDOMAIN.workers.dev` |
| API address | Vercel, after step 4 creates the project | `https://PROJECT.vercel.app` |

Write them as shown, with no slash at the end.

## 2. Create the database on Neon

1. Create a project named `cashew-staging` in **AWS Europe (Frankfurt)**. Use a whole project, not a branch of another one.
2. Copy the **direct** connection string, the one without `-pooler` in the host. Change everything after `?` to `sslmode=verify-full`. This is the owner connection. Save it as `MIGRATION_DATABASE_URL`.
3. Create the tables. Paste the owner connection when asked.

```powershell
$env:MIGRATION_DATABASE_URL = Read-Host 'Owner connection'
```

```powershell
npm.cmd run db:migrate
```

```powershell
Remove-Item Env:\MIGRATION_DATABASE_URL
```

It should print `Migrations applied.`

4. Make a password for the API's own database login. This command copies it to the clipboard. Save it.

```powershell
node -p "require('crypto').randomBytes(32).toString('hex')" | Set-Clipboard
```

5. In Neon's **SQL Editor**, replace `PASTE_PASSWORD` and run this as the owner. Create the role here and not on Neon's Roles page, because that page gives it administrator rights.

```sql
CREATE ROLE cashew_app LOGIN PASSWORD 'PASTE_PASSWORD';
GRANT USAGE ON SCHEMA public TO cashew_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cashew_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cashew_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO cashew_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO cashew_app;
```

6. Build the API connection: the **pooled** host (with `-pooler`), the user `cashew_app`, its password, and `?sslmode=verify-full`. Save it as `DATABASE_URL`.

The API can read and change records with this login but cannot change the tables.

## 3. Make the keys

Run the key command from step 2 once for each of these four and save each value under its name. Use a new value every time.

| Name | If you change it later |
|---|---|
| `BETTER_AUTH_SECRET` | Everyone is signed out and phone tokens stop working |
| `SMS_ENCRYPTION_KEY` | Stored messages waiting for review cannot be read |
| `SMS_FINGERPRINT_KEY` | Older messages are no longer recognized as duplicates |
| `CRON_SECRET` | Nothing, after the next deployment |

## 4. Deploy the API on Vercel

Stay in `cashew-staging/backend`. Sign in, then create a **new** project named `cashew-api-staging`.

```powershell
npx.cmd vercel login
```

```powershell
npx.cmd vercel link
```

Do not connect the Git repository. The project root is this folder, so leave the root directory setting empty.

Add the six settings. Each command asks for the value, so it does not end up in your command history. For `BETTER_AUTH_URL`, enter the **web** address from step 1, not the API address.

```powershell
npx.cmd vercel env add DATABASE_URL --environment production
```

```powershell
npx.cmd vercel env add BETTER_AUTH_URL --environment production
```

```powershell
npx.cmd vercel env add BETTER_AUTH_SECRET --environment production
```

```powershell
npx.cmd vercel env add SMS_ENCRYPTION_KEY --environment production
```

```powershell
npx.cmd vercel env add SMS_FINGERPRINT_KEY --environment production
```

```powershell
npx.cmd vercel env add CRON_SECRET --environment production
```

Never add `MIGRATION_DATABASE_URL` to Vercel, and leave the Preview environment empty. Then deploy.

```powershell
npx.cmd vercel deploy --prod
```

Note the project's stable address from the dashboard, not the long address of one deployment. Replace `PROJECT` and check it.

```powershell
curl.exe -i https://PROJECT.vercel.app/api/health
```

Expect status 200 and `{"status":"ok"}`. If you get a Vercel sign-in page, open **Settings, Deployment Protection** and set Vercel Authentication to Standard Protection. If the page still appears, turn Vercel Authentication off for this project. The phone and the Cloudflare Worker cannot pass that page. The API still checks every request itself.

A changed setting only takes effect after the next deployment.

## 5. Create your test account

Use a made-up email address and a new password of 12 to 128 characters.

```powershell
$env:DATABASE_URL = Read-Host 'API connection'
```

```powershell
$env:BETTER_AUTH_URL = Read-Host 'Web address'
```

```powershell
$env:BETTER_AUTH_SECRET = Read-Host 'Auth secret'
```

```powershell
$env:CASHEW_ACCOUNT_PASSWORD = Read-Host 'New account password'
```

```powershell
npm.cmd run account -- create demo@example.invalid
```

```powershell
Remove-Item Env:\DATABASE_URL, Env:\BETTER_AUTH_URL, Env:\BETTER_AUTH_SECRET, Env:\CASHEW_ACCOUNT_PASSWORD
```

Visitors cannot register. If you forget the password, repeat this with `reset` in place of `create`.

## 6. Deploy the web app on Cloudflare

```powershell
Set-Location ../budget
```

```powershell
flutter pub get
```

```powershell
flutter build web --release --no-tree-shake-icons --no-wasm-dry-run
```

```powershell
Set-Location ..
```

```powershell
npx.cmd wrangler login
```

Replace `PROJECT` with your API address.

```powershell
npx.cmd wrangler deploy --config cloudflare/wrangler.jsonc --env staging --var API_ORIGIN:https://PROJECT.vercel.app
```

**Every** deployment needs both `--env staging` and `--var`. Without `--env staging` you would deploy the main Worker. Without `--var`, the app loads but cannot reach the API.

Open the web address and sign in. The address must match `BETTER_AUTH_URL` exactly, or changes are refused.

## 7. Send one made-up payment

In the budget, open **SMS devices**, add a device for the sender `MoMo`, and copy the address and token. The address should be the `vercel.app` one.

```powershell
$address = Read-Host 'Device address'
```

```powershell
$token = Read-Host 'Device token'
```

```powershell
$body = @{ delivery_id = [guid]::NewGuid().ToString(); sender = 'MoMo'; received_at = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz'); message = 'TxId:STAGING1*S*Your payment of 1,000 RWF to Sample Shop was completed at 2026-12-10 17:19:31. Fee 0 RWF.*EN#' } | ConvertTo-Json
```

```powershell
Invoke-WebRequest -UseBasicParsing -Method Post -Uri $address -ContentType 'application/json' -Headers @{ Authorization = "Bearer $token" } -Body $body
```

Expect status 202 and a `receipt_id`. Sending the same `$body` again must return the same ID.

## Checks that need staging

None of these has been done. Record the date, the deployed commit, the result and what you saw in the [OPS-04 checkpoint](checkpoints/OPS-04.md), without secrets. Vercel Hobby keeps logs for only one hour, so look at them right after each test.

| Check | How | Expected | Result |
|---|---|---|---|
| Cold start | Leave staging alone for at least 10 minutes, so Neon goes to sleep. Then time opening the budget. Repeat three times. | It opens without an error. The database connection is given up after 8 seconds and the app's request after 25, so write down the times. | Not done |
| Cookies | In the browser tools, look at the cookies after signing in. Reload, sign out, then repeat with **Stay signed in** and restart the browser. Repeat on iPhone Safari (QA-06). | Cookies are `__Secure-`, HttpOnly and only for the web address. A signed-out session no longer opens the budget. | Not done |
| Database security | Sign in and save an expense through the pooled connection. Look for certificate warnings in the Vercel logs. | It saves, with no warning. | Not done |
| Queue delivery | Send the payment in step 7 with the budget **closed**. Check the queue and function logs in Vercel, then open the budget. | The logs show the queue calling the handler within about a minute, before you open the budget. There is one expense of 1,000 RWF. | Not done |
| Queue privacy | `curl.exe -i -X POST https://PROJECT.vercel.app/api/queues/process-payment` | The handler cannot be reached from outside. | Not done |
| Proxy limits | Open `/api/v1/sms` and `/api/cron/recover` on the **web** address. | Both return 404. | Not done |
| Pending recovery | See below. | One expense after the daily job runs, and no second one after a resend. | Not done |
| Daily job | Open the API's `/api/cron/recover` address without a key. Check the logs the next morning. | 401 without the key. One run between 03:00 and 04:00 UTC, with status 200. | Not done |
| Free-tier use | After a normal week of testing, write down the numbers in the table below. | Well under each allowance. | Not done |

**Pending recovery.** This pretends the queue never delivers. In the clean copy only, change the topic in `backend/vercel.json` from `sms-receipts` to `sms-receipts-off` and deploy the API. Send a payment with a new `TxId` and a new delivery ID, and keep the budget closed. Then run the daily job yourself:

```powershell
$key = Read-Host 'CRON_SECRET'
```

```powershell
Invoke-WebRequest -UseBasicParsing -Uri https://PROJECT.vercel.app/api/cron/recover -Headers @{ Authorization = "Bearer $key" }
```

Expect `"recovered":1`. Repeat with another payment, but open the budget instead of running the job. Afterwards, restore the topic name and deploy again.

## Free allowances

Checked in the providers' documentation on 17 December 2026. They can change, so compare them with your dashboards.

| Service | Allowance | At the limit |
|---|---|---|
| Cloudflare Workers Free | 100,000 API requests a day, 10 ms CPU each. Static files are free, up to 20,000 files of 25 MiB each. | API requests fail until midnight UTC |
| Vercel Hobby | Per month: 1 million function calls, 4 CPU hours, 360 GB-hours of memory, 100 GB transfer | The feature can stop for up to 30 days |
| Vercel Queues (beta) | 1 million operations. Each payment uses several, because sends with a duplicate check count twice. Messages last 24 hours. | Payments stay stored and are processed when you open the budget, or by the daily job |
| Vercel Cron | Once a day, at any time within the hour | It is not retried until the next day |
| Neon Free | Per project: 1 GB storage, 100 compute hours and 5 GB transfer a month. It sleeps after 5 minutes. | Too much compute or transfer pauses the database. Too much storage stops new writes. Nothing is deleted. |

About 30 payments a day is far below these. The risk is Neon's compute time: a database kept awake all month at the smallest size uses about 180 hours. Do not add uptime monitors or anything that calls the API every few minutes. `/api/health` does not wake the database.

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Vercel Queues](https://vercel.com/docs/queues/pricing), [Vercel Cron](https://vercel.com/docs/cron-jobs/usage-and-pricing), [Neon plans](https://neon.com/docs/introduction/plans).

## Update, pause or remove

- **Update** · In the clean copy, run `git pull`, then the migration from step 2, then deploy the API, then the web app. Run `npm.cmd ci` first if packages changed.
- **Pause payments** · Revoke the device in **SMS devices**. Sending then fails with 401, and nothing already saved is lost.
- **Remove** · Delete the Vercel project, the `cashew-web-staging` Worker and the Neon project. Check each name first. Deleting the Neon project erases its data permanently.
