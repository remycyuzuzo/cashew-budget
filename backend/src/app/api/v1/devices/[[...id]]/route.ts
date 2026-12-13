import { authService } from '@/auth/service';
import { createDeviceHandler } from '@/auth/device-route';
import { createDeviceService } from '@/auth/devices';
import { requireConfig } from '@/config';
import { database } from '@/db/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id?: string[] }> };

let handler: ReturnType<typeof createDeviceHandler> | undefined;
function deviceHandler() {
  if (handler) return handler;
  const config = requireConfig();
  return handler = createDeviceHandler({
    origin: config.BETTER_AUTH_URL,
    identify: authService().identity,
    devices: createDeviceService(database(), config.BETTER_AUTH_SECRET),
  });
}

async function dispatch(request: Request, context: Context) {
  const { id = [] } = await context.params;
  return deviceHandler()(request, id);
}

export { dispatch as GET, dispatch as POST, dispatch as DELETE };
