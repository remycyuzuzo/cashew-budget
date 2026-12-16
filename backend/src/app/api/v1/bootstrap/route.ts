import { authService, fail } from '@/auth/service';
import { database } from '@/db/client';
import { refreshDue } from '@/ledger/recurring';
import { bootstrap } from '@/ledger/sync';
import { reconcile } from '@/payments/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const owner = await authService().identity(request.headers);
    if (!owner) return fail(401, 'unauthorized');
    await reconcile(owner.id);
    await refreshDue(database(), owner.id);
    const snapshot = await bootstrap(database(), owner.id);
    return Response.json(snapshot, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return fail(503, 'unavailable');
  }
}
