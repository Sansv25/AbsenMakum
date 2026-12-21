import { createClient } from '@/lib/supabase/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getWaGroupTicketSourceKey } from '@/lib/ticketing/wa-group-ticket';

export const DEFAULT_TICKET_MEDIA_RETENTION_DAYS = 14;
export const DEFAULT_TICKET_RETENTION_DAYS = 30;
const TERMINAL_TICKET_STATUSES = ['closed', 'non_ticket'] as const;

export interface TicketCleanupResult {
  cleanedMediaTicketCount: number;
  deletedImagesCount: number;
  deletedMessagesCount: number;
  deletedTicketsCount: number;
  error?: string;
}

export function partitionOldTerminalTickets(
  tickets: Array<{
    id: string;
    status?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  }>,
  mediaCutoffIso: string,
  ticketCutoffIso: string
): {
  purgeIds: string[];
  mediaOnlyIds: string[];
} {
  const purgeIds: string[] = [];
  const mediaOnlyIds: string[] = [];

  for (const t of tickets) {
    if (!t?.id) continue;
    const status = String(t.status || '').trim();
    if (!TERMINAL_TICKET_STATUSES.includes(status as (typeof TERMINAL_TICKET_STATUSES)[number])) {
      continue;
    }
    const effectiveTime = String(t.updated_at || t.created_at || '');
    if (!effectiveTime) continue;

    if (effectiveTime < ticketCutoffIso) {
      purgeIds.push(t.id);
    } else if (effectiveTime < mediaCutoffIso) {
      mediaOnlyIds.push(t.id);
    }
  }

  return { purgeIds, mediaOnlyIds };
}

export async function removeTicketStorageImagesByTicketIds(
  ticketIds: string[],
  customClient?: SupabaseClient | null
): Promise<{ removedStorageCount: number; imageIds: string[] }> {
  if (ticketIds.length === 0) {
    return { removedStorageCount: 0, imageIds: [] };
  }

  const supabase = customClient || (await createClient());
  const imageIds: string[] = [];
  const storagePaths: string[] = [];

  for (let i = 0; i < ticketIds.length; i += 50) {
    const batch = ticketIds.slice(i, i + 50);
    const { data: imgs } = await supabase
      .from('ticket_images')
      .select('id, storage_path')
      .in('ticket_id', batch);

    for (const row of (imgs ?? []) as Array<{ id: string; storage_path: string | null }>) {
      if (row.id) imageIds.push(row.id);
      if (row.storage_path && row.storage_path.trim()) {
        storagePaths.push(row.storage_path.trim());
      }
    }
  }

  let removedStorageCount = 0;
  if (storagePaths.length > 0 && supabase.storage) {
    const bucket = supabase.storage.from('ticket-images');
    for (let i = 0; i < storagePaths.length; i += 50) {
      const batch = storagePaths.slice(i, i + 50);
      try {
        const { error } = await bucket.remove(batch);
        if (!error) removedStorageCount += batch.length;
      } catch {
        // Lanjutkan penghapusan metadata agar tidak menumpuk
      }
    }
  }

  return { removedStorageCount, imageIds };
}

/**
 * Membersihkan data tiket selesai (closed / non_ticket) secara bertahap:
 * 1. Umur > mediaDays (default 14 hari): hapus foto lampiran (storage + DB) & riwayat chat IG (ticket_messages),
 *    tetapi pertahankan baris induk tiket agar cek duplikat / nomor tiket tetap utuh.
 * 2. Umur > ticketDays (default 30 hari): hapus seluruh baris tiket lama beserta metadata sumber WA-nya.
 * Tiket aktif (queued, processing, waiting_admin, escalated) TIDAK pernah disentuh.
 */
export async function cleanupOldTickets(
  options?: {
    mediaDays?: number;
    ticketDays?: number;
    nowMs?: number;
  },
  customClient?: SupabaseClient | null
): Promise<TicketCleanupResult> {
  try {
    const supabase = customClient || (await createClient());
    const mediaDays = Math.max(1, options?.mediaDays ?? DEFAULT_TICKET_MEDIA_RETENTION_DAYS);
    const ticketDays = Math.max(mediaDays, options?.ticketDays ?? DEFAULT_TICKET_RETENTION_DAYS);
    const nowMs = options?.nowMs ?? Date.now();

    const mediaCutoffIso = new Date(nowMs - mediaDays * 86400000).toISOString();
    const ticketCutoffIso = new Date(nowMs - ticketDays * 86400000).toISOString();

    const { data: candidates, error: fetchErr } = await supabase
      .from('tickets')
      .select('id, status, updated_at, created_at')
      .in('status', [...TERMINAL_TICKET_STATUSES])
      .lt('created_at', mediaCutoffIso);

    if (fetchErr) {
      return {
        cleanedMediaTicketCount: 0,
        deletedImagesCount: 0,
        deletedMessagesCount: 0,
        deletedTicketsCount: 0,
        error: fetchErr.message,
      };
    }

    const { purgeIds, mediaOnlyIds } = partitionOldTerminalTickets(
      (candidates ?? []) as Array<{
        id: string;
        status?: string | null;
        updated_at?: string | null;
        created_at?: string | null;
      }>,
      mediaCutoffIso,
      ticketCutoffIso
    );

    const allDetailCleanupIds = [...purgeIds, ...mediaOnlyIds];
    if (allDetailCleanupIds.length === 0) {
      return {
        cleanedMediaTicketCount: 0,
        deletedImagesCount: 0,
        deletedMessagesCount: 0,
        deletedTicketsCount: 0,
      };
    }

    // 1. Hapus foto di storage (Neon evidence_files / legacy bucket) + record ticket_images
    const { imageIds } = await removeTicketStorageImagesByTicketIds(allDetailCleanupIds, supabase);
    let deletedImagesCount = 0;
    for (let i = 0; i < imageIds.length; i += 100) {
      const batch = imageIds.slice(i, i + 100);
      const { error: imgDelErr } = await supabase
        .from('ticket_images')
        .delete()
        .in('id', batch);
      if (!imgDelErr) deletedImagesCount += batch.length;
    }

    // 2. Hapus riwayat pesan percakapan IG untuk tiket > mediaDays
    let deletedMessagesCount = 0;
    for (let i = 0; i < allDetailCleanupIds.length; i += 50) {
      const batch = allDetailCleanupIds.slice(i, i + 50);
      const { data: msgRows } = await supabase
        .from('ticket_messages')
        .select('id')
        .in('ticket_id', batch);
      const msgCount = (msgRows ?? []).length;
      if (msgCount > 0) {
        const { error: msgDelErr } = await supabase
          .from('ticket_messages')
          .delete()
          .in('ticket_id', batch);
        if (!msgDelErr) deletedMessagesCount += msgCount;
      }
    }

    // 3. Hapus baris induk tiket & metadata WA grup untuk tiket > ticketDays
    let deletedTicketsCount = 0;
    if (purgeIds.length > 0) {
      for (let i = 0; i < purgeIds.length; i += 50) {
        const batch = purgeIds.slice(i, i + 50);
        const sourceKeys = batch.map((id) => getWaGroupTicketSourceKey(id));
        await supabase.from('ticketing_settings').delete().in('key', sourceKeys);

        const { error: delTicketErr } = await supabase
          .from('tickets')
          .delete()
          .in('id', batch);
        if (!delTicketErr) deletedTicketsCount += batch.length;
      }

      try {
        const { data: queueSetting } = await supabase
          .from('ticketing_settings')
          .select('value')
          .eq('key', 'queue_order')
          .maybeSingle();

        if (queueSetting && Array.isArray(queueSetting.value)) {
          const purgeSet = new Set(purgeIds);
          const filteredQueue = queueSetting.value.filter(
            (tid: unknown) => typeof tid === 'string' && !purgeSet.has(tid)
          );
          if (filteredQueue.length !== queueSetting.value.length) {
            await supabase.from('ticketing_settings').upsert({
              key: 'queue_order',
              value: filteredQueue,
              updated_at: new Date().toISOString(),
            });
          }
        }
      } catch {
        // Non-blocking
      }
    }

    return {
      cleanedMediaTicketCount: mediaOnlyIds.length,
      deletedImagesCount,
      deletedMessagesCount,
      deletedTicketsCount,
    };
  } catch (err: unknown) {
    return {
      cleanedMediaTicketCount: 0,
      deletedImagesCount: 0,
      deletedMessagesCount: 0,
      deletedTicketsCount: 0,
      error: err instanceof Error ? err.message : 'Gagal membersihkan data tiket lama',
    };
  }
}
