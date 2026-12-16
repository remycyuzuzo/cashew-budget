import { after } from 'next/server';
import { createDeviceService } from '@/auth/devices';
import { fail } from '@/auth/service';
import { requireConfig } from '@/config';
import { database } from '@/db/client';
import { payments } from '@/payments/runtime';
import { createSmsHandler } from '@/payments/sms-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

let handler: ReturnType<typeof createSmsHandler> | undefined;

export async function POST(request: Request) {
  try {
    const { inbox, jobs } = payments();
    handler ??= createSmsHandler({
      devices: createDeviceService(database(), requireConfig().BETTER_AUTH_SECRET),
      inbox,
      dispatch: receiptId => after(() => jobs.dispatch(receiptId)),
    });
  } catch {
    return fail(503, 'unavailable');
  }
  return handler(request);
}
