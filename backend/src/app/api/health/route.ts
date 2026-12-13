export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Liveness must work without opening a database or loading identity services.
export function GET() {
  return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
}
