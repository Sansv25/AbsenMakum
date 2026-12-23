import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { notifyWaGroupTicketOutcome } from '@/lib/ticketing/wa-group-ticket';
import { wakeBotGate } from '@/lib/cloudflare/bot-gate-client';

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: ticketId } = await context.params;

    if (!ticketId) {
      return NextResponse.json({ error: 'ID tiket wajib disertakan.' }, { status: 400 });
    }

    const supabase = await createClient();

    const { data: updatedTicket, error: updateError } = await supabase
      .from('tickets')
      .update({
        status: 'closed',
        updated_at: new Date().toISOString(),
      })
      .eq('id', ticketId)
      .select('id, customer_id, name, status, ticket_number, runner_id, runner_ig_id, is_forwarded_to_user')
      .maybeSingle();

    if (updateError) {
      throw new Error(updateError.message);
    }

    if (updatedTicket) {
      await notifyWaGroupTicketOutcome(supabase, updatedTicket).catch(() => null);
    }

    await wakeBotGate({ bumpWork: true, reason: 'ticket_closed' }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'Tiket berhasil diselesaikan / ditutup.',
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal menutup tiket';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
