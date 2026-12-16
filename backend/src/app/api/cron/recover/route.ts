import { recoverDaily } from '@/payments/cron-route';
import { payments } from '@/payments/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return recoverDaily(request, process.env.CRON_SECRET, () => payments().jobs);
}
