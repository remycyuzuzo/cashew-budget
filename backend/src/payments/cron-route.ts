import { createHash, timingSafeEqual } from 'node:crypto';
import { fail } from '../auth/service';
import type { Jobs } from './jobs';

const digest = (value: string) => createHash('sha256').update(value).digest();

export async function recoverDaily(
  request: Request, secret: string | undefined, jobs: () => Pick<Jobs, 'recover' | 'purgeExpired'>,
) {
  if (!secret || secret.length < 32) return fail(503, 'unavailable');
  const supplied = request.headers.get('authorization') ?? '';
  if (!timingSafeEqual(digest(supplied), digest(`Bearer ${secret}`))) return fail(401, 'unauthorized');
  try {
    const { recover, purgeExpired } = jobs();
    return Response.json({ recovered: await recover({ limit: 100 }), purged: await purgeExpired() },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return fail(503, 'unavailable');
  }
}
