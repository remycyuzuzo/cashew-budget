import { ownerRoute } from '@/auth/owner-route';
import { authService, fail } from '@/auth/service';
import { requireConfig } from '@/config';
import { routeReceipts } from '@/payments/review';
import { payments } from '@/payments/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path?: string[] }> };

async function dispatch(request: Request, context: Context) {
  const { path = [] } = await context.params;
  try {
    const { review } = payments();
    return await ownerRoute(request,
      { origin: requireConfig().BETTER_AUTH_URL, identify: authService().identity },
      (owner, body) => routeReceipts(review, request.method, path, owner, body));
  } catch {
    return fail(503, 'unavailable');
  }
}

export { dispatch as GET, dispatch as POST };
