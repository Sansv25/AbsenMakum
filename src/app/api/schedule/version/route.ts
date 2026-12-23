import { NextResponse } from 'next/server';
import { getBotGateStatus } from '@/lib/cloudflare/bot-gate-client';

export const dynamic = 'force-dynamic';

/**
 * Endpoint super ringan (0 query Neon) untuk mengecek versi jadwal dari Cloudflare Durable Object.
 */
export async function GET() {
  const gate = await getBotGateStatus();
  if (!gate) {
    return NextResponse.json({
      scheduleVersion: null,
      fallback: true,
    });
  }

  return NextResponse.json({
    scheduleVersion: gate.workState?.scheduleVersion ?? 1,
    fallback: false,
  });
}
