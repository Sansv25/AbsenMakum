'use server';

import {
  ensureAttendanceRecord,
  updateNote,
  claimDeviceForAttendance,
  lockAttendance,
  unlockAttendance,
  resetAttendanceDevice,
} from '@/lib/data/attendance';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { appendScheduleAuditLog } from '@/lib/schedule/attendance-lock';
import { todayWITA } from '@/lib/dates';
import type { PdfAttendanceItem } from '@/lib/pdf';
import type { ShiftType, JobType } from '@/lib/supabase/types';

export async function ensureAttendanceAction(
  workDate: string,
  shiftType: ShiftType,
  jobType: JobType = 'marketer'
) {
  return await ensureAttendanceRecord(workDate, shiftType, jobType);
}

export async function saveNoteAction(
  attendanceId: string,
  note: string,
  meta?: { workDate: string; shiftType: ShiftType; jobType: JobType }
): Promise<{ success: boolean; attendanceId?: string; error?: string }> {
  let targetId = attendanceId;
  if (!targetId && meta) {
    if (!note.trim()) return { success: true };
    const ensured = await ensureAttendanceRecord(meta.workDate, meta.shiftType, meta.jobType);
    if (!ensured.attendanceId) {
      return { success: false, error: ensured.error || 'Gagal menyiapkan form absensi.' };
    }
    targetId = ensured.attendanceId;
  }
  if (!targetId) {
    return { success: false, error: 'ID absensi tidak valid.' };
  }
  const res = await updateNote(targetId, note);
  return { ...res, attendanceId: targetId };
}

export async function claimDeviceAction(
  attendanceId: string,
  date?: string,
  shift?: string
) {
  const result = await claimDeviceForAttendance(attendanceId);
  if (date && shift) {
    revalidatePath(`/absen/${date}/${shift}`);
    revalidatePath('/');
    revalidatePath('/riwayat');
  }
  return result;
}

export async function lockAttendanceAction(
  attendanceId: string,
  date: string,
  shift: string
) {
  const result = await lockAttendance(attendanceId);
  revalidatePath(`/absen/${date}/${shift}`);
  revalidatePath('/');
  revalidatePath('/riwayat');
  return result;
}

export async function unlockAttendanceAction(
  attendanceId: string,
  date: string,
  shift: string
) {
  const result = await unlockAttendance(attendanceId);
  if (result.success) {
    const profile = await getCurrentUserProfile();
    await appendScheduleAuditLog({
      actorUserId: profile.userId || '',
      actorName: profile.fullName || profile.email || 'Admin',
      category: 'attendance',
      summary: `Membuka kunci absensi piket ${date} (${shift})`,
    });
  }
  revalidatePath(`/absen/${date}/${shift}`);
  revalidatePath('/');
  revalidatePath('/riwayat');
  return result;
}

export async function resetDeviceAction(
  attendanceId: string,
  date: string,
  shift: string
) {
  const result = await resetAttendanceDevice(attendanceId);
  revalidatePath(`/absen/${date}/${shift}`);
  return result;
}

export async function getSingleFormExportData(attendanceId: string): Promise<{
  data?: PdfAttendanceItem;
  error?: string;
}> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: 'Tidak terautentikasi.' };

  // Fetch attendance row
  const { data: att, error: attError } = await supabase
    .from('attendances')
    .select('*')
    .eq('id', attendanceId)
    .maybeSingle();

  if (attError || !att) {
    return { error: attError?.message || 'Data absensi tidak ditemukan.' };
  }

  // Security check: Petugas hanya bisa lihat absensi di hari itu
  const { isMaster } = await getCurrentUserProfile();
  const today = todayWITA();
  if (!isMaster && att.work_date < today) {
    return {
      error: 'Petugas hanya bisa lihat absensi di hari itu. Foto absen kemarin tidak dapat diekspor.',
    };
  }

  // Fetch author profile
  let authorName = 'Belum Ada Pengisi';
  if (att.user_id) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('full_name, email')
      .eq('id', att.user_id)
      .maybeSingle();
    authorName = profile?.full_name?.trim() || profile?.email || 'Petugas';
  }

  // Fetch all attachments
  const { data: attachments, error: attachError } = await supabase
    .from('attachments')
    .select('*')
    .eq('attendance_id', attendanceId)
    .order('sort_order', { ascending: true });

  if (attachError) {
    return { error: attachError.message };
  }

  const allAttach = attachments || [];
  const hasNotes = att.note && att.note.trim().length > 0;
  if (allAttach.length === 0 && !hasNotes) {
    return {
      error: 'Belum ada bukti foto atau catatan yang tersimpan pada form absensi ini.',
    };
  }

  // Generate signed URLs for attachments
  const paths = allAttach.map((a) => a.storage_path);
  const signedMap = new Map<string, string>();
  if (paths.length > 0) {
    const { data: signedData } = await supabase.storage
      .from('evidence')
      .createSignedUrls(paths, 3600);

    for (const item of signedData ?? []) {
      if (item.signedUrl && item.path) {
        signedMap.set(item.path, item.signedUrl);
      }
    }
  }

  const mulaiAtt = allAttach.find((a) => a.kind === 'mulai');
  const selesaiAtt = allAttach.find((a) => a.kind === 'selesai');
  const aktivitasAtts = allAttach.filter((a) => a.kind === 'aktivitas');
  const ticketAtts = allAttach.filter((a) => a.kind === 'ticket');

  const item: PdfAttendanceItem = {
    work_date: att.work_date,
    shift_type: att.shift_type as ShiftType,
    job_type: (att.job_type as JobType) || 'marketer',
    author_name: authorName,
    note: att.note,
    mulaiUrl: mulaiAtt ? signedMap.get(mulaiAtt.storage_path) ?? null : null,
    selesaiUrl: selesaiAtt ? signedMap.get(selesaiAtt.storage_path) ?? null : null,
    aktivitasUrls: aktivitasAtts
      .map((a) => signedMap.get(a.storage_path))
      .filter((url): url is string => !!url),
    ticketUrls: ticketAtts
      .map((a) => signedMap.get(a.storage_path))
      .filter((url): url is string => !!url),
  };

  return { data: item };
}

export async function changeAttendanceOfficerAction(
  attendanceId: string,
  newUserId: string | null,
  date: string,
  shift: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const supabase = await createClient();
    const { isMaster } = await getCurrentUserProfile();

    const resolvedAttendanceId = attendanceId;
    if (!resolvedAttendanceId) {
      return {
        success: false,
        error: 'Belum ada data absensi pada slot ini untuk dialihkan.',
      };
    }

    if (!isMaster) {
      return {
        success: false,
        error: 'Akses ditolak. Hanya Akun Master yang berhak merubah petugas piket.',
      };
    }

    const isUnassigning = !newUserId || newUserId === 'none' || newUserId === '';

    if (!isUnassigning) {
      // Pastikan user baru ada di profiles
      const { data: targetUser, error: userError } = await supabase
        .from('profiles')
        .select('id, full_name, email')
        .eq('id', newUserId)
        .maybeSingle();

      if (userError || !targetUser) {
        return { success: false, error: 'User petugas yang dipilih tidak ditemukan.' };
      }
    }

    const targetUserId = isUnassigning ? null : newUserId;

    const updateData: {
      user_id: string | null;
      updated_at: string;
      device_id?: string | null;
      device_info?: string | null;
    } = {
      user_id: targetUserId,
      updated_at: new Date().toISOString(),
      device_id: null,
      device_info: null,
    };

    const { error: updateError } = await supabase
      .from('attendances')
      .update(updateData)
      .eq('id', resolvedAttendanceId);

    if (updateError) {
      if (updateError.message.includes('not-null') || updateError.message.includes('null value in column')) {
        return {
          success: false,
          error: 'Kolom user_id di database belum mengizinkan nilai NULL. Silakan jalankan script migration_nullable_officer.sql di Supabase SQL Editor.',
        };
      }
      return { success: false, error: updateError.message };
    }

    // Update attachments user_id agar sinkron jika dialihkan ke user baru
    if (targetUserId) {
      await supabase
        .from('attachments')
        .update({ user_id: targetUserId })
        .eq('attendance_id', resolvedAttendanceId);
    }

    revalidatePath(`/absen/${date}/${shift}`);
    revalidatePath('/');
    revalidatePath('/riwayat');

    return { success: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Terjadi kesalahan sistem.';
    return { success: false, error: msg };
  }
}
