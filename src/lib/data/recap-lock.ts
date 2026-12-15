import type { SupabaseClient } from '@supabase/supabase-js';

export interface ScheduledLockClaim {
  acquired: boolean;
  reason?: 'already_sent' | 'in_progress' | 'db_error';
  lockKey: string;
  holderId: string;
  updatedAt: string;
}

interface LockPayload {
  holderId?: string;
  status?: 'pending' | 'sent';
  claimedAt?: string;
  expiresAt?: number;
  sentAt?: string;
  workDate?: string;
  summary?: string;
}

function generateHolderId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Mengklaim lock eksekusi terjadwal secara atomik menggunakan PRIMARY KEY constraint
 * pada tabel `ticketing_settings(key)`. Hanya satu pemanggil konkuren yang dapat
 * memenangkan `INSERT` (atau Compare-And-Swap `UPDATE` saat lock `pending` kedaluwarsa).
 */
export async function claimScheduledLock(
  supabase: SupabaseClient,
  lockKey: string,
  options?: { ttlMs?: number; workDate?: string }
): Promise<ScheduledLockClaim> {
  const ttlMs = options?.ttlMs ?? 180_000; // Default 3 menit
  const holderId = generateHolderId();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const pendingPayload: LockPayload = {
    holderId,
    status: 'pending',
    claimedAt: nowIso,
    expiresAt: nowMs + ttlMs,
    ...(options?.workDate ? { workDate: options.workDate } : {}),
  };

  // 1. Coba INSERT atomik — PK(key) menjamin maksimal 1 pemanggil sukses bersamaan
  const { data: insertedRow, error: insertErr } = await supabase
    .from('ticketing_settings')
    .insert({
      key: lockKey,
      value: pendingPayload,
      updated_at: nowIso,
    })
    .select('key, updated_at')
    .maybeSingle();

  if (!insertErr) {
    const dbUpdatedAt =
      insertedRow && typeof (insertedRow as { updated_at?: unknown }).updated_at === 'string'
        ? (insertedRow as { updated_at: string }).updated_at
        : nowIso;
    return {
      acquired: true,
      lockKey,
      holderId,
      updatedAt: dbUpdatedAt,
    };
  }

  // 2. Baris lock sudah ada (atau gagal baca) — periksa statusnya secara fail-closed
  const { data: existingRow, error: selectErr } = await supabase
    .from('ticketing_settings')
    .select('value, updated_at')
    .eq('key', lockKey)
    .maybeSingle();

  if (selectErr || !existingRow) {
    return {
      acquired: false,
      reason: 'db_error',
      lockKey,
      holderId,
      updatedAt: nowIso,
    };
  }

  const existingVal = (
    existingRow.value && typeof existingRow.value === 'object' && !Array.isArray(existingRow.value)
      ? existingRow.value
      : {}
  ) as LockPayload;

  if (existingVal.status === 'sent') {
    return {
      acquired: false,
      reason: 'already_sent',
      lockKey,
      holderId,
      updatedAt: nowIso,
    };
  }

  const expiresAt = Number(existingVal.expiresAt || 0);
  if (existingVal.status === 'pending' && Number.isFinite(expiresAt) && expiresAt > Date.now()) {
    return {
      acquired: false,
      reason: 'in_progress',
      lockKey,
      holderId,
      updatedAt: nowIso,
    };
  }

  // 3. Lock berstatus pending namun sudah kedaluwarsa — ambil alih via Compare-And-Swap (updated_at)
  const existingUpdatedAt =
    typeof existingRow.updated_at === 'string' ? existingRow.updated_at : null;
  if (!existingUpdatedAt) {
    return {
      acquired: false,
      reason: 'db_error',
      lockKey,
      holderId,
      updatedAt: nowIso,
    };
  }

  const reclaimMs = Date.now();
  const reclaimIso = new Date(reclaimMs).toISOString();
  const reclaimPayload: LockPayload = {
    holderId,
    status: 'pending',
    claimedAt: reclaimIso,
    expiresAt: reclaimMs + ttlMs,
    ...(options?.workDate ? { workDate: options.workDate } : {}),
  };

  const { data: updatedRows, error: updateErr } = await supabase
    .from('ticketing_settings')
    .update({
      value: reclaimPayload,
      updated_at: reclaimIso,
    })
    .eq('key', lockKey)
    .eq('updated_at', existingUpdatedAt)
    .select('key, value, updated_at');

  const wonRow = Array.isArray(updatedRows) ? updatedRows[0] : null;
  if (!updateErr && wonRow) {
    const dbUpdatedAt =
      typeof (wonRow as { updated_at?: unknown }).updated_at === 'string'
        ? (wonRow as { updated_at: string }).updated_at
        : reclaimIso;
    return {
      acquired: true,
      lockKey,
      holderId,
      updatedAt: dbUpdatedAt,
    };
  }

  return {
    acquired: false,
    reason: 'in_progress',
    lockKey,
    holderId,
    updatedAt: reclaimIso,
  };
}

/**
 * Menandai lock bahwa pengiriman berhasil dilakukan sehingga panggilan berikutnya hari ini dilewati.
 */
export async function markScheduledLockSent(
  supabase: SupabaseClient,
  claim: ScheduledLockClaim,
  meta?: { workDate?: string; summary?: string }
): Promise<void> {
  if (!claim.acquired) return;
  const sentAt = new Date().toISOString();
  try {
    await supabase
      .from('ticketing_settings')
      .update({
        value: {
          holderId: claim.holderId,
          status: 'sent',
          sentAt,
          ...(meta?.workDate ? { workDate: meta.workDate } : {}),
          ...(meta?.summary ? { summary: meta.summary } : {}),
        } satisfies LockPayload,
        updated_at: sentAt,
      })
      .eq('key', claim.lockKey);
  } catch {
    // Abaikan jika gagal memperbarui metadata lock (status fallback juga disimpan di daily_recap_email_settings)
  }
}

/**
 * Melepaskan lock yang masih berstatus `pending` bila pengiriman gagal sebelum terkirim,
 * agar jadwal berikutnya tetap bisa mencoba ulang.
 */
export async function releaseScheduledLock(
  supabase: SupabaseClient,
  claim: ScheduledLockClaim
): Promise<void> {
  if (!claim.acquired) return;
  try {
    await supabase
      .from('ticketing_settings')
      .delete()
      .eq('key', claim.lockKey)
      .eq('updated_at', claim.updatedAt);
  } catch {
    // Biarkan TTL lock kedaluwarsa secara otomatis
  }
}
