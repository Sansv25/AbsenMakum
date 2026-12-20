import { NextRequest, NextResponse } from 'next/server';
import { createClient as createDirectClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { verifyNeonBearerJwt } from '@/lib/neon/cron-client';
import { withNeonDataApi } from '@/lib/neon/data-client';
import { createServerMediaBucketHandlers } from '@/lib/media/server-storage';
import { notifyWaGroupTicketOutcome } from '@/lib/ticketing/wa-group-ticket';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: ticketId } = await context.params;
    if (!ticketId) {
      return NextResponse.json({ error: 'ID tiket wajib disertakan.' }, { status: 400 });
    }

    const authHeader = request.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ')
      ? authHeader.replace(/^Bearer\s+/i, '').trim()
      : null;

    let supabase;
    if (bearerToken) {
      const claims = await verifyNeonBearerJwt(bearerToken);
      if (!claims) {
        return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
      }
      supabase = withNeonDataApi(
        createDirectClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          { global: { headers: { Authorization: `Bearer ${bearerToken}` } } }
        ),
        bearerToken,
        (fallbackBucket, bucket) => createServerMediaBucketHandlers(fallbackBucket, bucket)
      );
    } else {
      supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
      }
    }

    const { data: ticket, error: ticketError } = await supabase
      .from('tickets')
      .select('id, customer_id, name, status, ticket_number, runner_id, runner_ig_id, is_forwarded_to_user')
      .eq('id', ticketId)
      .maybeSingle();

    if (ticketError || !ticket) {
      return NextResponse.json(
        { error: ticketError?.message || 'Tiket tidak ditemukan.' },
        { status: 404 }
      );
    }

    let escalationReason: string | null = null;
    try {
      const body = (await request.json().catch(() => null)) as { reason?: unknown } | null;
      if (body && typeof body.reason === 'string' && body.reason.trim()) {
        escalationReason = body.reason.trim().slice(0, 300);
      }
    } catch {}

    const result = await notifyWaGroupTicketOutcome(supabase, ticket, {
      escalationReason,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal mengirim balasan WA';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
