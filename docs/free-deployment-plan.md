# Cashew Web on free hosting

**Target** · A personal, non-commercial budget on the providers' included HTTPS domains with a monthly hosting cost of $0 while within allowances. Free tiers can change, pause service or impose usage limits. Check current terms and actual dashboard limits again before enabling real messages. This is a deployment plan. No live service is assumed.

[Development tasks](development-plan.md#task-register) · [Product and migration design](web-automation-plan.md) · [Project diary](project-diary.md)

## Hosting choices

| Component | What to deploy | What to check before release |
|---|---|---|
| Cloudflare Workers Static Assets | Compiled Flutter Web release on a stable `workers.dev` origin, with fallback for Flutter routes | [Static file limits](https://developers.cloudflare.com/workers/platform/limits/) of 20,000 files and 25 MiB per file on Free |
| Cloudflare Worker | Small same-origin proxy for browser API requests only | [Free Worker limits](https://developers.cloudflare.com/workers/platform/limits/) of 100,000 dynamic requests per day and 10 ms CPU per invocation. Let static files bypass the Worker. |
| Vercel Hobby | Next.js Route Handlers in `backend/` with a stable `vercel.app` origin | [Hobby limits](https://vercel.com/docs/plans/hobby) include 1 million function invocations. Track CPU, memory and transfer separately. Check [personal use terms](https://vercel.com/legal/terms). |
| Vercel Queues and Cron | Deliver opaque receipt IDs to a callback. Reconcile stalled jobs in PostgreSQL. | [Queue pricing](https://vercel.com/docs/queues/pricing) lists 1 million API operations included on Hobby and a default 24-hour retention. [Hobby cron](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) permits a daily schedule with imprecise timing. |
| Neon Free | One PostgreSQL database per environment, managed with Drizzle migrations | [Free plan](https://neon.com/docs/introduction/plans) lists 1 GB database storage per project, 100 CU-hours and 5 GB egress per project per month. Check current allowances. |

At 30 payment messages a day, a 30-day month brings about 900 original submissions. Add retries, queue operations, callbacks, page loads, sync and tests when measuring actual use. A database held awake at 0.25 CU for 30 full days would consume 180 CU-hours. Let it suspend between visits. Avoid polling and keepalive jobs. Test latency on the first request after inactivity.

## A. Local build and data checks

**Owners** · WEB-01, API-01, DB-01, OPS-01, QA-02, QA-03 and OPS-03. Complete local integration with synthetic data before sending any financial data outside the PC.

1. Reproduce the [Flutter dependency findings](web-automation-plan.md#7-implementation-order-and-acceptance-tests) in a safe copy, preserving existing edits. Pin the SDK and tested package versions. The previous debug experiment had 404 files and a largest file of 24.73 MiB. Measure the actual release separately.
2. From the repository root on Windows, use the following build check once WEB-01 has resolved the dependencies.

```powershell
Push-Location -LiteralPath budget
try {
    flutter pub get
    if ($LASTEXITCODE -ne 0) { throw "Dependency resolution failed." }
    flutter build web --release --no-tree-shake-icons
    if ($LASTEXITCODE -ne 0) { throw "Release build failed." }
    $assets = @(Get-ChildItem -LiteralPath build/web -File -Recurse -Force)
    $assets | Sort-Object Length -Descending | Select-Object -First 5 Name,Length
    if ($assets.Count -eq 0 -or $assets.Count -gt 20000 -or ($assets | Where-Object Length -gt 25MB)) {
        throw "Check the release output and static asset limits."
    }
} finally {
    Pop-Location
}
```

3. Use a disposable PostgreSQL instance to test fresh and upgrade migrations, private sign-in, account isolation, edits and sync. Exercise the same-origin proxy. Verify a reload in a clean profile and simulate a duplicate SMS with the browser closed.
4. Build the API independently using its pinned lockfile. Run the lint, type, test and build commands introduced by API-01. Verify no secrets, personal data or production provider endpoints appear in test fixtures, compiled assets or CI logs. Keep deployment credentials out of ordinary pull request builds.

## B. Private staging

**Owners** · OPS-02, OPS-04, QA-06 and OPS-05. Record the authorized project, revision, configuration names, non-sensitive results and outstanding device tests. Leave credentials in provider secret stores. If external access is absent, record that boundary and keep local tests separate.

1. **Neon.** Use an isolated project with synthetic seed data. Prefer Frankfurt if available on both services. Configure a TLS-verified pooled connection for requests and a direct connection for trusted migration and backup jobs. Choose a Drizzle driver that supports the required multi-statement transactions and row locks. Grant the runtime only its application privileges. Run migrations once per release outside request handlers. Keep the source timezone `Africa/Kigali` independent of server location.
2. **Vercel.** Set the project root to `backend/` and use Node.js Route Handlers. Place compute near PostgreSQL. Configure the database URL, Better Auth URL and secret, inbox encryption and fingerprint keys, and cron authentication. Keep migration credentials separate. Set the public Better Auth URL and trusted origin to the stable browser-facing Cloudflare URL. Restrict public registration. Provision a private test identity and rehearse recovery. Give previews their own resources or disable stateful previews.
3. **Cloudflare.** Configure the assets directory relative to `cloudflare/` as `../budget/build/web`. Run the Worker first on API paths. Allowlist the browser routes and methods, reject others as JSON and pin the upstream HTTPS origin. Keep `/api/v1/sms`, queue consumers and cron inaccessible through the browser proxy. Preserve the original browser Origin, content type, cookies, CSRF headers and separate Set-Cookie responses. Disable caching on every authenticated response, including errors, in both the proxy and the app's service worker. Configure host-only cookies and test Safari. Drop untrusted forwarding headers and prevent forwarding credentials through redirects. Enforce auth and ownership in Next.js even for direct requests. The Worker needs no database credentials.
4. **Queue and recovery.** The phone posts directly to `https://<api-host>.vercel.app/api/v1/sms` with a revocable device token. Check authorization and input, then commit the encrypted inbox record and pending job together before `202 Accepted`. Publish the receipt ID after commit. Use the supported Vercel queue handler to authenticate delivery, claim by lease and process idempotently. A duplicate callback must never overwrite a correction. Reconcile missed jobs through an authenticated refresh and a protected daily cron. Bound each batch, back off transient failures and make exhausted attempts visible. Recovery must work even after the queue message expires.
5. **Device test.** Follow the [Shortcut setup](web-automation-plan.md#connect-the-iphone) on the real iPhone with an artificial message. Verify permissions, sender filtering, receipt ID, mobile data, a locked screen, manual resend and revocation. A receipt confirms durable intake. The transaction may appear later. If the phone never reaches the API, use the resend path. Test the actual installed iOS version. A desktop POST covers only the server path.

## C. Release checks and rollback

| Rehearsal | Required observation |
|---|---|
| Login, persistence and isolation | One account on Windows and a fresh iPhone browser see the same RWF wallet. Test expiry, logout, revocation, account switching and a stale edit. A second user cannot see cached or hosted data. |
| SMS replay and outage | Use the [synthetic 1,000 RWF case](development-plan.md#reference-case-for-every-team). Lose an HTTP response, fail the queue publish, repeat a callback and resend with a new UUID and the same reference. Recover one expense, zero fee and the user's correction. |
| Restore | Use an encrypted logical backup from `pg_dump` with separately protected keys. Restore into a disposable database. Compare balances, row counts, pending receipts, tombstones and migration versions. Keep an independent protected copy. |
| Privacy and limits | Inspect sanitized logs, service-worker storage, client assets and usage dashboards. Monitor oldest pending job, review backlog, errors, database size, compute and egress. Expire raw SMS according to the retention policy. |
| Transfer of the real budget | Complete QA-05, QA-06, OPS-05 and REL-01. Only at authorized REL-02, freeze conflicting writers, import from a copy, reconcile every wallet and currency, verify a clean sign-in and enable the Shortcut last. |

**If a release fails** · Pause ingestion or disable the Shortcut, preserve pending messages and freeze hosted writes. Record the last successful migration and deployed versions. Roll back compatible code and static assets together. For a data problem, restore to a separate database and reconcile post-backup receipts, edits and deletions before switching traffic. Never overwrite the original SQLite backup. Resume writes only after account isolation, balances and duplicate protection pass again.

## Provider implementation references

- [Cloudflare asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) and [routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)
- [Next.js Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers), [Vercel Queues](https://vercel.com/docs/queues) and [Better Auth cookies](https://www.better-auth.com/docs/concepts/cookies)
- [Neon secure connections](https://neon.com/docs/connect/connect-securely) and [PostgreSQL logical backups](https://www.postgresql.org/docs/current/app-pgdump.html)
