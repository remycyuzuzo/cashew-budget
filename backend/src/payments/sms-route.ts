import { ZodError } from 'zod';
import type { DeviceService } from '../auth/devices';
import { fail } from '../auth/service';
import { IntakeError, type Inbox } from './inbox';

const maxBytes = 16_384;

export function createSmsHandler({ devices, inbox, dispatch }: {
  devices: Pick<DeviceService, 'authorize'>; inbox: Inbox;
  // Runs after the commit. A failed publish is recovered from the pending job.
  dispatch: (receiptId: string) => void;
}) {
  return async function handle(request: Request) {
    try {
      const device = await devices.authorize(request.headers);
      if (!device) return fail(401, 'unauthorized');
      if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
        return fail(422, 'invalid_input');
      }
      if (Number(request.headers.get('content-length')) > maxBytes) return fail(413, 'too_large');
      const text = await request.text();
      if (Buffer.byteLength(text) > maxBytes) return fail(413, 'too_large');
      let body: unknown = null;
      try { body = JSON.parse(text); } catch { /* Rejected by the schema below. */ }
      const receipt = await inbox.accept(device, body);
      dispatch(receipt.receipt_id);
      return Response.json(receipt, { status: 202, headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      if (error instanceof IntakeError) return fail(error.status, error.code);
      if (error instanceof ZodError) return fail(422, 'invalid_input');
      return fail(503, 'unavailable');
    }
  };
}
