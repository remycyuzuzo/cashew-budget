import { createDeviceService } from '@/auth/devices';
import { fail } from '@/auth/service';
import { requireConfig, requireSmsKeys } from '@/config';
import { database } from '@/db/client';
import { createInbox, createInboxCipher } from '@/payments/inbox';
import { createSmsHandler } from '@/payments/sms-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

let handler: ReturnType<typeof createSmsHandler> | undefined;

export async function POST(request: Request) {
  try {
    handler ??= createSmsHandler({
      devices: createDeviceService(database(), requireConfig().BETTER_AUTH_SECRET),
      inbox: createInbox(database(), createInboxCipher(requireSmsKeys())),
    });
  } catch {
    return fail(503, 'unavailable');
  }
  return handler(request);
}
