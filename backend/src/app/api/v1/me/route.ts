import { authService, fail } from '@/auth/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const identity = await authService().identity(request.headers);
    if (!identity) return fail(401, 'unauthorized');
    return Response.json(identity, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return fail(503, 'unavailable');
  }
}
