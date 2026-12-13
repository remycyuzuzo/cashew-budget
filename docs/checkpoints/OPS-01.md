# OPS-01 · Ops

## 2026-12-12T22:57:37.219Z | active | agent-ops

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Create `cloudflare/` asset routing and same-origin proxy. Pin the upstream HTTPS host, preserve cookies and CSRF headers, disable API caching and keep the phone-only intake and internal callbacks out of browser routing.

## 2026-12-13T15:43:15.032Z | done | agent-ops

- Work · Added static asset configuration and API allowlist with a loopback development adapter using the same proxy handler.
- Files · cloudflare/worker.mjs, cloudflare/wrangler.jsonc, cloudflare/worker.test.mjs, cloudflare/local.mjs
- Evidence · Three Node proxy tests passed covering same origin, allowed methods, redirect blocking, cookies, 401 and SPA routes. No remote deployment.
- Next · Run end-to-end QA against local proxy, then configure API_ORIGIN at staging.
