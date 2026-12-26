import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { todayWITA, formatIndonesia, getDatesInMonth, toYearMonth } from '@/lib/dates';
import { getRequiredShifts, shiftLabel, JOB_TYPES, jobLabel, type JobType } from '@/lib/shifts';
import Link from 'next/link';
import type { Holiday, Attendance, Attachment, ShiftType } from '@/lib/supabase/types';
import {
  CalendarCheck,
  AlertCircle,
  Circle,
  ChevronLeft,
  ChevronRight,
  User,
  ClipboardList,
  Home,
  Clock,
  Lock,
  ArrowLeftRight,
  CalendarDays,
} from 'lucide-react';
import {
  PIKET_WA_REMINDER_SETTING_KEY,
  SCHEDULE_SWAPS_SETTING_KEY,
  buildSlotAccessKey,
  getScheduleAccessForSlots,
  getSchedulePlanVsRealization,
  getUpcomingScheduleForUser,
  normalizeMonthlyScheduleRow,
  normalizeScheduleSwaps,
} from '@/lib/schedule/attendance-lock';
import {
  SCHEDULE_ROSTER_SETTING_KEY,
  SHIFT_LEGEND_SETTING_KEY,
  getScheduleSettingKey,
} from '@/lib/schedule/types';
import { RekapPiketSection } from './rekap-piket-section';

export const dynamic = 'force-dynamic';

interface DashboardPageProps {
  searchParams: Promise<{ month?: string }>;
}

export default async function DashboardPage({ searchParams }: DashboardPageProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const profile = await getCurrentUserProfile();
  if (!profile.canAccessPiket) {
    if (profile.isTiket && !profile.isMagang) {
      redirect('/ticketing');
    }
    redirect('/absen-chat');
  }

  const today = todayWITA();
  const params = await searchParams;
  const currentMonth = params.month && /^\d{4}-\d{2}$/.test(params.month)
    ? params.month
    : toYearMonth(today);

  // Calculate previous and next months
  const [currentY, currentM] = currentMonth.split('-').map(Number);
  const prevDate = new Date(Date.UTC(currentY, currentM - 2, 1));
  const nextDate = new Date(Date.UTC(currentY, currentM, 1));
  const prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
  const nextMonthStr = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, '0')}`;

  // Ambil holidays terbatas pada rentang bulan terpilih + 7 hari ke depan dari hari ini
  const [ty0, tm0, td0] = today.split('-').map(Number);
  const upcomingEndStr = new Date(Date.UTC(ty0, tm0 - 1, td0 + 6)).toISOString().slice(0, 10);
  const minHolidayDate = `${currentMonth}-01` < today ? `${currentMonth}-01` : today;
  const maxHolidayDate = `${nextMonthStr}-01` > upcomingEndStr ? `${nextMonthStr}-01` : upcomingEndStr;

  const { data: holidaysData } = await supabase
    .from('holidays')
    .select('id, user_id, holiday_date, name, created_at')
    .gte('holiday_date', minHolidayDate)
    .lte('holiday_date', maxHolidayDate);

  const holidays = (holidaysData ?? []) as Holiday[];
  const holidaySet = new Set(holidays.map((h) => h.holiday_date));
  const holidayMap = new Map(holidays.map((h) => [h.holiday_date, h.name]));

  // Ambil semua absensi bulan terpilih
  const { data: attendancesData } = await supabase
    .from('attendances')
    .select('id, work_date, shift_type, job_type, note, created_at, updated_at, user_id')
    .gte('work_date', `${currentMonth}-01`)
    .lt('work_date', `${nextMonthStr}-01`);

  const attendances = (attendancesData ?? []) as Attendance[];

  // Ambil attachments untuk semua absensi bulan ini
  const attendanceIds = attendances.map((a) => a.id);
  const { data: attachmentsData } = attendanceIds.length > 0
    ? await supabase
        .from('attachments')
        .select('id, attendance_id, kind, user_id')
        .in('attendance_id', attendanceIds)
    : { data: [] };

  // Map: attendanceId -> list of attachments
  const attachByAttendance = new Map<string, Attachment[]>();
  for (const att of (attachmentsData ?? []) as Attachment[]) {
    if (!attachByAttendance.has(att.attendance_id)) {
      attachByAttendance.set(att.attendance_id, []);
    }
    attachByAttendance.get(att.attendance_id)!.push(att);
  }

  // Ambil semua profil petugas aktif untuk kartu absensi & tabel rekapitulasi piket
  type ProfileSummary = {
    id: string;
    full_name: string | null;
    email: string | null;
    phone?: string | null;
    role: string;
    roles?: string[];
    is_approved?: boolean;
    exclude_from_recap?: boolean;
  };

  let allProfilesList: ProfileSummary[] = [];

  try {
    const { data: pRecapData, error: pRecapErr } = await supabase
      .from('profiles')
      .select('id, full_name, email, phone, role, roles, is_approved, exclude_from_recap')
      .eq('is_approved', true);

    if (pRecapErr) {
      const { data: pFbData } = await supabase
        .from('profiles')
        .select('id, full_name, email, phone, role, is_approved, exclude_from_recap')
        .eq('is_approved', true);
      allProfilesList = (pFbData ?? []) as ProfileSummary[];
    } else {
      allProfilesList = (pRecapData ?? []) as ProfileSummary[];
    }
  } catch {
    allProfilesList = [];
  }

  const profileMap = new Map<string, string>();
  for (const p of allProfilesList) {
    const displayName = p.full_name?.trim() || p.email?.split('@')[0] || 'Petugas';
    profileMap.set(p.id, displayName);
  }

  // Map: "date-shift-job" -> { status, id, userId, authorName }
  const attendanceMap = new Map<
    string,
    { status: string; id: string; userId?: string | null; authorName?: string | null }
  >();
  for (const a of attendances) {
    const list = attachByAttendance.get(a.id) ?? [];
    const hasMulai = list.some((att) => att.kind === 'mulai');
    const hasSelesai = list.some((att) => att.kind === 'selesai');
    const aktivitasCount = list.filter((att) => att.kind === 'aktivitas').length;

    let status = 'kosong';
    if (hasMulai && hasSelesai && aktivitasCount >= 2) {
      status = 'lengkap';
    } else if (hasMulai || hasSelesai || aktivitasCount > 0 || (a.note && a.note.trim().length > 0)) {
      status = 'sebagian';
    }

    // Tentukan petugas sebenarnya: jika ada foto, utamakan akun yang mengunggah foto
    const actualOfficerId = list.length > 0
      ? (list.find((att) => att.user_id)?.user_id ?? a.user_id)
      : a.user_id;

    // Nama petugas HANYA diambil jika shift pekerjaan ini tidak kosong (form piket terisi)
    const authorName = (status !== 'kosong' && actualOfficerId) ? (profileMap.get(actualOfficerId) ?? null) : null;
    attendanceMap.set(`${a.work_date}-${a.shift_type}-${a.job_type || 'marketer'}`, {
      status,
      id: a.id,
      userId: status !== 'kosong' ? actualOfficerId : null,
      authorName,
    });
  }

  // Filter piket akun yang sedang login di bulan ini (HANYA yang benar-benar pernah diisi / status !== 'kosong')
  const myAttendances = attendances
    .filter((a) => {
      const list = attachByAttendance.get(a.id) ?? [];
      const actualOfficerId = list.length > 0
        ? (list.find((att) => att.user_id)?.user_id ?? a.user_id)
        : a.user_id;
      if (actualOfficerId !== user.id) return false;
      const key = `${a.work_date}-${a.shift_type}-${a.job_type || 'marketer'}`;
      const itemStatus = attendanceMap.get(key)?.status ?? 'kosong';
      return itemStatus !== 'kosong';
    })
    .sort((a, b) => b.work_date.localeCompare(a.work_date) || (b.shift_type === 'malam' ? 1 : -1));

  const myUniqueDatesCount = new Set(myAttendances.map((a) => a.work_date)).size;

  // Hari ini data — muat ticketing_settings sekali dan reuse hasil query bulan ini
  const settingKeysNeeded = Array.from(
    new Set([
      SHIFT_LEGEND_SETTING_KEY,
      SCHEDULE_ROSTER_SETTING_KEY,
      PIKET_WA_REMINDER_SETTING_KEY,
      SCHEDULE_SWAPS_SETTING_KEY,
      getScheduleSettingKey(currentMonth),
      getScheduleSettingKey(toYearMonth(today)),
      getScheduleSettingKey(toYearMonth(upcomingEndStr)),
    ])
  );
  const { data: sharedSettingsRows } = await supabase
    .from('ticketing_settings')
    .select('key, value')
    .in('key', settingKeysNeeded);

  const sharedSettingsMap = new Map(
    ((sharedSettingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [
      r.key,
      r.value,
    ])
  );

  // Gabungkan redDates dari Jadwal Piket agar tanggal merah di jadwal juga membuka Shift Pagi di Dashboard & Kalender
  for (const ym of Array.from(new Set([currentMonth, toYearMonth(today)]))) {
    const monthSched = normalizeMonthlyScheduleRow(
      ym,
      sharedSettingsMap.get(getScheduleSettingKey(ym)),
      null
    );
    for (const rd of monthSched.redDates) {
      holidaySet.add(rd);
      if (!holidayMap.has(rd)) {
        holidayMap.set(rd, 'Tanggal Merah (Jadwal Piket)');
      }
    }
  }

  const baseRequiredShiftsToday = getRequiredShifts(today, holidaySet);

  const prefetchedSchedule = {
    settingsMap: sharedSettingsMap,
    profiles: allProfilesList.map((p) => ({
      ...p,
      phone: p.phone ?? null,
    })),
    holidays,
    attendances: attendances as Array<{
      id: string;
      work_date: string;
      shift_type: ShiftType;
      job_type: JobType;
      note: string | null;
    }>,
    attachments: ((attachmentsData ?? []) as Attachment[]).map((at) => ({
      attendance_id: at.attendance_id,
      kind: at.kind,
    })),
    attendanceMonth: currentMonth,
  };

  const [
    scheduleAccessTodayMap,
    upcomingMyShifts,
    scheduleRealization,
  ] = await Promise.all([
    getScheduleAccessForSlots(
      (['pagi', 'malam'] as const).flatMap((shift) =>
        JOB_TYPES.map((job) => ({ workDate: today, shiftType: shift, jobType: job }))
      ),
      profile,
      supabase,
      prefetchedSchedule
    ),
    getUpcomingScheduleForUser(profile, today, 7, supabase, prefetchedSchedule),
    getSchedulePlanVsRealization(currentMonth, today, supabase, prefetchedSchedule),
  ]);

  const hasScheduledPagiToday = JOB_TYPES.some(
    (job) => scheduleAccessTodayMap.get(buildSlotAccessKey(today, 'pagi', job))?.hasScheduleAssignment
  );
  const requiredShiftsToday =
    hasScheduledPagiToday && !baseRequiredShiftsToday.includes('pagi')
      ? (['pagi', ...baseRequiredShiftsToday] as ShiftType[])
      : baseRequiredShiftsToday;
  const allSwaps = normalizeScheduleSwaps(sharedSettingsMap.get(SCHEDULE_SWAPS_SETTING_KEY));
  const openSwapsCount = allSwaps.filter((s) => s.status === 'open').length;
  const pendingAdminSwapsCount = allSwaps.filter((s) => s.status === 'pending').length;
  const isHolidayToday = holidaySet.has(today);
  const [ty, tm, td] = today.split('-').map(Number);
  const dowToday = new Date(Date.UTC(ty, tm - 1, td)).getUTCDay();
  const isWeekendToday = dowToday === 0 || dowToday === 6;

  let dayTypeLabel = 'Hari Kerja';
  if (isHolidayToday) dayTypeLabel = `Tanggal Merah — ${holidayMap.get(today)}`;
  else if (isWeekendToday) dayTypeLabel = 'Akhir Pekan';

  const datesInMonth = getDatesInMonth(currentMonth);

  return (
    <div className="max-w-2xl mx-auto p-3.5 sm:p-4 md:p-6 space-y-5 sm:space-y-6 w-full min-w-0 overflow-x-hidden">
      {/* Header Halaman: Dashboard Absen Piket */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-1">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <Home className="h-6 w-6 text-blue-600 dark:text-blue-400 flex-shrink-0" />
            Dashboard Absen Piket
          </h1>
          <p className="text-xs sm:text-sm text-gray-500 dark:text-slate-400 mt-1">
            Pemantauan &amp; pelaporan kehadiran tugas piket shift harian (Shift Pagi &amp; Malam)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs px-3 py-1 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-semibold rounded-full border border-indigo-200 dark:border-indigo-800 flex items-center gap-1.5 shadow-2xs">
            <Clock className="h-3.5 w-3.5" />
            Shift Pagi &amp; Malam
          </span>
        </div>
      </div>

      {(openSwapsCount > 0 || (profile.isMaster && pendingAdminSwapsCount > 0)) && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
          <div className="flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
            <ArrowLeftRight className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-sm">
                {profile.isMaster && pendingAdminSwapsCount > 0
                  ? `${pendingAdminSwapsCount} Pengajuan Tukar Jadwal Menunggu Persetujuan`
                  : `${openSwapsCount} Shift Terbuka Sedang Mencari Pengganti`}
              </p>
              <p className="text-amber-800 dark:text-amber-300 mt-0.5">
                {openSwapsCount > 0 && profile.isMaster && pendingAdminSwapsCount > 0
                  ? `Terdapat juga ${openSwapsCount} shift lepas terbuka dari rekan piket.`
                  : profile.isMaster
                  ? 'Buka halaman Jadwal Piket untuk menyetujui atau menolak pengajuan.'
                  : 'Ada rekan yang melepas shift piket. Anda bisa membantu mengambilnya jika bersedia.'}
              </p>
            </div>
          </div>
          <Link
            href="/schedule"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold shrink-0 transition"
          >
            <span>Buka Jadwal Piket</span>
          </Link>
        </div>
      )}

      {/* Kartu Hari Ini */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 p-4 sm:p-5">
        <div className="mb-4">
          <p className="text-xs uppercase tracking-wide text-gray-400 dark:text-slate-400 font-medium">Hari ini</p>
          <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100 mt-0.5">{formatIndonesia(today)}</h2>
          <span className={`inline-block mt-1 text-xs font-medium px-2 py-0.5 rounded-full ${
            isHolidayToday
              ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-800'
              : isWeekendToday
              ? 'bg-yellow-100 dark:bg-yellow-950/60 text-yellow-700 dark:text-yellow-400 border border-yellow-200 dark:border-yellow-800'
              : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300 border border-gray-200 dark:border-slate-700'
          }`}>
            {dayTypeLabel}
          </span>
        </div>

        <div className="space-y-4">
          {requiredShiftsToday.map((shift) => {
            return (
              <div
                key={shift}
                className="rounded-2xl border border-gray-100 dark:border-slate-800 bg-gray-50/70 dark:bg-slate-800/40 p-4 space-y-3"
              >
                <div className="flex items-center justify-between border-b border-gray-200/60 dark:border-slate-700/60 pb-2">
                  <p className="font-bold text-gray-900 dark:text-slate-100 text-sm">{shiftLabel(shift)}</p>
                  <span className="text-[11px] text-gray-500 dark:text-slate-400 font-medium">3 Pekerjaan</span>
                </div>

                <div className="grid grid-cols-1 gap-3">
                  {JOB_TYPES.map((job) => {
                    const key = `${today}-${shift}-${job}`;
                    const att = attendanceMap.get(key);
                    const status = att?.status ?? 'kosong';
                    const slotAccess = scheduleAccessTodayMap.get(
                      buildSlotAccessKey(today, shift, job)
                    );
                    const hasScheduled = Boolean(slotAccess?.hasScheduleAssignment);
                    const isScheduleLocked = Boolean(slotAccess && !slotAccess.isAllowed);
                    const scheduledNames =
                      slotAccess?.assignedOfficers
                        .map((o) => `${o.memberName} (${o.shiftCode})`)
                        .join(', ') ?? '';

                    return (
                      <div
                        key={job}
                        className={`flex flex-col sm:flex-row sm:items-center justify-between p-3.5 sm:p-4 rounded-xl bg-white dark:bg-slate-900 border shadow-xs gap-3 sm:gap-4 ${
                          isScheduleLocked
                            ? 'border-amber-200/80 dark:border-amber-900/60 bg-amber-50/20 dark:bg-slate-900'
                            : 'border-gray-100 dark:border-slate-800'
                        }`}
                      >
                        {/* Baris Atas Mobile / Kiri Desktop: Ikon + Nama Pekerjaan + Nama Petugas */}
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="mt-0.5 shrink-0">
                            <StatusIcon status={status} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap min-w-0">
                              <p className="font-semibold text-gray-900 dark:text-slate-100 text-sm sm:text-base">
                                {jobLabel(job)}
                              </p>
                              {hasScheduled && (
                                <span
                                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1 border max-w-full ${
                                    slotAccess?.isAssignedUser
                                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                      : isScheduleLocked
                                      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                                      : 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                                  }`}
                                  title={`Jadwal Piket: ${scheduledNames}`}
                                >
                                  {isScheduleLocked ? (
                                    <Lock className="h-3 w-3 flex-shrink-0" />
                                  ) : (
                                    <CalendarDays className="h-3 w-3 flex-shrink-0" />
                                  )}
                                  <span className="truncate">
                                    {slotAccess?.isAssignedUser
                                      ? `Jadwal Anda (${slotAccess.assignedOfficers
                                          .filter((o) => o.isCurrentUser)
                                          .map((o) => o.shiftCode)
                                          .join(', ')})`
                                      : `Jadwal: ${scheduledNames}`}
                                  </span>
                                </span>
                              )}
                              {status !== 'kosong' && att?.authorName && (
                                <span
                                  className="text-xs font-medium text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1.5 max-w-full"
                                  title={`Petugas: ${att.authorName}`}
                                >
                                  <User className="h-3 w-3 flex-shrink-0" />
                                  <span className="truncate">{att.authorName}</span>
                                </span>
                              )}
                            </div>
                            <p className={`text-xs capitalize font-medium ${statusColor(status)} mt-1 sm:mt-0.5`}>
                              <span className="sm:hidden text-gray-400 dark:text-slate-500 font-normal">Status: </span>
                              {status}
                              {isScheduleLocked ? ' • Terkunci' : ''}
                            </p>
                          </div>
                        </div>

                        {/* Baris Bawah Mobile (Full width grid agar rapi & tidak keluar card) */}
                        <div className="pt-2.5 sm:pt-0 border-t border-gray-100 dark:border-slate-800/80 sm:border-0 shrink-0 w-full sm:w-auto">
                          <div
                            className={
                              isScheduleLocked
                                ? 'grid grid-cols-2 sm:flex sm:items-center gap-2 w-full sm:w-auto'
                                : 'flex sm:items-center w-full sm:w-auto'
                            }
                          >
                            {isScheduleLocked && (
                              <Link
                                href={`/schedule?swapDate=${today}&swapShift=${shift}&swapJob=${job}&mode=replace`}
                                className="text-xs font-semibold px-2.5 sm:px-3 py-2 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/50 dark:hover:bg-amber-900/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 rounded-xl transition-colors min-h-[38px] inline-flex items-center justify-center gap-1.5 text-center"
                                title="Ajukan tukar jadwal atau ganti petugas piket"
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">Tukar / Ganti</span>
                              </Link>
                            )}
                            <Link
                              href={`/absen/${today}/${shift}?job=${job}`}
                              className={`text-xs font-semibold px-3 sm:px-4 py-2 rounded-xl shadow-xs transition-colors min-h-[38px] flex items-center justify-center gap-1.5 w-full sm:w-auto ${
                                isScheduleLocked
                                  ? 'bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                                  : 'bg-blue-600 hover:bg-blue-700 text-white'
                              }`}
                            >
                              {isScheduleLocked && <Lock className="h-3.5 w-3.5 shrink-0" />}
                              <span className="truncate">
                                {isScheduleLocked
                                  ? 'Terkunci'
                                  : status === 'kosong'
                                  ? 'Isi Absen'
                                  : 'Lihat / Edit'}
                              </span>
                            </Link>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Kartu Jadwal Mendatang Saya (7 Hari ke Depan dari Jadwal Piket) */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-gray-100 dark:border-slate-800 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <h3 className="font-bold text-gray-900 dark:text-slate-100 text-sm sm:text-base">
                Jadwal Piket Saya (7 Hari ke Depan)
              </h3>
            </div>
            <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
              Otomatis tersinkron dari Jadwal Piket sesuai akun email Anda
            </p>
          </div>
          <Link
            href="/schedule"
            className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline shrink-0"
          >
            Lihat Jadwal
          </Link>
        </div>

        {upcomingMyShifts.length === 0 ? (
          <div className="py-4 text-center text-xs text-gray-500 dark:text-slate-400 bg-gray-50/70 dark:bg-slate-800/40 rounded-xl border border-dashed border-gray-200 dark:border-slate-700">
            Tidak ada jadwal piket terjadwal untuk akun Anda dalam 7 hari ke depan.
          </div>
        ) : (
          <div className="space-y-2">
            {upcomingMyShifts.map((item) => {
              const isTodayItem = item.dateStr === today;
              const primaryShift = item.shifts[0] ?? 'malam';
              return (
                <div
                  key={`${item.dateStr}-${item.shiftCode}`}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl border text-xs ${
                    isTodayItem
                      ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800/70'
                      : 'bg-gray-50/70 dark:bg-slate-800/40 border-gray-100 dark:border-slate-800'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-gray-900 dark:text-slate-100">
                        {isTodayItem ? `Hari Ini (${formatIndonesia(item.dateStr)})` : formatIndonesia(item.dateStr)}
                      </span>
                      <span className="px-2 py-0.5 rounded-md font-extrabold text-[11px] bg-indigo-600 text-white">
                        {item.shiftCode}
                      </span>
                      <span className="text-[11px] text-gray-600 dark:text-slate-300 font-medium">
                        {item.shiftLabel} ({jobLabel(item.jobType)})
                      </span>
                      {item.isHoliday && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800">
                          {item.holidayName || 'Hari Libur'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 w-full sm:w-auto sm:shrink-0 justify-end">
                    <Link
                      href={`/schedule?swapDate=${item.dateStr}&swapShift=${primaryShift}&swapJob=${item.jobType}`}
                      className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-800 font-semibold"
                    >
                      <ArrowLeftRight className="h-3 w-3 shrink-0" />
                      <span>Tukar / Ganti</span>
                    </Link>
                    {isTodayItem && (
                      <Link
                        href={`/absen/${item.dateStr}/${primaryShift}?job=${item.jobType}`}
                        className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold"
                      >
                        <span>{item.status === 'kosong' ? 'Isi Absen' : 'Lihat Absen'}</span>
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Kartu Jadwal & Riwayat Piket Akun Saya */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 dark:border-slate-800 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <ClipboardList className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <h3 className="font-bold text-gray-900 dark:text-slate-100 text-sm sm:text-base">
                Riwayat Kehadiran Piket Saya
              </h3>
            </div>
            <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
              Daftar tanggal dan shift piket yang Anda tangani pada bulan{' '}
              {new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
                new Date(`${currentMonth}-01`)
              )}.
            </p>
          </div>

          <div className="inline-flex items-center gap-2 bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 px-3 py-1.5 rounded-xl self-start sm:self-auto">
            <span className="text-xs font-semibold text-blue-700 dark:text-blue-300">
              Total: <strong>{myAttendances.length}</strong> Pekerjaan • <strong>{myUniqueDatesCount}</strong> Hari
            </span>
          </div>
        </div>

        {myAttendances.length === 0 ? (
          <div className="text-center py-6 px-4 bg-gray-50/60 dark:bg-slate-800/40 rounded-xl border border-dashed border-gray-200 dark:border-slate-700">
            <p className="text-xs text-gray-500 dark:text-slate-400 font-medium">
              Belum ada catatan piket untuk akun Anda di bulan ini.
            </p>
            <p className="text-[11px] text-gray-400 dark:text-slate-500 mt-1">
              Pilih shift hari ini di atas atau pilih tanggal pada kalender di bawah untuk mulai mengisi absen.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="divide-y divide-gray-100 dark:divide-slate-800">
              {myAttendances.map((att) => {
                const job = (att.job_type || 'marketer') as JobType;
                const key = `${att.work_date}-${att.shift_type}-${job}`;
                const status = attendanceMap.get(key)?.status ?? 'sebagian';

                return (
                  <div
                    key={att.id}
                    className="py-2.5 sm:py-3 flex items-center justify-between gap-3 hover:bg-gray-50/50 dark:hover:bg-slate-800/30 px-2 rounded-xl transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <StatusIcon status={status} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-xs sm:text-sm text-gray-900 dark:text-slate-100">
                            {formatIndonesia(att.work_date)}
                          </span>
                          <span className="text-[10px] font-medium bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300 px-2 py-0.5 rounded-full border border-gray-200 dark:border-slate-700 whitespace-nowrap">
                            {shiftLabel(att.shift_type)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 text-xs">
                          <span className="text-blue-600 dark:text-blue-400 font-semibold text-[11px]">
                            {jobLabel(job)}
                          </span>
                          <span className="text-gray-300 dark:text-slate-600">•</span>
                          <span className={`text-[11px] capitalize font-medium ${statusColor(status)}`}>
                            {status}
                          </span>
                        </div>
                      </div>
                    </div>

                    <Link
                      href={`/absen/${att.work_date}/${att.shift_type}?job=${job}`}
                      className="shrink-0 text-xs font-semibold px-3 py-1.5 bg-gray-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/50 text-gray-800 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 border border-gray-200 dark:border-slate-700 rounded-xl transition-colors min-h-[32px] flex items-center gap-1 whitespace-nowrap"
                    >
                      <span>Buka Form</span>
                      <ChevronRight className="h-3 w-3" />
                    </Link>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Kalender Bulanan */}
      <section className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 p-4 sm:p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-semibold text-gray-900 dark:text-slate-100 capitalize">
            {new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
              new Date(`${currentMonth}-01`)
            )}
          </h3>

          <div className="flex items-center gap-1">
            <Link
              href={`/?month=${prevMonthStr}`}
              className="p-2 text-gray-500 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-100 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
              aria-label="Bulan sebelumnya"
            >
              <ChevronLeft className="h-5 w-5" />
            </Link>
            <Link
              href={`/?month=${nextMonthStr}`}
              className="p-2 text-gray-500 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-100 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
              aria-label="Bulan berikutnya"
            >
              <ChevronRight className="h-5 w-5" />
            </Link>
          </div>
        </div>

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-gray-500 dark:text-slate-400 mb-4 bg-gray-50 dark:bg-slate-800/60 p-2.5 rounded-xl border border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-green-500" />
            <span>Lengkap</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-yellow-400" />
            <span>Sebagian</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-red-400" />
            <span>Terlewat</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-gray-200 dark:bg-slate-700" />
            <span>Belum tiba</span>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-xs text-gray-400 dark:text-slate-500 mb-2">
          {['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'].map((d) => (
            <div key={d} className="font-semibold py-1">{d}</div>
          ))}
        </div>

        <CalendarGrid
          dates={datesInMonth}
          today={today}
          holidaySet={holidaySet}
          attendanceMap={attendanceMap}
        />
      </section>

      {/* Bagian Rekapitulasi Piket Petugas dengan Filter & Diagram */}
      <RekapPiketSection
        initialProfiles={allProfilesList}
        initialAttendances={attendances}
        initialAttachments={(attachmentsData ?? []) as Attachment[]}
        holidays={holidays}
        currentMonth={currentMonth}
        today={today}
        scheduleRealization={scheduleRealization}
      />
    </div>
  );
}

function StatusIcon({ status }: { status: string }) {
  if (status === 'lengkap') return <CalendarCheck className="h-5 w-5 text-green-600" />;
  if (status === 'sebagian') return <AlertCircle className="h-5 w-5 text-yellow-500" />;
  return <Circle className="h-5 w-5 text-gray-400" />;
}

function statusColor(status: string): string {
  if (status === 'lengkap') return 'text-green-600';
  if (status === 'sebagian') return 'text-yellow-600';
  return 'text-gray-400';
}

function CalendarGrid({
  dates,
  today,
  holidaySet,
  attendanceMap,
}: {
  dates: string[];
  today: string;
  holidaySet: Set<string>;
  attendanceMap: Map<string, { status: string; id: string }>;
}) {
  const firstDate = dates[0];
  const [fy, fm, fd] = firstDate.split('-').map(Number);
  const startDow = new Date(Date.UTC(fy, fm - 1, fd)).getUTCDay();

  const cells: (string | null)[] = [...Array(startDow).fill(null), ...dates];

  return (
    <div className="grid grid-cols-7 gap-1">
      {cells.map((dateStr, idx) => {
        if (!dateStr) return <div key={`empty-${idx}`} />;

        const [y, m, d] = dateStr.split('-').map(Number);
        const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
        const isWeekend = dow === 0 || dow === 6;
        const isHoliday = holidaySet.has(dateStr);
        const isOff = isWeekend || isHoliday;
        const isToday = dateStr === today;
        const isPast = dateStr < today;

        const requiredShifts = isOff ? ['pagi', 'malam'] : ['malam'];
        const statuses: string[] = [];
        for (const s of requiredShifts) {
          for (const j of JOB_TYPES) {
            statuses.push(attendanceMap.get(`${dateStr}-${s}-${j}`)?.status ?? 'kosong');
          }
        }

        let dotColor = 'bg-gray-200 dark:bg-slate-700';
        if (isPast || isToday) {
          if (statuses.every((s) => s === 'lengkap')) dotColor = 'bg-green-500';
          else if (statuses.some((s) => s !== 'kosong')) dotColor = 'bg-yellow-400';
          else if (isPast) dotColor = 'bg-red-400';
        }

        // Link directly to the primary required shift or first shift
        const targetShift = requiredShifts[0];

        return (
          <Link
            key={dateStr}
            href={`/absen/${dateStr}/${targetShift}`}
            className={`relative flex flex-col items-center py-2 rounded-xl text-xs transition-colors min-h-[48px] ${
              isToday
                ? 'bg-blue-50 dark:bg-blue-950/60 ring-2 ring-blue-500'
                : 'hover:bg-gray-100 dark:hover:bg-slate-800'
            } ${
              isHoliday
                ? 'text-red-600 dark:text-red-400 font-bold'
                : isWeekend
                ? 'text-orange-600 dark:text-orange-400 font-semibold'
                : 'text-gray-700 dark:text-slate-300'
            }`}
          >
            <span className={`font-medium ${isToday ? 'text-blue-700 dark:text-blue-300 font-bold' : ''}`}>
              {d}
            </span>
            <span className={`mt-1 h-1.5 w-1.5 rounded-full ${dotColor}`} />
          </Link>
        );
      })}
    </div>
  );
}
