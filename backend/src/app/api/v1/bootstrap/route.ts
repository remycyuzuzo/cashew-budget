import { authService, fail } from '@/auth/service';
import { database } from '@/db/client';
import { bootstrap } from '@/ledger/sync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const owner = await authService().identity(request.headers);
    if (!owner) return fail(401, 'unauthorized');
    const snapshot = await bootstrap(database(), owner.id);
    return Response.json(snapshot, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return fail(503, 'unavailable');
  }
}
