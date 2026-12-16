# Run the hosted Flutter budget locally

Use Node 22.16 or later and Flutter 3.41.7. Start the database, apply the migrations, provision a disposable account, and start Next.js on port 3000 using the [backend setup](../backend/README.md). Set `BETTER_AUTH_URL=http://127.0.0.1:8787` in `backend/.env.local` before starting Next.js. Use the same browser origin for the entire session, including the hostname and port.

In a second PowerShell terminal, run from the repository root.

```powershell
Push-Location budget
flutter pub get
flutter build web --release --no-tree-shake-icons --no-wasm-dry-run
Pop-Location
$env:BETTER_AUTH_URL = 'http://127.0.0.1:8787'
$env:API_ORIGIN = 'http://127.0.0.1:3000'
node cloudflare/local.mjs
```

Open [the budget](http://127.0.0.1:8787/) and sign in. A new account starts with a MoMo wallet in RWF and an Uncategorized category for each direction. For a 1,000 RWF expense, choose **Transaction**, enter `1000` in **Amount**, leave **Income** off, and save. The MoMo wallet shows `-1,000 RWF`. Sign in from a fresh browser to retrieve the record. **Stay signed in for 30 days** requests a persistent session on that device. Edit or delete a transaction by selecting it in the list.

The hosted application is the only runtime. URL query parameters and build flags do not expose the original local Cashew interface. The application does not delete an older Cashew IndexedDB database automatically; migrating or deliberately removing that data is a separate, explicit operation.

## Production configuration

The Worker serves the contents of `budget/build/web` and forwards the browser's supported `/api/` routes to the fixed HTTPS origin in its `API_ORIGIN` variable. For deployment, set that variable to your Vercel backend origin with no trailing slash. On Vercel, set `BETTER_AUTH_URL` to the public Cloudflare frontend origin, along with `DATABASE_URL` and `BETTER_AUTH_SECRET`. Keep the database URL and auth secret on the backend. Run the database migrations before opening the app. Provider deployment and iPhone Safari acceptance are tracked in the [development plan](../docs/development-plan.md).

Run `node --test cloudflare/worker.test.mjs` from the repository root to check routing, cookies, origin handling and upstream responses.

## Preview configuration

`wrangler.jsonc` defines a separate `cashew-web-preview` Worker, selected with `--env preview`. Wrangler does not copy variables into an environment, so the preview has no `API_ORIGIN` and answers API requests with 503 until it is given a preview backend. Never point it at the production backend. Preview URLs are turned off for the main Worker because they would use its production variables. On Vercel, scope `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `BETTER_AUTH_SECRET`, the SMS keys and `CRON_SECRET` to Production only, and give Preview its own database and keys or leave them unset.

## Release checks

Run `npm ci` in `backend/`, put PostgreSQL's `bin` folder on `PATH`, then run from the repository root.

```powershell
node scripts/check.mjs
```

This starts a temporary PostgreSQL cluster, applies the migrations twice, and checks for schema changes without a migration. It also runs lint, typecheck, all tests, the Next.js build, the Flutter release build and the Cloudflare asset limits (20,000 files, 25 MiB each). Name `repo`, `backend` or `web` to run one part. Provider credentials and `.env.local` values are kept out of the checks. The `Checks` workflow runs the same command on pull requests without secrets. Nothing in it deploys.
