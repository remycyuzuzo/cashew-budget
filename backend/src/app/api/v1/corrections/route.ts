import { ok } from '@/auth/owner-route';
import { database } from '@/db/client';
import { ledgerRoute } from '@/ledger/route';
import { correctBalance } from '@/ledger/transfers';

export const runtime = 'nodejs';

export const POST = ledgerRoute((owner, _method, _path, body) =>
  correctBalance(database(), owner, body).then(changes => ok({ changes }, 201)));
