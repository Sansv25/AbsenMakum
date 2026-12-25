'use server';

import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { isMissingWalletColumnError, readFallbackWalletsMap } from '@/lib/data/wallet-store';
import { getScheduleSettingKey } from '@/lib/schedule/types';
import type { ShiftType, AppRole } from '@/lib/supabase/types';
import type { PdfAttendanceItem } from '@/lib/pdf';

export async function fetchExportData(
  startDate: string,
  endDate: string,
  filterMode: 'complete_only' | 'all_with_photos'
): Promise<{ data: PdfAttendanceItem[]; error?: string }> {
  // Validate range <= 31 days
  const start = new Date(startDate);
  const end = new Date(endDate);
  const diffDays = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;

  if (diffDays <= 0) {
    return { data: [], error: 'Tanggal mulai harus lebih awal dari tanggal selesai.' };
  }
  if (diffDays > 31) {
    return { data: [], error: 'Rentang tanggal maksimal 31 hari agar memori aman.' };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { data: [], error: 'Tidak terautentikasi' };

  // Security check: Hanya pengguna dengan akses piket (Owner, Admin Piket, Senior, Petugas Piket) yang diizinkan mengekspor dokumen piket
  const { isMaster, canAccessPiket } = await getCurrentUserProfile();
  if (!isMaster && !canAccessPiket) {
    return { data: [], error: 'Hanya Petugas Piket, Senior, Admin Piket, atau Owner yang diizinkan mengekspor dokumen dokumentasi piket.' };
  }

  // Fetch attendances in range
  const { data: attendances, error: attError } = await supabase
    .from('attendances')
    .select('*')
    .gte('work_date', startDate)
    .lte('work_date', endDate)
    .order('work_date', { ascending: true });

  if (attError) {
    return { data: [], error: attError.message };
  }

  if (!attendances || attendances.length === 0) {
    return { data: [] };
  }

  const attendanceIds = attendances.map((a) => a.id);
  const coveredScheduleKeys = Array.from(
    new Set(attendances.map((a) => getScheduleSettingKey(a.work_date.slice(0, 7))))
  );

  // Fetch attachments + holidays + redDates jadwal piket untuk penentuan tarif hari libur
  const [{ data: attachments, error: attachError }, { data: holidaysData }, { data: scheduleRows }] =
    await Promise.all([
      supabase
        .from('attachments')
        .select('*')
        .in('attendance_id', attendanceIds)
        .order('sort_order', { ascending: true }),
      supabase
        .from('holidays')
        .select('holiday_date')
        .gte('holiday_date', startDate)
        .lte('holiday_date', endDate),
      coveredScheduleKeys.length > 0
        ? supabase.from('ticketing_settings').select('value').in('key', coveredScheduleKeys)
        : Promise.resolve({ data: [] }),
    ]);

  if (attachError) {
    return { data: [], error: attachError.message };
  }

  const holidayDateSet = new Set<string>(
    ((holidaysData ?? []) as Array<{ holiday_date: string }>).map((h) => h.holiday_date)
  );
  for (const row of (scheduleRows ?? []) as Array<{ value?: { redDates?: unknown } }>) {
    const redDates = Array.isArray(row?.value?.redDates) ? row.value.redDates : [];
    for (const rd of redDates) {
      const ds = String(rd || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(ds)) {
        holidayDateSet.add(ds);
      }
    }
  }

  // Pre-generate signed URLs for all attachments
  const signedUrlMap = new Map<string, string>();
  const paths = (attachments ?? []).map((a) => a.storage_path);
  if (paths.length > 0) {
    const { data: signedData } = await supabase.storage
      .from('evidence')
      .createSignedUrls(paths, 3600);

    for (const item of signedData ?? []) {
      if (item.path && item.signedUrl) {
        signedUrlMap.set(item.path, item.signedUrl);
      }
    }
  }

  // Group by attendance
  const attachByAttendance = new Map<string, typeof attachments>();
  for (const att of attachments ?? []) {
    if (!attachByAttendance.has(att.attendance_id)) {
      attachByAttendance.set(att.attendance_id, []);
    }
    attachByAttendance.get(att.attendance_id)!.push(att);
  }

  // Fetch officer profiles for attendances and attachment uploaders
  const userIds = Array.from(
    new Set([
      ...attendances.map((a) => a.user_id).filter((id): id is string => !!id),
      ...(attachments ?? []).map((a) => a.user_id).filter((id): id is string => !!id),
    ])
  );

  const profileMap = new Map<
    string,
    {
      name: string;
      roles: AppRole[];
      walletProvider: string | null;
      walletNumber: string | null;
    }
  >();
  if (userIds.length > 0) {
    const fallbackWallets = await readFallbackWalletsMap(supabase);

    let profileRows: Array<{
      id: string;
      full_name?: string | null;
      email?: string | null;
      role?: string | null;
      roles?: AppRole[] | null;
      wallet_provider?: string | null;
      wallet_number?: string | null;
    }> = [];

    const { data: profilesWithWallet, error: profErr } = await supabase
      .from('profiles')
      .select('id, full_name, email, role, roles, wallet_provider, wallet_number')
      .in('id', userIds);

    if (profErr && isMissingWalletColumnError(profErr)) {
      const { data: profilesBasic } = await supabase
        .from('profiles')
        .select('id, full_name, email, role, roles')
        .in('id', userIds);
      profileRows = (profilesBasic ?? []) as typeof profileRows;
    } else {
      profileRows = (profilesWithWallet ?? []) as typeof profileRows;
    }

    for (const p of profileRows) {
      const resolvedRoles: AppRole[] =
        Array.isArray(p.roles) && p.roles.length > 0
          ? (p.roles as AppRole[])
          : p.role === 'master'
            ? ['admin']
            : ['magang'];
      const fb = fallbackWallets[p.id];
      const walletProvider = p.wallet_provider ?? fb?.wallet_provider ?? null;
      const walletNumber = p.wallet_number ?? fb?.wallet_number ?? null;

      profileMap.set(p.id, {
        name: p.full_name?.trim() || p.email || 'Petugas',
        roles: resolvedRoles,
        walletProvider,
        walletNumber,
      });
    }
  }

  // Sort attendances by date ascending, then 'pagi' before 'malam'
  const sorted = [...attendances].sort((a, b) => {
    if (a.work_date !== b.work_date) {
      return a.work_date.localeCompare(b.work_date);
    }
    return a.shift_type === 'pagi' ? -1 : 1;
  });

  const result: PdfAttendanceItem[] = [];

  for (const att of sorted) {
    const list = attachByAttendance.get(att.id) ?? [];
    const mulai = list.find((a) => a.kind === 'mulai');
    const selesai = list.find((a) => a.kind === 'selesai');
    const aktivitas = list.filter((a) => a.kind === 'aktivitas');
    const tickets = list.filter((a) => a.kind === 'ticket');

    const mulaiUrl = mulai ? (signedUrlMap.get(mulai.storage_path) ?? null) : null;
    const selesaiUrl = selesai ? (signedUrlMap.get(selesai.storage_path) ?? null) : null;
    const aktivitasUrls = aktivitas
      .map((a) => signedUrlMap.get(a.storage_path) ?? null)
      .filter((url): url is string => !!url);
    const ticketUrls = tickets
      .map((t) => signedUrlMap.get(t.storage_path) ?? null)
      .filter((url): url is string => !!url);

    const hasMulai = !!mulaiUrl;
    const hasSelesai = !!selesaiUrl;
    const hasAnyPhoto = hasMulai || hasSelesai || aktivitasUrls.length > 0 || ticketUrls.length > 0;

    if (filterMode === 'complete_only') {
      if (!hasMulai || !hasSelesai || aktivitasUrls.length < 2) continue;
    } else {
      if (!hasAnyPhoto) continue;
    }

    // Tentukan petugas utama secara konsisten:
    // prioritaskan att.user_id jika ikut mengunggah foto, jika tidak gunakan pengunggah terbanyak
    const uploaderUserIds = list.map((a) => a.user_id).filter((id): id is string => !!id);
    let primaryAuthorId: string | undefined = att.user_id || undefined;
    if (uploaderUserIds.length > 0) {
      if (att.user_id && uploaderUserIds.includes(att.user_id)) {
        primaryAuthorId = att.user_id;
      } else {
        const counts = new Map<string, number>();
        for (const uid of uploaderUserIds) {
          counts.set(uid, (counts.get(uid) || 0) + 1);
        }
        primaryAuthorId = [...uploaderUserIds].sort(
          (a, b) => (counts.get(b) || 0) - (counts.get(a) || 0)
        )[0];
      }
    }

    const primaryProfile = primaryAuthorId ? profileMap.get(primaryAuthorId) : undefined;
    const authorName = primaryProfile?.name;
    const authorRoles = primaryProfile?.roles ?? [];

    const [wy, wm, wd] = att.work_date.split('-').map(Number);
    const dow = new Date(Date.UTC(wy, wm - 1, wd)).getUTCDay();
    const isHolidayOrWeekend = dow === 0 || dow === 6 || holidayDateSet.has(att.work_date);

    result.push({
      work_date: att.work_date,
      shift_type: att.shift_type as ShiftType,
      job_type: att.job_type,
      is_holiday: isHolidayOrWeekend,
      note: att.note,
      author_id: primaryAuthorId,
      author_name: authorName,
      author_roles: authorRoles,
      author_wallet_provider: primaryProfile?.walletProvider ?? null,
      author_wallet_number: primaryProfile?.walletNumber ?? null,
      mulaiUrl,
      selesaiUrl,
      aktivitasUrls,
      ticketUrls,
    });
  }

  return { data: result };
}
