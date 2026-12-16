import { ZodError } from 'zod';
import { fail } from './service';
import { DeviceError, type DeviceService } from './devices';

export type DeviceRouteDependencies = {
  origin: string;
  identify(headers: Headers, fresh?: boolean): Promise<{ id: string } | null>;
  devices: DeviceService;
};

export function createDeviceHandler(dependencies: DeviceRouteDependencies) {
  return async function handle(request: Request, id: string[] = []) {
    try {
      if (id.length > 1) return fail(404, 'not_found');
      const method = request.method;
      if (!['GET', 'POST', 'DELETE'].includes(method)) return fail(405, 'invalid_input');
      if (method !== 'GET' && request.headers.get('origin') !== dependencies.origin) {
        return fail(403, 'forbidden');
      }
      const owner = await dependencies.identify(request.headers, method === 'POST');
      if (!owner) return fail(401, 'unauthorized');
      const headers = { 'Cache-Control': 'no-store' };
      if (method === 'GET') {
        if (id.length) return fail(404, 'not_found');
        return Response.json(await dependencies.devices.list(owner.id), { headers });
      }
      if (method === 'POST') {
        if (id.length) return fail(404, 'not_found');
        if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
          return fail(422, 'invalid_input');
        }
        if (Number(request.headers.get('content-length')) > 4096) return fail(413, 'too_large');
        const body = await request.json().catch(() => null);
        // The browser reaches this API through a proxy, so only the API itself
        // knows the address the phone must post to.
        const submitUrl = new URL('/api/v1/sms', request.url).href;
        return Response.json({ ...await dependencies.devices.issue(owner.id, body), submit_url: submitUrl },
          { status: 201, headers });
      }
      if (id.length !== 1) return fail(404, 'not_found');
      return Response.json(await dependencies.devices.revoke(owner.id, id[0]), { headers });
    } catch (error) {
      if (error instanceof DeviceError) return fail(error.status, error.code);
      if (error instanceof ZodError) return fail(422, 'invalid_input');
      return fail(503, 'unavailable');
    }
  };
}
