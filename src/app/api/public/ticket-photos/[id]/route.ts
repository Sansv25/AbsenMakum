import { NextRequest, NextResponse } from 'next/server';
import { createClient as createDirectClient } from '@supabase/supabase-js';
import { createNeonSqlCronClient } from '@/lib/neon/cron-client';
import {
  createSignedEvidenceUrl,
  sanitizeEvidencePath,
  saveEvidenceFileToNeon,
  toStoredMediaPath,
  verifyTicketPhotoUploadToken,
} from '@/lib/media/evidence-store';
import {
  getStatusLabel,
  getTicketCategory,
  getTicketCategoryMeta,
} from '@/lib/ticketing/format';
import { broadcastTicketChange } from '@/lib/ticketing/realtime';
import type { TicketStatus } from '@/lib/ticketing/types';

export const dynamic = 'force-dynamic';

const MAX_PHOTOS_PER_TICKET = 5;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const FALLBACK_SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';

function getDbClient() {
  const dbUrl = (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || '').trim();
  return dbUrl ? createNeonSqlCronClient(dbUrl) : null;
}

function isTicketUploadClosed(status?: string | null): boolean {
  return status === 'ticket_issued' || status === 'closed' || status === 'failed';
}

async function signTicketImageRows(
  rows: Array<{
    id: string;
    storage_path: string;
    mime?: string | null;
    size_bytes?: number | null;
    created_at?: string | null;
  }>
) {
  const signed = await Promise.all(
    rows.map(async (row) => {
      let signedUrl = '';
      try {
        signedUrl = await createSignedEvidenceUrl(row.storage_path, 3600, {
          relative: true,
          bucket: 'ticket-images',
        });
      } catch {
        signedUrl = '';
      }
      return {
        id: row.id,
        storage_path: row.storage_path,
        mime: row.mime || 'image/jpeg',
        size_bytes: Number(row.size_bytes || 0),
        created_at: row.created_at || null,
        signedUrl,
      };
    })
  );
  return signed;
}

async function notifyRealtimeTicketUpdate(ticketId: string) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) return;
  try {
    const client = createDirectClient(supabaseUrl, supabaseKey);
    await broadcastTicketChange(client, 'update', { ticketId });
  } catch {
    // Abaikan kegagalan broadcast realtime agar response upload tetap sukses
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: ticketId } = await context.params;
    const exp = request.nextUrl.searchParams.get('exp');
    const sig = request.nextUrl.searchParams.get('sig');

    const valid = await verifyTicketPhotoUploadToken(ticketId, exp, sig);
    if (!valid) {
      return NextResponse.json(
        { error: 'Link upload foto tidak valid atau sudah kedaluwarsa.' },
        { status: 401 }
      );
    }

    const db = getDbClient();
    if (!db) {
      return NextResponse.json({ error: 'Konfigurasi database tidak tersedia.' }, { status: 500 });
    }

    const { data: ticket, error: ticketErr } = await db
      .from('tickets')
      .select('id, name, customer_id, status, ticket_number, complaint, created_at')
      .eq('id', ticketId)
      .maybeSingle();

    if (ticketErr || !ticket) {
      return NextResponse.json({ error: 'Tiket tidak ditemukan.' }, { status: 404 });
    }

    const row = ticket as {
      id: string;
      name?: string | null;
      customer_id?: string | null;
      status?: string | null;
      ticket_number?: string | null;
      complaint?: string | null;
      created_at?: string | null;
    };

    const { data: imagesData, error: imgErr } = await db
      .from('ticket_images')
      .select('id, storage_path, mime, size_bytes, created_at')
      .eq('ticket_id', ticketId)
      .order('created_at', { ascending: true });

    if (imgErr) {
      return NextResponse.json({ error: imgErr.message }, { status: 500 });
    }

    const imageRows = (imagesData || []) as Array<{
      id: string;
      storage_path: string;
      mime?: string | null;
      size_bytes?: number | null;
      created_at?: string | null;
    }>;

    const images = await signTicketImageRows(imageRows);
    const statusStr = (row.status || 'queued') as TicketStatus;
    const categoryMeta = getTicketCategoryMeta(getTicketCategory(row.complaint));

    return NextResponse.json({
      ticket: {
        id: row.id,
        name: row.name || '-',
        customer_id: row.customer_id || '-',
        status: statusStr,
        statusLabel: getStatusLabel(statusStr),
        categoryLabel: categoryMeta.label,
        ticket_number: row.ticket_number || null,
        created_at: row.created_at || null,
        canUpload: !isTicketUploadClosed(statusStr),
      },
      maxPhotos: MAX_PHOTOS_PER_TICKET,
      images,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal memuat data foto tiket.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: ticketId } = await context.params;
    const exp = request.nextUrl.searchParams.get('exp');
    const sig = request.nextUrl.searchParams.get('sig');

    const valid = await verifyTicketPhotoUploadToken(ticketId, exp, sig);
    if (!valid) {
      return NextResponse.json(
        { error: 'Link upload foto tidak valid atau sudah kedaluwarsa.' },
        { status: 401 }
      );
    }

    const db = getDbClient();
    if (!db) {
      return NextResponse.json({ error: 'Konfigurasi database tidak tersedia.' }, { status: 500 });
    }

    const { data: ticket, error: ticketErr } = await db
      .from('tickets')
      .select('id, status, created_by')
      .eq('id', ticketId)
      .maybeSingle();

    if (ticketErr) {
      return NextResponse.json({ error: ticketErr.message }, { status: 500 });
    }
    if (!ticket) {
      return NextResponse.json({ error: 'Tiket tidak ditemukan.' }, { status: 404 });
    }

    const ticketRow = ticket as { id: string; status?: string | null; created_by?: string | null };
    if (isTicketUploadClosed(ticketRow.status)) {
      return NextResponse.json(
        { error: 'Tiket sudah selesai sehingga upload foto tambahan ditutup.' },
        { status: 409 }
      );
    }

    const { data: existingImgs } = await db
      .from('ticket_images')
      .select('id')
      .eq('ticket_id', ticketId);

    const existingCount = Array.isArray(existingImgs) ? existingImgs.length : 0;
    const remainingSlots = MAX_PHOTOS_PER_TICKET - existingCount;
    if (remainingSlots <= 0) {
      return NextResponse.json(
        { error: `Maksimal ${MAX_PHOTOS_PER_TICKET} foto per tiket sudah tercapai.` },
        { status: 400 }
      );
    }

    const formData = await request.formData();
    const rawEntries = [
      ...formData.getAll('files'),
      ...formData.getAll('file'),
    ].filter((entry): entry is File => typeof entry !== 'string');

    if (rawEntries.length === 0) {
      return NextResponse.json(
        { error: 'Pilih minimal satu file gambar untuk diunggah.' },
        { status: 400 }
      );
    }

    if (rawEntries.length > remainingSlots) {
      return NextResponse.json(
        { error: `Sisa kuota foto untuk tiket ini hanya ${remainingSlots} foto (maksimal ${MAX_PHOTOS_PER_TICKET}).` },
        { status: 400 }
      );
    }

    const uploaderUserId = ticketRow.created_by || FALLBACK_SYSTEM_USER_ID;
    let uploadedCount = 0;

    for (let i = 0; i < rawEntries.length; i++) {
      const blob = rawEntries[i];
      const mime = (blob.type || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (!mime.startsWith('image/')) {
        return NextResponse.json(
          { error: 'Hanya file gambar (JPG, PNG, WEBP) yang diperbolehkan.' },
          { status: 400 }
        );
      }

      if (blob.size <= 0 || blob.size > MAX_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: 'Ukuran setiap gambar maksimal 5 MB.' },
          { status: 400 }
        );
      }

      const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
      const rawPath = sanitizeEvidencePath(`${ticketId}/${Date.now()}_${i}_wa.${ext}`);
      if (!rawPath) {
        return NextResponse.json({ error: 'Path penyimpanan tidak valid.' }, { status: 400 });
      }

      const bytes = new Uint8Array(await blob.arrayBuffer());
      await saveEvidenceFileToNeon({
        path: toStoredMediaPath('ticket-images', rawPath),
        userId: uploaderUserId,
        contentType: mime,
        bytes,
      });

      const { error: insertErr } = await db.from('ticket_images').insert({
        ticket_id: ticketId,
        storage_path: rawPath,
        mime,
        size_bytes: bytes.byteLength,
      });

      if (insertErr) {
        throw new Error(insertErr.message);
      }
      uploadedCount++;
    }

    await db
      .from('tickets')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', ticketId);

    await notifyRealtimeTicketUpdate(ticketId);

    const { data: updatedImgs } = await db
      .from('ticket_images')
      .select('id, storage_path, mime, size_bytes, created_at')
      .eq('ticket_id', ticketId)
      .order('created_at', { ascending: true });

    const images = await signTicketImageRows(
      (updatedImgs || []) as Array<{
        id: string;
        storage_path: string;
        mime?: string | null;
        size_bytes?: number | null;
        created_at?: string | null;
      }>
    );

    return NextResponse.json({
      success: true,
      uploadedCount,
      images,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal mengunggah foto.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
