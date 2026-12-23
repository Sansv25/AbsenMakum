import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getWaGroupTicketSourceKey, notifyWaGroupTicketOutcome } from '@/lib/ticketing/wa-group-ticket';
import { removeTicketStorageImagesByTicketIds } from '@/lib/ticketing/cleanup';
import { canMarkTicketForwarded, isTicketDeleteLocked } from '@/lib/ticketing/guardrails';
import { wakeBotGate } from '@/lib/cloudflare/bot-gate-client';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: ticketId } = await context.params;
    if (!ticketId) {
      return NextResponse.json({ error: 'ID tiket wajib disertakan.' }, { status: 400 });
    }

    const body = await request.json();
    const supabase = await createClient();

    const allowedFields = [
      'customer_id',
      'pln_id',
      'phone',
      'alt_phone',
      'name',
      'address',
      'email',
      'regional',
      'office',
      'complaint',
      'status',
      'mode',
      'ticket_number',
      'is_forwarded_to_user',
      'forwarded_at',
    ];

    const updatePayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    for (const key of allowedFields) {
      if (key in body) {
        updatePayload[key] = body[key] === '' ? null : body[key];
      }
    }

    if ('is_forwarded_to_user' in body) {
      const forwarded = Boolean(body.is_forwarded_to_user);
      if (forwarded) {
        const { data: existingTicket } = await supabase
          .from('tickets')
          .select('status, ticket_number, is_forwarded_to_user')
          .eq('id', ticketId)
          .maybeSingle();

        const candidate = {
          status:
            typeof updatePayload.status === 'string'
              ? updatePayload.status
              : existingTicket?.status ?? null,
          ticket_number:
            'ticket_number' in updatePayload
              ? (updatePayload.ticket_number as string | null)
              : existingTicket?.ticket_number ?? null,
          is_forwarded_to_user: existingTicket?.is_forwarded_to_user ?? false,
        };

        if (!canMarkTicketForwarded(candidate, true)) {
          return NextResponse.json(
            {
              error:
                'Tiket belum memiliki nomor tiket/hasil atau belum berstatus Selesai, sehingga belum dapat ditandai Sudah Forward User.',
            },
            { status: 400 }
          );
        }
      }
      updatePayload.is_forwarded_to_user = forwarded;
      updatePayload.forwarded_at = forwarded
        ? (typeof body.forwarded_at === 'string' && body.forwarded_at ? body.forwarded_at : new Date().toISOString())
        : null;
    }

    // Tangani otomatis timestamp jika status diubah
    if (updatePayload.status === 'ticket_issued') {
      updatePayload.ticket_issued_at = new Date().toISOString();
    }

    let { data: updatedTicket, error: updateError } = await supabase
      .from('tickets')
      .update(updatePayload)
      .eq('id', ticketId)
      .select('*')
      .single();

    // Fallback jika database Supabase belum memiliki kolom alt_phone
    if (updateError && updateError.message?.includes('alt_phone')) {
      const fallbackPayload: Record<string, unknown> = { ...updatePayload };
      delete fallbackPayload.alt_phone;

      // Jika ada isi alt_phone dan complaint juga diedit, selipkan ke complaint jika belum ada
      if (updatePayload.alt_phone && typeof updatePayload.complaint === 'string') {
        const altStr = String(updatePayload.alt_phone).trim();
        if (altStr && !updatePayload.complaint.includes(altStr)) {
          fallbackPayload.complaint = `${updatePayload.complaint}\n\nCP Alt: ${altStr}`;
        }
      }

      const retry = await supabase
        .from('tickets')
        .update(fallbackPayload)
        .eq('id', ticketId)
        .select('*')
        .single();

      updatedTicket = retry.data;
      updateError = retry.error;
    }

    if (updateError) {
      throw new Error(updateError.message);
    }

    if (updatedTicket && updatePayload.status === 'queued') {
      await wakeBotGate({ reason: 'ticket_status_queued' }).catch(() => {});
    } else if (updatedTicket) {
      await wakeBotGate({ bumpWork: true, reason: 'ticket_updated' }).catch(() => {});
    }

    if (updatedTicket && ('status' in body || 'ticket_number' in body)) {
      const notifyRes = await notifyWaGroupTicketOutcome(supabase, updatedTicket).catch(() => null);
      if (notifyRes?.forwardedToUser) {
        updatedTicket = {
          ...updatedTicket,
          is_forwarded_to_user: true,
          forwarded_at: notifyRes.forwardedAt ?? new Date().toISOString(),
        };
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Data tiket berhasil diperbarui!',
      ticket: updatedTicket,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui tiket';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: ticketId } = await context.params;
    if (!ticketId) {
      return NextResponse.json({ error: 'ID tiket wajib disertakan.' }, { status: 400 });
    }

    const supabase = await createClient();

    const { data: existingTicket } = await supabase
      .from('tickets')
      .select('id, status')
      .eq('id', ticketId)
      .maybeSingle();

    if (existingTicket && isTicketDeleteLocked(existingTicket.status)) {
      return NextResponse.json(
        {
          error:
            'Tiket sedang diproses bot/CS dan tidak dapat dihapus agar percakapan IG tidak terputus.',
        },
        { status: 409 }
      );
    }

    // 1. Hapus file gambar tiket di storage terlebih dahulu lalu hapus tiket (cascade menghapus ticket_messages dan ticket_images)
    await removeTicketStorageImagesByTicketIds([ticketId], supabase);
    const { error: deleteError } = await supabase
      .from('tickets')
      .delete()
      .eq('id', ticketId);

    if (deleteError) {
      throw new Error(deleteError.message);
    }

    await wakeBotGate({ bumpWork: true, reason: 'ticket_deleted' }).catch(() => {});

    // 2. Bersihkan ID tiket dari queue_order di ticketing_settings jika ada
    try {
      const { data: queueSetting } = await supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', 'queue_order')
        .maybeSingle();

      if (queueSetting && Array.isArray(queueSetting.value)) {
        const newQueue = queueSetting.value.filter((tid: string) => tid !== ticketId);
        await supabase
          .from('ticketing_settings')
          .upsert({
            key: 'queue_order',
            value: newQueue,
            updated_at: new Date().toISOString(),
          });
      }
      await supabase
        .from('ticketing_settings')
        .delete()
        .eq('key', getWaGroupTicketSourceKey(ticketId));
    } catch {}

    return NextResponse.json({
      success: true,
      message: 'Tiket berhasil dihapus secara permanen.',
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal menghapus tiket';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
