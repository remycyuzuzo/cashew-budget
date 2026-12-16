import { ok } from '@/auth/owner-route';
import { database } from '@/db/client';
import { ledgerRoute } from '@/ledger/route';
import { listSettings, setSetting } from '@/ledger/settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const dispatch = ledgerRoute((owner, method, path, body) => {
  if (method === 'GET' && !path.length) return listSettings(database(), owner).then(rows => ok(rows));
  if (method === 'PUT' && path.length === 1) return setSetting(database(), owner, path[0], body).then(change => ok(change));
  return null;
});

export { dispatch as GET, dispatch as PUT };
