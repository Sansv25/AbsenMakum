import { NextResponse } from 'next/server';
import { resolveCronRequestClient } from '@/lib/neon/cron-client';
import { runPiketWaReminders } from '@/lib/data/piket-reminder';

export const dynamic = 'force-dynamic';

function resolveBaseUrl(req: Request): string {
  const url = new URL(req.url);
  const rawForwardedHost = req.headers.get('x-forwarded-host');
  const forwardedHost = rawForwardedHost ? rawForwardedHost.split(',')[0].trim() : null;
  if (forwardedHost && !forwardedHost.includes('localhost')) {
    return `https://${forwardedHost}`;
  }
  return process.env.NEXT_PUBLIC_SITE_URL || url.origin;
}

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
      baseUrl: resolveBaseUrl(req),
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
