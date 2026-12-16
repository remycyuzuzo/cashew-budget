import { authService, fail } from '@/auth/service';
import { payments } from '@/payments/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const owner = await authService().identity(request.headers);
    if (!owner) return fail(401, 'unauthorized');
    return Response.json(await payments().jobs.unresolved(owner.id),
      { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return fail(503, 'unavailable');
  }
}
