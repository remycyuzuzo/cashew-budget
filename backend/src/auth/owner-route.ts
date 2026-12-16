import { ZodError } from 'zod';
import { LedgerError } from '../ledger/ledger';
import { fail, type AuthService } from './service';

const maxBytes = 32_768;

// Shared checks for session-only JSON routes: origin, identity, size and safe
// errors. A handler returns null when no route matches.
export async function ownerRoute(
  request: Request, dependencies: { origin: string; identify: AuthService['identity'] },
  handler: (owner: string, body: unknown) => Promise<Response | null> | null,
) {
  try {
    const write = request.method !== 'GET';
    if (write && request.headers.get('origin') !== dependencies.origin) return fail(403, 'forbidden');
    const owner = await dependencies.identify(request.headers);
    if (!owner) return fail(401, 'unauthorized');
    let body: unknown;
    if (write) {
      if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
        return fail(422, 'invalid_input');
      }
      if (Number(request.headers.get('content-length')) > maxBytes) return fail(413, 'too_large');
      const text = await request.text();
      if (Buffer.byteLength(text) > maxBytes) return fail(413, 'too_large');
      try { body = JSON.parse(text); } catch { return fail(422, 'invalid_input'); }
    }
    return await handler(owner.id, body) ?? fail(404, 'not_found');
  } catch (error) {
    if (error instanceof LedgerError) return fail(error.status, error.code);
    if (error instanceof ZodError) return fail(422, 'invalid_input');
    return fail(503, 'unavailable');
  }
}

export const ok = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
