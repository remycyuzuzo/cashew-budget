import { authService, fail } from '@/auth/service';
import { database } from '@/db/client';
import { LedgerError } from '@/ledger/ledger';
import { refreshDue } from '@/ledger/recurring';
import { changesAfter } from '@/ledger/sync';
import { reconcile } from '@/payments/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const owner = await authService().identity(request.headers);
    if (!owner) return fail(401, 'unauthorized');
    const query = new URL(request.url).searchParams;
    const limit = query.get('limit') ?? '100';
    if (!/^[1-9]\d{0,2}$/.test(limit)) return fail(422, 'invalid_input');
    await reconcile(owner.id);
    await refreshDue(database(), owner.id);
    const page = await changesAfter(database(), owner.id, query.get('after') ?? '', Number(limit));
    return Response.json(page, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof LedgerError) return fail(error.status, error.code);
    return fail(503, 'unavailable');
  }
}
