import { ok } from '@/auth/owner-route';
import { database } from '@/db/client';
import { mutateBatch } from '@/ledger/commands';
import { ledgerRoute } from '@/ledger/route';

export const runtime = 'nodejs';

export const POST = ledgerRoute((owner, _method, _path, body) =>
  mutateBatch(database(), owner, body).then(changes => ok({ changes })));
