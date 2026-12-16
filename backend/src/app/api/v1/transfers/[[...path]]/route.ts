import { ok } from '@/auth/owner-route';
import { database } from '@/db/client';
import { mutateAll } from '@/ledger/commands';
import { ledgerRoute } from '@/ledger/route';

export const runtime = 'nodejs';

const dispatch = ledgerRoute((owner, method, [id, ...rest], body) => {
  if (rest.length || (method !== 'POST' && method !== 'PATCH' && method !== 'DELETE')) return null;
  return mutateAll(database(), owner, 'transfer', method, id, body)
    .then(changes => ok({ changes }, method === 'POST' ? 201 : 200));
});

export { dispatch as POST, dispatch as PATCH, dispatch as DELETE };
