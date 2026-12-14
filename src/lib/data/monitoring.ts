import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';

export interface StorageStats {
  isLive: boolean;
  dbSizeBytes: number;
  dbLimitBytes: number;
  storageSizeBytes: number;
  storageLimitBytes: number;
  storageFileCount: number;
  attendancesCount: number;
  attachmentsCount: number;
  profilesCount: number;
  breakdown: {
    mulai: number;
    selesai: number;
    aktivitas: number;
    ticket: number;
    harian: number;
  };
  lastChecked: string;
}

const NEON_DB_LIMIT_BYTES = 536870912; // 512 MB (Neon Free Tier 0.5 GB)
const STORAGE_LIMIT_BYTES = 1073741824; // 1 GB Storage Bucket
const AVG_PHOTO_BYTES = 327680; // ~320 KB per foto terkompresi

async function queryNeonSql<T = Record<string, unknown>>(
  dbUrl: string,
  query: string
): Promise<T[]> {
  const parsed = new URL(dbUrl);
  const res = await fetch(`https://${parsed.hostname}/sql`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': dbUrl,
    },
    body: JSON.stringify({ query, params: [] }),
    cache: 'no-store',
  });
  const json = (await res.json().catch(() => null)) as
    | { rows?: T[]; message?: string; error?: string }
    | null;
  if (!res.ok) {
    throw new Error(json?.message || json?.error || `Neon SQL HTTP ${res.status}`);
  }
  return Array.isArray(json?.rows) ? json.rows : [];
}

async function getLiveNeonStats(dbUrl: string): Promise<StorageStats> {
  const [sizeRows, countRows, attKindRows, extraMediaRows] = await Promise.all([
    queryNeonSql<{ db_size_bytes: string | number }>(
      dbUrl,
      'SELECT pg_database_size(current_database())::bigint AS db_size_bytes'
    ),
    queryNeonSql<{ attendances_cnt: number; attachments_cnt: number; profiles_cnt: number }>(
      dbUrl,
      `SELECT
        (SELECT count(*)::int FROM public.attendances) AS attendances_cnt,
        (SELECT count(*)::int FROM public.attachments) AS attachments_cnt,
        (SELECT count(*)::int FROM public.profiles) AS profiles_cnt`
    ),
    queryNeonSql<{ kind: string; cnt: number }>(
      dbUrl,
      'SELECT kind, count(*)::int AS cnt FROM public.attachments GROUP BY kind'
    ),
    queryNeonSql<{
      ticket_images_cnt: number;
      harian_media_cnt: number;
      neon_files_cnt: number;
      neon_files_bytes: string | number;
    }>(
      dbUrl,
      `SELECT
        COALESCE((SELECT count(*)::int FROM public.ticket_images), 0) AS ticket_images_cnt,
        COALESCE((SELECT sum(COALESCE(cardinality(media_paths), 0))::int FROM public.attendance_feed), 0) AS harian_media_cnt,
        COALESCE((SELECT count(*)::int FROM public.evidence_files), 0) AS neon_files_cnt,
        COALESCE((SELECT sum(size_bytes)::bigint FROM public.evidence_files), 0) AS neon_files_bytes`
    ).catch(() => [
      { ticket_images_cnt: 0, harian_media_cnt: 0, neon_files_cnt: 0, neon_files_bytes: 0 },
    ]),
  ]);

  const dbSizeBytes = Number(sizeRows[0]?.db_size_bytes) || 0;
  const attendancesCount = Number(countRows[0]?.attendances_cnt) || 0;
  const attachmentsCount = Number(countRows[0]?.attachments_cnt) || 0;
  const profilesCount = Number(countRows[0]?.profiles_cnt) || 0;

  const kindMap = new Map<string, number>();
  for (const row of attKindRows) {
    kindMap.set(String(row.kind || ''), Number(row.cnt) || 0);
  }

  const mulai = kindMap.get('mulai') || 0;
  const selesai = kindMap.get('selesai') || 0;
  const aktivitas = kindMap.get('aktivitas') || 0;
  const ticketAtt = kindMap.get('ticket') || 0;
  const ticketImages = Number(extraMediaRows[0]?.ticket_images_cnt) || 0;
  const harian = Number(extraMediaRows[0]?.harian_media_cnt) || 0;
  const neonFilesCnt = Number(extraMediaRows[0]?.neon_files_cnt) || 0;
  const neonFilesBytes = Number(extraMediaRows[0]?.neon_files_bytes) || 0;
  const ticket = ticketAtt + ticketImages;
  const storageFileCount = Math.max(attachmentsCount + ticketImages + harian, neonFilesCnt);
  const legacyEstimatedBytes = Math.max(0, storageFileCount - neonFilesCnt) * AVG_PHOTO_BYTES;

  return {
    isLive: true,
    dbSizeBytes,
    dbLimitBytes: NEON_DB_LIMIT_BYTES,
    storageSizeBytes: neonFilesBytes + legacyEstimatedBytes,
    storageLimitBytes: STORAGE_LIMIT_BYTES,
    storageFileCount,
    attendancesCount,
    attachmentsCount,
    profilesCount,
    breakdown: {
      mulai,
      selesai,
      aktivitas,
      ticket,
      harian,
    },
    lastChecked: new Date().toISOString(),
  };
}

export async function getStorageStats(): Promise<{ stats: StorageStats | null; error?: string }> {
  const { isOwner, isMaster } = await getCurrentUserProfile();
  if (!isOwner && !isMaster) {
    return { stats: null, error: 'Hanya Akun Owner yang diizinkan mengakses monitoring kapasitas.' };
  }

  // 1. Prioritaskan pembacaan langsung dari Neon PostgreSQL jika DATABASE_URL tersedia
  const dbUrl =
    (process.env.DATABASE_URL || '').trim() ||
    (process.env.DATABASE_URL_UNPOOLED || '').trim();
  if (dbUrl) {
    try {
      const stats = await getLiveNeonStats(dbUrl);
      return { stats };
    } catch {
      // Lanjut ke RPC / fallback query tabel
    }
  }

  const supabase = await createClient();

  // 2. Coba panggil RPC get_system_storage_stats
  try {
    const { data: rpcData, error: rpcError } = await supabase.rpc('get_system_storage_stats');
    if (!rpcError && rpcData && rpcData.success) {
      const attMulai = Number(rpcData.breakdown?.mulai) || 0;
      const attSelesai = Number(rpcData.breakdown?.selesai) || 0;
      const attAktivitas = Number(rpcData.breakdown?.aktivitas) || 0;
      const attTicket = Number(rpcData.breakdown?.ticket) || 0;
      return {
        stats: {
          isLive: true,
          dbSizeBytes: Number(rpcData.db_size_bytes) || 0,
          dbLimitBytes: Number(rpcData.db_limit_bytes) || NEON_DB_LIMIT_BYTES,
          storageSizeBytes: Number(rpcData.storage_size_bytes) || 0,
          storageLimitBytes: Number(rpcData.storage_limit_bytes) || STORAGE_LIMIT_BYTES,
          storageFileCount: Number(rpcData.storage_file_count) || 0,
          attendancesCount: Number(rpcData.attendances_count) || 0,
          attachmentsCount: Number(rpcData.attachments_count) || 0,
          profilesCount: Number(rpcData.profiles_count) || 0,
          breakdown: {
            mulai: attMulai,
            selesai: attSelesai,
            aktivitas: attAktivitas,
            ticket: attTicket,
            harian: 0,
          },
          lastChecked: new Date().toISOString(),
        },
      };
    }
  } catch {
    // Fallback ke pembacaan tabel langsung
  }

  // 3. Fallback: Query tabel langsung via Data API
  try {
    const [attRes, attCountRes, profCountRes, feedRes, ticketImgRes] = await Promise.all([
      supabase.from('attachments').select('kind'),
      supabase.from('attendances').select('id', { count: 'exact', head: true }),
      supabase.from('profiles').select('id', { count: 'exact', head: true }),
      supabase.from('attendance_feed').select('media_paths'),
      supabase.from('ticket_images').select('id', { count: 'exact', head: true }),
    ]);

    const attachmentsList = attRes.data ?? [];
    const attachmentsCount = attachmentsList.length;
    const attendancesCount = attCountRes.count ?? 0;
    const profilesCount = profCountRes.count ?? 0;
    const ticketImagesCount = ticketImgRes.count ?? 0;
    const harianCount = (feedRes.data ?? []).reduce((acc, row) => {
      const paths = (row as { media_paths?: unknown }).media_paths;
      return acc + (Array.isArray(paths) ? paths.length : 0);
    }, 0);

    const breakdown = {
      mulai: attachmentsList.filter((a) => a.kind === 'mulai').length,
      selesai: attachmentsList.filter((a) => a.kind === 'selesai').length,
      aktivitas: attachmentsList.filter((a) => a.kind === 'aktivitas').length,
      ticket: attachmentsList.filter((a) => a.kind === 'ticket').length + ticketImagesCount,
      harian: harianCount,
    };

    const totalFileCount = attachmentsCount + ticketImagesCount + harianCount;
    const estimatedStorageBytes = totalFileCount * AVG_PHOTO_BYTES;
    const estimatedDbBytes = (attendancesCount * 2500) + (attachmentsCount * 1200) + (profilesCount * 3000) + 10485760;

    return {
      stats: {
        isLive: false,
        dbSizeBytes: estimatedDbBytes,
        dbLimitBytes: NEON_DB_LIMIT_BYTES,
        storageSizeBytes: estimatedStorageBytes,
        storageLimitBytes: STORAGE_LIMIT_BYTES,
        storageFileCount: totalFileCount,
        attendancesCount,
        attachmentsCount,
        profilesCount,
        breakdown,
        lastChecked: new Date().toISOString(),
      },
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal mengambil data monitoring';
    return { stats: null, error: msg };
  }
}
