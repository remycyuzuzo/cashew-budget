import { authService, fail } from '@/auth/service';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    return await authService().handle(request);
  } catch {
    return fail(503, 'unavailable');
  }
}
