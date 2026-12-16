import { handleCallback } from '@vercel/queue';
import { z } from 'zod';
import { payments } from '@/payments/runtime';

export const runtime = 'nodejs';

const body = z.strictObject({ receipt_id: z.uuid() });
class RetryLater extends Error {
  constructor(readonly afterSeconds: number) { super('Processing will be retried'); }
}

// The queue trigger in vercel.json makes this route unreachable from the public
// internet. It also accepts only an ID for a job that is already stored and due.
const callback = handleCallback(async message => {
  const parsed = body.safeParse(message);
  if (!parsed.success) return;
  const result = await payments().jobs.run(parsed.data.receipt_id);
  if (result && typeof result === 'object') throw new RetryLater(result.retryAfter);
}, {
  retry: error => error instanceof RetryLater ? { afterSeconds: error.afterSeconds } : undefined,
});

export function POST(request: Request) {
  return callback(request);
}
