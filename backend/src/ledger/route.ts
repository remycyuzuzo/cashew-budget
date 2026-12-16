import { ownerRoute } from '../auth/owner-route';
import { authService, fail } from '../auth/service';
import { requireConfig } from '../config';

type Handler = (owner: string, method: string, path: string[], body: unknown) => Promise<Response> | null;

// Wraps a ledger endpoint in the shared session, origin, size and error checks.
export const ledgerRoute = (handler: Handler) =>
  async (request: Request, context: { params: Promise<{ path?: string[] }> }) => {
    // Routes without a path segment get no params at run time.
    const path = (await context.params)?.path ?? [];
    try {
      return await ownerRoute(request,
        { origin: requireConfig().BETTER_AUTH_URL, identify: authService().identity },
        (owner, body) => handler(owner, request.method, path, body));
    } catch {
      return fail(503, 'unavailable');
    }
  };
