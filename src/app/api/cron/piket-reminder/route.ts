import { NextResponse } from 'next/server';
import { resolveCronRequestClient } from '@/lib/neon/cron-client';
import { runPiketWaReminders } from '@/lib/data/piket-reminder';
import { resolveOriginFromHeaders } from '@/lib/url';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const force = searchParams.get('force') === '1' || searchParams.get('force') === 'true';

    const authResult = await resolveCronRequestClient(req);
    if (!authResult.ok) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }

    const result = await runPiketWaReminders(authResult.supabase, {
      force,
      baseUrl: resolveOriginFromHeaders(req.headers, req.url),
    });

    return NextResponse.json({
      ...result,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error running piket WA reminder cron';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
