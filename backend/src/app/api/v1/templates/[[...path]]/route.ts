import { ownerRoute } from '@/auth/owner-route';
import { authService, fail } from '@/auth/service';
import { requireConfig } from '@/config';
import { database } from '@/db/client';
import { createTemplateService, type TemplateService } from '@/payments/templates';
import { routeTemplates } from '@/payments/templates-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path?: string[] }> };

let templates: TemplateService | undefined;

async function dispatch(request: Request, context: Context) {
  const { path = [] } = await context.params;
  try {
    const service = templates ??= createTemplateService(database());
    return await ownerRoute(request,
      { origin: requireConfig().BETTER_AUTH_URL, identify: authService().identity },
      (owner, body) => routeTemplates(service, request.method, path, owner, body));
  } catch {
    return fail(503, 'unavailable');
  }
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH };
