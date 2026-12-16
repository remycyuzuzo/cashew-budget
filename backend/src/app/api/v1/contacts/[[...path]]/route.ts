import { ownerRoute } from '@/auth/owner-route';
import { authService, fail } from '@/auth/service';
import { requireConfig } from '@/config';
import { database } from '@/db/client';
import { createRuleService, routeRules, type RuleService } from '@/payments/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path?: string[] }> };

let rules: RuleService | undefined;

async function dispatch(request: Request, context: Context) {
  const { path = [] } = await context.params;
  try {
    const service = rules ??= createRuleService(database());
    return await ownerRoute(request,
      { origin: requireConfig().BETTER_AUTH_URL, identify: authService().identity },
      (owner, body) => routeRules(service, 'contacts', request.method, path, owner, body));
  } catch {
    return fail(503, 'unavailable');
  }
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH, dispatch as DELETE };
