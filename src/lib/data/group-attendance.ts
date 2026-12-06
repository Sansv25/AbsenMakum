import { createClient } from '@/lib/supabase/server';
import crypto from 'crypto';
import type { GroupAttendanceSession, GroupMemberInfo } from '@/lib/types/attendance-feed';

export interface GroupSessionMeta {
  text?: string | null;
  target_user_ids?: string[] | null;
}

export function encodeGroupMeta(meta: GroupSessionMeta): string {
  return `__GRP_META__${JSON.stringify(meta)}`;
}

export function decodeGroupMeta(raw?: string | null): { text: string | null; target_user_ids: string[] | null } {
  if (!raw) return { text: null, target_user_ids: null };
  if (typeof raw === 'string' && raw.startsWith('__GRP_META__')) {
    try {
      const parsed = JSON.parse(raw.slice('__GRP_META__'.length));
      return {
        text: parsed.text || null,
        target_user_ids: Array.isArray(parsed.target_user_ids) ? parsed.target_user_ids : null,
      };
    } catch {
      // fallback
    }
  }
  return { text: raw, target_user_ids: null };
}

/**
 * Membuat sesi baru untuk Absen Bersama Pagi via QR Code
 */
export async function createGroupAttendanceSession(payload: {
  work_date: string;
  photo_storage_path?: string | null;
  note?: string | null;
  target_user_ids?: string[] | null;
}): Promise<{ session: GroupAttendanceSession | null; error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { session: null, error: 'Tidak terautentikasi' };
  }

  // Generate token dinamis acak sepanjang 24 karakter heksadesimal
  const qr_token = crypto.randomBytes(12).toString('hex');
  // Masa kedaluwarsa 3 menit dari sekarang
  const expires_at = new Date(Date.now() + 3 * 60 * 1000).toISOString();

  // Kemas target checklist ke dalam metadata jika dipilih
  const hasTargets = Array.isArray(payload.target_user_ids) && payload.target_user_ids.length > 0;
  const rawNote = hasTargets
    ? encodeGroupMeta({
        text: payload.note || null,
        target_user_ids: payload.target_user_ids || null,
      })
    : payload.note || null;

  const insertPayload: Record<string, unknown> = {
    initiator_id: user.id,
    work_date: payload.work_date,
    qr_token,
    photo_storage_path: payload.photo_storage_path || null,
    note: rawNote,
    status: 'pending',
    expires_at,
  };

  let { data, error } = await supabase
    .from('group_attendance_sessions')
    .insert(insertPayload)
    .select(`
      id,
      initiator_id,
      work_date,
      qr_token,
      photo_storage_path,
      note,
      status,
      expires_at,
      created_at,
      profiles:initiator_id (
        id,
        full_name,
        email,
        role,
        roles
      )
    `)
    .single();

  // Fallback: jika database di Supabase masih memiliki constraint kolom shift_type NOT NULL
  if (error && error.message && error.message.includes('shift_type')) {
    const fallbackPayload = { ...insertPayload, shift_type: 'pagi' };
    const retry = await supabase
      .from('group_attendance_sessions')
      .insert(fallbackPayload)
      .select(`
        id,
        initiator_id,
        work_date,
        qr_token,
        photo_storage_path,
        note,
        status,
        expires_at,
        created_at,
        profiles:initiator_id (
          id,
          full_name,
          email,
          role,
          roles
        )
      `)
      .single();
    data = retry.data;
    error = retry.error;
  }

  if (error || !data) {
    return { session: null, error: error?.message || 'Gagal membuat sesi absen bersama' };
  }

  // Tambahkan inisiator sendiri secara otomatis sebagai member pertama yang terverifikasi
  await supabase.from('group_attendance_members').insert({
    session_id: data.id,
    user_id: user.id,
  });

  const prof = Array.isArray(data.profiles) ? data.profiles[0] : data.profiles;

  let photo_url: string | null = null;
  if (data.photo_storage_path) {
    const { data: signData } = await supabase.storage
      .from('evidence')
      .createSignedUrl(data.photo_storage_path, 3600);
    photo_url = signData?.signedUrl || null;
  }

  const meta = decodeGroupMeta(data.note);

  return {
    session: {
      id: data.id,
      initiator_id: data.initiator_id,
      work_date: data.work_date,
      qr_token: data.qr_token,
      photo_storage_path: data.photo_storage_path,
      photo_url,
      note: meta.text || null,
      target_user_ids: payload.target_user_ids || meta.target_user_ids || null,
      status: data.status as 'pending' | 'completed' | 'expired',
      expires_at: data.expires_at,
      created_at: data.created_at,
      initiator: prof
        ? {
            id: prof.id,
            full_name: prof.full_name,
            email: prof.email,
            role: prof.role,
            roles: prof.roles,
          }
        : undefined,
      members: [
        {
          user_id: user.id,
          full_name: prof?.full_name || 'Inisiator',
          email: prof?.email || null,
          verified_at: new Date().toISOString(),
        },
      ],
    },
  };
}

/**
 * Bergabung ke sesi absen bersama melalui token hasil scan QR Google Lens / Kamera HP
 */
export async function joinGroupAttendanceByToken(
  qr_token: string
): Promise<{
  success: boolean;
  message: string;
  session?: GroupAttendanceSession;
  error?: string;
}> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      success: false,
      message: 'Silakan login terlebih dahulu untuk konfirmasi kehadiran.',
      error: 'unauthenticated',
    };
  }

  // Cari sesi berdasarkan token
  const { data: sessionData, error: sessionErr } = await supabase
    .from('group_attendance_sessions')
    .select(`
      id,
      initiator_id,
      work_date,
      qr_token,
      photo_storage_path,
      note,
      status,
      expires_at,
      created_at,
      profiles:initiator_id (
        id,
        full_name,
        email
      )
    `)
    .eq('qr_token', qr_token)
    .maybeSingle();

  if (sessionErr || !sessionData) {
    return {
      success: false,
      message: 'QR Code tidak valid atau sesi absen tidak ditemukan.',
      error: 'invalid_token',
    };
  }

  if (sessionData.status !== 'pending') {
    return {
      success: false,
      message: 'Sesi absen bersama ini sudah selesai atau ditutup.',
      error: 'session_closed',
    };
  }

  // Cek apakah sudah kedaluwarsa
  const isExpired = new Date(sessionData.expires_at).getTime() < Date.now();
  if (isExpired) {
    await supabase
      .from('group_attendance_sessions')
      .update({ status: 'expired' })
      .eq('id', sessionData.id);

    return {
      success: false,
      message: 'QR Code telah kedaluwarsa. Silakan minta inisiator memperbarui QR Code.',
      error: 'expired_token',
    };
  }

  const initiatorProf = Array.isArray(sessionData.profiles) ? sessionData.profiles[0] : sessionData.profiles;
  const initiatorName = initiatorProf?.full_name || 'Inisiator';

  // Validasi checklist target: Jika inisiator memilih daftar rekan tertentu, akun di luar checklist DILARANG scan!
  const meta = decodeGroupMeta(sessionData.note);
  const rawTargetIds = (sessionData as Record<string, unknown>).target_user_ids || meta.target_user_ids;
  const targetUserIds: string[] = Array.isArray(rawTargetIds) ? (rawTargetIds as string[]) : [];

  if (targetUserIds.length > 0) {
    const isInitiator = user.id.toLowerCase() === sessionData.initiator_id.toLowerCase();
    const isTarget = targetUserIds.some((id) => String(id).toLowerCase() === user.id.toLowerCase());

    if (!isInitiator && !isTarget) {
      return {
        success: false,
        message: `Maaf, Anda tidak termasuk dalam daftar rekan yang dipilih oleh ${initiatorName} untuk sesi absen bersama ini.`,
        error: 'not_selected_member',
      };
    }
  }

  // Masukkan user ini ke daftar anggota terverifikasi
  const { error: joinErr } = await supabase
    .from('group_attendance_members')
    .upsert(
      {
        session_id: sessionData.id,
        user_id: user.id,
        verified_at: new Date().toISOString(),
      },
      { onConflict: 'session_id,user_id' }
    );

  if (joinErr) {
    return {
      success: false,
      message: `Gagal mencatat verifikasi: ${joinErr.message}`,
      error: joinErr.message,
    };
  }

  // Siarkan secara realtime via Broadcast agar modal QR inisiator langsung terbarui meski DB di Neon
  try {
    await supabase.channel(`group_session_${sessionData.id}`).send({
      type: 'broadcast',
      event: 'member_joined',
      payload: { userId: user.id, timestamp: Date.now() },
    });
  } catch {
    // Abaikan jika broadcast gagal
  }

  return {
    success: true,
    message: `Berhasil! Anda telah terverifikasi hadir absen pagi bersama ${initiatorName}.`,
  };
}

/**
 * Mengambil status sesi grup terkini dan daftar anggota yang sudah scan
 */
export async function getGroupSessionStatus(
  sessionId: string
): Promise<{ session: GroupAttendanceSession | null; error?: string }> {
  const supabase = await createClient();

  const { data: sessionData, error: sErr } = await supabase
    .from('group_attendance_sessions')
    .select(`
      id,
      initiator_id,
      work_date,
      qr_token,
      photo_storage_path,
      note,
      status,
      expires_at,
      created_at,
      profiles:initiator_id (
        id,
        full_name,
        email
      )
    `)
    .eq('id', sessionId)
    .single();

  if (sErr || !sessionData) {
    return { session: null, error: sErr?.message || 'Sesi tidak ditemukan' };
  }

  const { data: membersData } = await supabase
    .from('group_attendance_members')
    .select(`
      user_id,
      verified_at,
      profiles:user_id (
        full_name,
        email
      )
    `)
    .eq('session_id', sessionId)
    .order('verified_at', { ascending: true });

  const members: GroupMemberInfo[] = (membersData || []).map((m) => {
    const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
    return {
      user_id: m.user_id,
      full_name: p?.full_name || null,
      email: p?.email || null,
      verified_at: m.verified_at,
    };
  });

  const initiatorProf = Array.isArray(sessionData.profiles) ? sessionData.profiles[0] : sessionData.profiles;

  let photo_url: string | null = null;
  if (sessionData.photo_storage_path) {
    const { data: signData } = await supabase.storage
      .from('evidence')
      .createSignedUrl(sessionData.photo_storage_path, 3600);
    photo_url = signData?.signedUrl || null;
  }

  const meta = decodeGroupMeta(sessionData.note);
  const rawTargetIds = (sessionData as Record<string, unknown>).target_user_ids || meta.target_user_ids;
  const targetUserIds: string[] | null = Array.isArray(rawTargetIds) ? (rawTargetIds as string[]) : null;

  return {
    session: {
      id: sessionData.id,
      initiator_id: sessionData.initiator_id,
      work_date: sessionData.work_date,
      qr_token: sessionData.qr_token,
      photo_storage_path: sessionData.photo_storage_path,
      photo_url,
      note: meta.text || null,
      target_user_ids: targetUserIds,
      status: sessionData.status as 'pending' | 'completed' | 'expired',
      expires_at: sessionData.expires_at,
      created_at: sessionData.created_at,
      initiator: initiatorProf
        ? {
            id: initiatorProf.id,
            full_name: initiatorProf.full_name,
            email: initiatorProf.email,
          }
        : undefined,
      members,
    },
  };
}

/**
 * Menyelesaikan sesi absen bersama pagi dan menerbitkan ke chat feed.
 * CATATAN PENTING: 100% Mandiri, TIDAK menyentuh atau mencampuri tabel piket (attendances/attachments).
 */
export async function finalizeGroupAttendanceSession(
  sessionId: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: 'Tidak terautentikasi' };
  }

  // 1. Ambil detail sesi
  const { session, error } = await getGroupSessionStatus(sessionId);
  if (error || !session) {
    return { success: false, error: error || 'Sesi tidak ditemukan' };
  }

  if (session.initiator_id !== user.id) {
    return { success: false, error: 'Hanya inisiator yang dapat memfinalisasi absen bersama ini' };
  }

  // 2. Tandai status sesi = completed
  await supabase
    .from('group_attendance_sessions')
    .update({ status: 'completed' })
    .eq('id', sessionId);

  // 3. Publikasikan kartu pesan ke feed chat absensi (simpan catatan inisiator bersih jika ada)
  const cleanNote = decodeGroupMeta(session.note).text;
  const { error: insertErr } = await supabase.from('attendance_feed').insert({
    user_id: user.id,
    work_date: session.work_date,
    feed_type: 'group_attendance',
    message: cleanNote ? cleanNote.trim() : null,
    media_paths: session.photo_storage_path ? [session.photo_storage_path] : [],
    group_session_id: session.id,
  });

  if (insertErr) {
    return { success: false, error: insertErr.message };
  }

  return { success: true };
}
