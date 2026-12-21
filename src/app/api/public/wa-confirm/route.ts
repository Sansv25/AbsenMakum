import { NextRequest, NextResponse } from 'next/server';
import { createNeonSqlCronClient } from '@/lib/neon/cron-client';
import { verifyWaPendingConfirmToken } from '@/lib/media/evidence-store';
import {
  getPiketWaReminderSettings,
  sendFonnteWhatsApp,
} from '@/lib/data/piket-reminder';
import {
  processWaGroupTicketWebhook,
  type PendingWaGroupFormRecord,
} from '@/lib/ticketing/wa-group-ticket';
import { getTicketCategoryMeta } from '@/lib/ticketing/format';
import { resolveOriginFromHeaders } from '@/lib/url';

export const dynamic = 'force-dynamic';

function getDbClient() {
  const dbUrl = (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || '').trim();
  return dbUrl ? createNeonSqlCronClient(dbUrl) : null;
}

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const g = sp.get('g');
    const c = sp.get('c');
    const exp = sp.get('exp');
    const sig = sp.get('sig');

    const valid = await verifyWaPendingConfirmToken(g, c, exp, sig);
    if (!valid || !g || !c) {
      return NextResponse.json(
        { error: 'Link konfirmasi tidak valid atau sudah kedaluwarsa.' },
        { status: 401 }
      );
    }

    const db = getDbClient();
    if (!db) {
      return NextResponse.json({ error: 'Konfigurasi database tidak tersedia.' }, { status: 500 });
    }

    const pendingKey = `wa_group_pending_${g}_${c}`;
    const { data: row } = await db
      .from('ticketing_settings')
      .select('value')
      .eq('key', pendingKey)
      .maybeSingle();

    const pending = (row?.value && typeof row.value === 'object' ? row.value : null) as
      | PendingWaGroupFormRecord
      | null;

    if (!pending || !pending.payload || Number(pending.expiresAt || 0) <= Date.now()) {
      return NextResponse.json({
        status: 'expired_or_processed',
      });
    }

    const categoryMeta = getTicketCategoryMeta(pending.category);
    return NextResponse.json({
      status: 'pending',
      pending: {
        customerId: pending.customerId,
        name: pending.payload.name || '-',
        categoryLabel: categoryMeta.label,
        recentDate: pending.recentSummary?.createdAt || null,
        recentStatus: pending.recentSummary?.statusLabel || null,
        recentTicketNumber: pending.recentSummary?.ticketNumber || null,
        expiresAt: pending.expiresAt,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal memuat konfirmasi tiket.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const g = sp.get('g');
    const c = sp.get('c');
    const exp = sp.get('exp');
    const sig = sp.get('sig');

    const valid = await verifyWaPendingConfirmToken(g, c, exp, sig);
    if (!valid || !g || !c) {
      return NextResponse.json(
        { error: 'Link konfirmasi tidak valid atau sudah kedaluwarsa.' },
        { status: 401 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as { action?: unknown };
    const action = body?.action === 'cancel' ? 'cancel' : body?.action === 'confirm' ? 'confirm' : null;
    if (!action) {
      return NextResponse.json({ error: 'Aksi tidak valid.' }, { status: 400 });
    }

    const db = getDbClient();
    if (!db) {
      return NextResponse.json({ error: 'Konfigurasi database tidak tersedia.' }, { status: 500 });
    }

    const pendingKey = `wa_group_pending_${g}_${c}`;
    const { data: row } = await db
      .from('ticketing_settings')
      .select('value')
      .eq('key', pendingKey)
      .maybeSingle();

    const pending = (row?.value && typeof row.value === 'object' ? row.value : null) as
      | PendingWaGroupFormRecord
      | null;

    if (!pending || !pending.payload || Number(pending.expiresAt || 0) <= Date.now()) {
      return NextResponse.json(
        { error: 'Formulir ini sudah diproses sebelumnya atau kedaluwarsa.' },
        { status: 409 }
      );
    }

    const settings = await getPiketWaReminderSettings(db);
    const effectiveToken = settings.fonnteToken || (process.env.FONNTE_TOKEN || '').trim();

    if (action === 'cancel') {
      await db
        .from('ticketing_settings')
        .delete()
        .eq('key', pendingKey)
        .then(() => undefined, () => undefined);

      if (effectiveToken && pending.groupJid) {
        await sendFonnteWhatsApp({
          token: effectiveToken,
          target: pending.groupJid,
          message: `❌ Pembuatan tiket baru untuk *${pending.payload.name}* (\`${c}\`) dibatalkan.`,
          inboxid: pending.inboxId,
        });
      }

      return NextResponse.json({
        ok: true,
        status: 'canceled',
        name: pending.payload.name,
        customerId: c,
      });
    }

    if (!pending.groupJid) {
      return NextResponse.json(
        { error: 'Metadata grup WA tidak lengkap; silakan balas "lanjut" di grup WA.' },
        { status: 400 }
      );
    }

    const publicOrigin = resolveOriginFromHeaders(request.headers, request.url);
    const procRes = await processWaGroupTicketWebhook({
      supabase: db,
      fonnteToken: effectiveToken,
      botSenderPhone: settings.senderPhone,
      groupJid: pending.groupJid,
      participantPhone: pending.participantPhone,
      senderName: pending.senderName,
      message: `lanjut ${c}`,
      inboxId: pending.inboxId,
      publicBaseUrl: publicOrigin,
    });

    if (procRes.reason === 'active_ticket_exists') {
      return NextResponse.json(
        {
          error: 'Pelanggan ini sudah memiliki tiket aktif yang sedang antre/diproses.',
          ticketId: procRes.ticketId,
        },
        { status: 409 }
      );
    }

    if (!procRes.handled || !procRes.ticketId) {
      return NextResponse.json(
        { error: 'Gagal memproses pembuatan tiket lanjutan.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      status: 'confirmed',
      ticketId: procRes.ticketId,
      photoUploadUrl: procRes.photoUploadUrl || null,
      name: pending.payload.name,
      customerId: c,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal memproses konfirmasi tiket.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
