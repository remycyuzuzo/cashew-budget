# OPS-04 · Ops

## 2026-12-16T23:58:59.029Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Prepare a separate private staging environment using the deployment plan, including secrets, HTTPS, queue consumer and usage limits. Record external actions separately from code.

## 2026-12-17T00:05:08.785Z | paused | claude

- Work · Staging settings written: fra1 region and no Git deployments in vercel.json, cashew-web-staging in wrangler.jsonc, documented placeholders in .env.example
- Files · backend/vercel.json; backend/.env.example; cloudflare/wrangler.jsonc
- Evidence · wrangler 4.172.1 dry runs passed for production, staging and preview. On local PostgreSQL 18.4 a role with only table and sequence rights could sign up, edit, process an SMS and purge, and was refused DDL and the migrations schema
- Next · Write docs/staging-setup.md: separate Vercel project whose Production is staging, deploy from a clean clone, Neon pooled URL with verify-full for a SQL-created cashew_app role, API_ORIGIN through --var

## 2026-12-17T00:11:07.619Z | active | claude

- Work · Resumed. Inspect the previous entry before editing.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Write docs/staging-setup.md: separate Vercel project whose Production is staging, deploy from a clean clone, Neon pooled URL with verify-full for a SQL-created cashew_app role, API_ORIGIN through --var

## 2026-12-17T00:11:07.912Z | review | claude

- Work · Local part only: staging settings for Vercel and Cloudflare, documented placeholders, a setup guide with the external steps, and the list of checks that need staging. No account, deployment or secret was created
- Files · backend/vercel.json; backend/.env.example; cloudflare/wrangler.jsonc; docs/staging-setup.md
- Evidence · wrangler 4.172.1 dry runs passed for production, staging and preview; 12/12 hosting, worker and tracker tests. The limited cashew_app role from the guide signed up, edited, processed an SMS and purged on local PostgreSQL 18.4, and was refused DDL. Provider limits read from their documentation on 2026-12-17. The guide itself is untried on real accounts
- Next · Waiting for the owner's Neon, Vercel and Cloudflare accounts: follow docs/staging-setup.md, then record every row under Checks that need staging
