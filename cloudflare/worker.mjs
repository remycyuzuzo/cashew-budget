const ledger = 'wallets|categories|transactions|objectives|budgets|category-limits|associated-titles|recurrences|scanner-drafts';
const routes = [
  [/^\/api\/auth\/(sign-in\/email|sign-out|revoke-other-sessions)$/, ['POST']],
  [/^\/api\/v1\/(me|bootstrap|changes)$/, ['GET']],
  [new RegExp(`^/api/v1/(${ledger})$`), ['GET','POST']],
  // Cashew's own repeated entries carry colons in their IDs.
  [new RegExp(`^/api/v1/(${ledger})/([A-Za-z0-9_:-]|%3A){1,128}$`), ['GET','PATCH','DELETE']],
  [/^\/api\/v1\/(batch|corrections|transfers)$/, ['POST']],
  [/^\/api\/v1\/transfers\/[0-9a-f-]{36}$/, ['PATCH','DELETE']],
  [/^\/api\/v1\/settings$/, ['GET']],
  [/^\/api\/v1\/imports$/, ['POST']],
  [/^\/api\/v1\/imports\/[0-9a-f-]{36}$/, ['GET','DELETE']],
  [/^\/api\/v1\/imports\/[0-9a-f-]{36}\/(rows|exclude|validate|activate)$/, ['POST']],
  [/^\/api\/v1\/settings\/[a-z_]{1,64}$/, ['PUT']],
  [/^\/api\/v1\/devices$/, ['GET','POST']],
  [/^\/api\/v1\/devices\/[0-9a-f-]{36}$/, ['DELETE']],
  [/^\/api\/v1\/receipts(\/[0-9a-f-]{36})?$/, ['GET']],
  [/^\/api\/v1\/receipts\/[0-9a-f-]{36}\/review$/, ['POST']],
  [/^\/api\/v1\/templates$/, ['GET','POST']],
  [/^\/api\/v1\/templates\/preview$/, ['POST']],
  [/^\/api\/v1\/templates\/[0-9a-f-]{36}$/, ['PATCH']],
  [/^\/api\/v1\/templates\/[0-9a-f-]{36}\/(versions|publish)$/, ['POST']],
  [/^\/api\/v1\/(rules|contacts)$/, ['GET','POST']],
  [/^\/api\/v1\/rules\/(order|simulate)$/, ['POST']],
  [/^\/api\/v1\/(rules|contacts)\/[0-9a-f-]{36}$/, ['PATCH','DELETE']],
];

function failure(status, error) {
  return Response.json({error}, {status, headers: {'Cache-Control':'private, no-store'}});
}

export async function handle(request, env, send = fetch) {
  const url = new URL(request.url);
  if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
  const rule = routes.find(([pattern]) => pattern.test(url.pathname));
  if (!rule) return failure(404, 'not_found');
  if (!rule[1].includes(request.method)) return failure(405, 'invalid_input');
  const origin = request.headers.get('Origin');
  if ((origin && origin !== url.origin) || (request.method !== 'GET' && origin !== url.origin)) {
    return failure(403, 'forbidden');
  }
  try {
    const upstream = new URL(env.API_ORIGIN);
    const local = ['127.0.0.1','localhost'].includes(upstream.hostname) &&
      ['127.0.0.1','localhost'].includes(url.hostname) && upstream.protocol === 'http:';
    if ((!local && upstream.protocol !== 'https:') || upstream.origin !== env.API_ORIGIN ||
        upstream.username || upstream.password || upstream.origin === url.origin) return failure(503,'unavailable');
    const headers = new Headers();
    for (const key of ['Origin','Content-Type','Accept','Cookie','X-Cashew-Account','Sec-Fetch-Site']) {
      if (request.headers.has(key)) headers.set(key, request.headers.get(key));
    }
    const response = await send(new URL(url.pathname + url.search, upstream), {
      method: request.method, headers, redirect: 'manual',
      body: request.method === 'GET' ? undefined : request.body,
      cache: 'no-store',
    });
    if (response.status >= 300 && response.status < 400) return failure(502,'unavailable');
    const out = new Headers({'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'});
    if (response.headers.has('Content-Type')) out.set('Content-Type',response.headers.get('Content-Type'));
    const cookies = response.headers.getSetCookie?.() ?? response.headers.getAll('Set-Cookie');
    for (const value of cookies) out.append('Set-Cookie',value);
    return new Response(response.body,{status:response.status, headers:out});
  } catch { return failure(503,'unavailable'); }
}

export default { fetch(request, env) { return handle(request,env); } };
