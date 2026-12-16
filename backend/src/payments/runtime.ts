import { send } from '@vercel/queue';
import { requireSmsKeys, smsConfigured } from '../config';
import { database } from '../db/client';
import { createInbox, createInboxCipher } from './inbox';
import { createJobs } from './jobs';
import { createProcessor } from './process';

// Keep in step with the trigger in vercel.json.
const topic = 'sms-receipts';

function create() {
  const db = database();
  const cipher = createInboxCipher(requireSmsKeys());
  return {
    inbox: createInbox(db, cipher),
    jobs: createJobs(db, createProcessor(db, cipher),
      receiptId => send(topic, { receipt_id: receiptId }, { idempotencyKey: receiptId })),
  };
}

let instance: ReturnType<typeof create> | undefined;
export const payments = () => instance ??= create();

// Opening or refreshing the budget catches up a few missed jobs first. A
// problem here must never stop the owner from reading the ledger.
export async function reconcile(owner: string) {
  if (!smsConfigured()) return;
  try {
    await payments().jobs.recover({ owner, limit: 5 });
  } catch {
    console.error('SMS job recovery failed');
  }
}
