import { ok } from '@/auth/owner-route';
import { database } from '@/db/client';
import {
  activateImport, cancelImport, excludeRows, getImport, stageRows, startImport, validateImport,
} from '@/ledger/import';
import { ledgerRoute } from '@/ledger/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const steps = { rows: stageRows, exclude: excludeRows, validate: validateImport, activate: activateImport };

const dispatch = ledgerRoute((owner, method, [id, step, ...rest], body) => {
  if (rest.length) return null;
  if (id === undefined) return method === 'POST' ? startImport(database(), owner, body).then(batch => ok(batch, 201)) : null;
  if (step === undefined) {
    if (method === 'GET') return getImport(database(), owner, id).then(batch => ok(batch));
    if (method === 'DELETE') return cancelImport(database(), owner, id).then(() => ok({ success: true }));
    return null;
  }
  if (method !== 'POST' || !Object.hasOwn(steps, step)) return null;
  return steps[step as keyof typeof steps](database(), owner, id, body).then(batch => ok(batch));
});

export { dispatch as GET, dispatch as POST, dispatch as DELETE };
