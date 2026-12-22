import { NextRequest, NextResponse } from 'next/server';
import { verifyNeonBearerJwt } from '@/lib/neon/cron-client';
import { getServerNeonSession } from '@/lib/auth/server';
import { callBotGateDO, getBotGateStatus } from '@/lib/cloudflare/bot-gate-client';

export const dynamic = 'force-dynamic';

async function isAuthorizedRequest(request: NextRequest): Promise<boolean> {
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.replace(/^Bearer\s+/i, '').trim()
    : '';

  if (bearerToken) {
    const claims = await verifyNeonBearerJwt(bearerToken);
    if (claims?.sub) return true;
  }

  try {
    const { user } = await getServerNeonSession();
    return Boolean(user);
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  if (!(await isAuthorizedRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const gate = await getBotGateStatus();
  if (!gate) {
    return NextResponse.json({
      ok: true,
      gateAvailable: false,
      online: false,
      online_count: 0,
      workers: [],
    });
  }

  return NextResponse.json({ ok: true, gateAvailable: true, ...gate });
}

export async function POST(request: NextRequest) {
  if (!(await isAuthorizedRequest(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
  }

  const action = String(body.action || 'poll');
  const allowedActions = new Set([
    'poll',
    'heartbeat',
    'mark_idle',
    'mark_offline',
    'wake',
    'mark_recap_done',
  ]);
  if (!allowedActions.has(action)) {
    return NextResponse.json({ error: 'Aksi bot-gate tidak dikenali.' }, { status: 400 });
  }

  const result = await callBotGateDO({ ...body, action });
  if (!result) {
    return NextResponse.json({
      ok: true,
      gateAvailable: false,
      shouldCheckNeon: true,
    });
  }

  return NextResponse.json({
    gateAvailable: true,
    ...result,
  });
}
