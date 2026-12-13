import { ZodError } from 'zod';
import { authService, fail } from '@/auth/service';
import { database } from '@/db/client';
import { LedgerError, listRows, mutate, recordId, resources, type Resource } from '@/ledger/ledger';

export const runtime = 'nodejs';
type Context = { params: Promise<{ resource: string; id?: string[] }> };

async function dispatch(request: Request, context: Context) {
  try {
    const { resource, id = [] } = await context.params;
    if (!Object.hasOwn(resources, resource) || id.length > 1) return fail(404, 'not_found');
    const entity = resources[resource as Resource];
    const method = request.method;
    if (method !== 'GET' && request.headers.get('origin') !== process.env.BETTER_AUTH_URL) {
      return fail(403, 'forbidden');
    }
    const owner = await authService().identity(request.headers);
    if (!owner) return fail(401, 'unauthorized');
    const key = recordId.optional().parse(id[0]);
    const headers = { 'Cache-Control': 'no-store' };
    if (method === 'GET') {
      const rows = await listRows(database(), owner.id, entity, key);
      if (key && !rows.length) return fail(404, 'not_found');
      return Response.json(key ? rows[0] : rows, { headers });
    }
    if (method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') return fail(405, 'invalid_input');
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return fail(422, 'invalid_input');
    if (Number(request.headers.get('content-length')) > 16384) return fail(413, 'too_large');
    const body = await request.json().catch(() => null);
    const result = await mutate(database(), owner.id, entity, method, key, body);
    return Response.json(result, { status: method === 'POST' ? 201 : 200, headers });
  } catch (error) {
    if (error instanceof LedgerError) return fail(error.status, error.code);
    if (error instanceof ZodError) return fail(422, 'invalid_input');
    return fail(503, 'unavailable');
  }
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH, dispatch as DELETE };
