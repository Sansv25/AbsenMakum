import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { todayWITA, getMonSunWeekDatesForMonth, toYearMonth } from '@/lib/dates';
import { getRequiredShifts, JOB_TYPES, type JobType } from '@/lib/shifts';
import { getScheduleSettingKey } from '@/lib/schedule/types';
import { normalizeMonthlyScheduleRow } from '@/lib/schedule/attendance-lock';
import { RiwayatView, type RiwayatShiftGroup, type RiwayatJobDetail } from './riwayat-view';
import type { Holiday, Attendance, Attachment, ShiftStatus } from '@/lib/supabase/types';

export const dynamic = 'force-dynamic';

interface RiwayatPageProps {
  searchParams: Promise<{ month?: string }>;
}

export default async function RiwayatPage({ searchParams }: RiwayatPageProps) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const profile = await getCurrentUserProfile();
  if (!profile.canAccessPiket) {
    redirect('/absen-chat');
  }
  const isMaster = profile.isMaster;

  const today = todayWITA();
  const params = await searchParams;
  const currentMonth = params.month && /^\d{4}-\d{2}$/.test(params.month)
    ? params.month
    : toYearMonth(today);

  const [currentY, currentM] = currentMonth.split('-').map(Number);
  const prevDate = new Date(Date.UTC(currentY, currentM - 2, 1));
  const nextDate = new Date(Date.UTC(currentY, currentM, 1));
  const prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
  const nextMonthStr = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, '0')}`;

  // Tanggal-tanggal riwayat per minggu (Senin–Minggu) yang selesai di bulan ini (menggabungkan lintas bulan)
  const dates = getMonSunWeekDatesForMonth(currentMonth, today);
  const newestDate = dates[0];
  const oldestDate = dates[dates.length - 1];
  const coveredMonths = Array.from(new Set(dates.map((d) => d.slice(0, 7))));
  const coveredScheduleKeys = coveredMonths.map((m) => getScheduleSettingKey(m));

  // Holidays (dibatasi rentang tanggal minggu yang ditampilkan) + redDates jadwal piket
  const [{ data: holidaysData }, { data: scheduleRows }] =
    dates.length > 0
      ? await Promise.all([
          supabase
            .from('holidays')
            .select('holiday_date, name')
            .gte('holiday_date', oldestDate)
            .lte('holiday_date', newestDate),
          supabase
            .from('ticketing_settings')
            .select('key, value')
            .in('key', coveredScheduleKeys),
        ])
      : [{ data: [] }, { data: [] }];

  const holidays = (holidaysData ?? []) as Pick<Holiday, 'holiday_date' | 'name'>[];
  const holidaySet = new Set(holidays.map((h) => h.holiday_date));
  const holidayMap = new Map(holidays.map((h) => [h.holiday_date, h.name]));
  const schedByKey = new Map(
    ((scheduleRows ?? []) as Array<{ key: string; value?: unknown }>).map((r) => [r.key, r.value])
  );
  for (const ym of coveredMonths) {
    const monthSched = normalizeMonthlyScheduleRow(ym, schedByKey.get(getScheduleSettingKey(ym)), null);
    for (const rd of monthSched.redDates) {
      holidaySet.add(rd);
      if (!holidayMap.has(rd)) {
        holidayMap.set(rd, 'Tanggal Merah (Jadwal Piket)');
      }
    }
  }

  // Attendances untuk seluruh minggu dalam bulan ini (termasuk overflow Senin–Sabtu bulan sebelumnya jika Minggunya di bulan ini)
  const { data: attendancesData } =
    dates.length > 0
      ? await supabase
          .from('attendances')
          .select('id, work_date, shift_type, job_type, note, user_id, is_locked')
          .gte('work_date', oldestDate)
          .lte('work_date', newestDate)
      : { data: [] };

  const attendances = (attendancesData ?? []) as Attendance[];
  const attendanceIds = attendances.map((a) => a.id);

  // Attachments
  const { data: attachmentsData } = attendanceIds.length > 0
    ? await supabase
        .from('attachments')
        .select('id, attendance_id, kind, user_id, storage_path')
        .in('attendance_id', attendanceIds)
    : { data: [] };

  const attachments = (attachmentsData ?? []) as Attachment[];

  // Ambil profil user untuk menampilkan nama petugas pada riwayat & pencarian
  // Sertakan user_id dari attendances maupun pengunggah attachments sebenarnya
  const allUserIds = [
    ...attendances.map((a) => a.user_id),
    ...attachments.map((att) => att.user_id),
    user.id,
  ].filter(Boolean) as string[];
  const userIds = Array.from(new Set(allUserIds));

  const { data: profilesData } = userIds.length > 0
    ? await supabase
        .from('profiles')
        .select('id, full_name, email, roles')
        .in('id', userIds)
    : { data: [] };

  const profileMap = new Map<string, string>();
  const freelanceSet = new Set<string>();
  for (const p of profilesData ?? []) {
    const displayName = p.full_name?.trim() || p.email || 'Petugas';
    profileMap.set(p.id, displayName);
    if (Array.isArray(p.roles) && p.roles.includes('freelance')) {
      freelanceSet.add(p.id);
    }
  }

  // Group attachments by attendance_id
  const attachByAttendance = new Map<string, Attachment[]>();
  for (const att of attachments) {
    if (!attachByAttendance.has(att.attendance_id)) {
      attachByAttendance.set(att.attendance_id, []);
    }
    attachByAttendance.get(att.attendance_id)!.push(att);
  }

  // Pre-generate signed URLs for thumbnails
  const signedUrlMap = new Map<string, string>();
  const pathsToSign = Array.from(new Set(attachments.map((a) => a.storage_path)));
  if (pathsToSign.length > 0) {
    await Promise.all(
      pathsToSign.map(async (path) => {
        try {
          const { data } = await supabase.storage
            .from('evidence')
            .createSignedUrl(path, 3600);
          if (data?.signedUrl) {
            signedUrlMap.set(path, data.signedUrl);
          }
        } catch {
          // ignore error to keep page functional
        }
      })
    );
  }

  // Map attendances by "date-shift-job"
  const attendanceByDateShiftJob = new Map<string, Attendance>();
  for (const a of attendances) {
    attendanceByDateShiftJob.set(`${a.work_date}-${a.shift_type}-${a.job_type || 'marketer'}`, a);
  }

  const items: RiwayatShiftGroup[] = [];

  for (const date of dates) {
    const baseShifts = getRequiredShifts(date, holidaySet);
    const hasWeekdayPagiAttendance =
      !baseShifts.includes('pagi') &&
      JOB_TYPES.some((jt) => attendanceByDateShiftJob.has(`${date}-pagi-${jt}`));
    const requiredShifts = hasWeekdayPagiAttendance ? (['pagi', ...baseShifts] as typeof baseShifts) : baseShifts;
    const isHoliday = holidaySet.has(date);
    const holidayName = holidayMap.get(date);

    for (const shift of requiredShifts) {
      const jobs: Record<JobType, RiwayatJobDetail> = {} as Record<JobType, RiwayatJobDetail>;
      let lengkapCount = 0;
      let partiallyFilled = false;

      for (const job of JOB_TYPES) {
        const att = attendanceByDateShiftJob.get(`${date}-${shift}-${job}`);
        const attList = att ? (attachByAttendance.get(att.id) ?? []) : [];

        const mulai = attList.find((a) => a.kind === 'mulai');
        const selesai = attList.find((a) => a.kind === 'selesai');
        const aktivitas = attList.filter((a) => a.kind === 'aktivitas');
        const tickets = attList.filter((a) => a.kind === 'ticket');

        const hasMulai = !!mulai;
        const hasSelesai = !!selesai;
        const aktivitasCount = aktivitas.length;

        let status: ShiftStatus = 'kosong';
        if (hasMulai && hasSelesai && aktivitasCount >= 2) {
          status = 'lengkap';
          lengkapCount++;
        } else if (hasMulai || hasSelesai || aktivitasCount > 0 || tickets.length > 0 || (att?.note && att.note.trim().length > 0)) {
          status = 'sebagian';
          partiallyFilled = true;
        }

        // Tentukan petugas utama: prioritaskan pemilik shift (att.user_id) jika ada foto darinya,
        // jika tidak ada gunakan pengunggah dengan jumlah foto terbanyak
        let actualOfficerUserId = att?.user_id || undefined;
        if (attList.length > 0) {
          const uploaderIds = attList
            .map((a) => a.user_id)
            .filter((id): id is string => Boolean(id));
          if (uploaderIds.length > 0) {
            if (att?.user_id && uploaderIds.includes(att.user_id)) {
              actualOfficerUserId = att.user_id;
            } else {
              const counts = new Map<string, number>();
              for (const uid of uploaderIds) {
                counts.set(uid, (counts.get(uid) || 0) + 1);
              }
              actualOfficerUserId = [...uploaderIds].sort(
                (a, b) => (counts.get(b) || 0) - (counts.get(a) || 0)
              )[0];
            }
          }
        }

        // Nama petugas HANYA diambil jika shift pekerjaan ini tidak kosong (sudah ada yang mengisi)
        const userName = (status !== 'kosong' && actualOfficerUserId) ? (profileMap.get(actualOfficerUserId) ?? null) : null;
        const isFreelance = !!(status !== 'kosong' && actualOfficerUserId && freelanceSet.has(actualOfficerUserId));
        const aktivitasThumbnails = aktivitas
          .map((a) => signedUrlMap.get(a.storage_path) ?? null)
          .filter((url): url is string => !!url);

        jobs[job] = {
          id: att?.id,
          job_type: job,
          status,
          note: att?.note ?? null,
          is_locked: !!att?.is_locked,
          hasMulai,
          hasSelesai,
          mulaiThumbnail: mulai ? (signedUrlMap.get(mulai.storage_path) ?? null) : null,
          selesaiThumbnail: selesai ? (signedUrlMap.get(selesai.storage_path) ?? null) : null,
          aktivitasThumbnails,
          aktivitasCount,
          ticketCount: tickets.length,
          userName,
          isFreelance,
        };
      }

      let overallStatus: ShiftStatus = 'kosong';
      if (lengkapCount === JOB_TYPES.length) {
        overallStatus = 'lengkap';
      } else if (lengkapCount > 0 || partiallyFilled) {
        overallStatus = 'sebagian';
      }

      // Kumpulkan nama petugas HANYA dari pekerjaan yang benar-benar pernah diisi (status !== 'kosong')
      const shiftUserNames = Array.from(
        new Set(
          JOB_TYPES
            .filter((jt) => jobs[jt].status !== 'kosong')
            .map((jt) => jobs[jt].userName)
            .filter((n): n is string => !!n)
        )
      );

      items.push({
        work_date: date,
        shift_type: shift,
        isHoliday,
        holidayName,
        overallStatus,
        jobs,
        userNames: shiftUserNames,
      });
    }
  }

  return (
    <div className="max-w-2xl mx-auto p-4 md:p-6 space-y-4">
      <div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-slate-100">Riwayat Absen Piket</h1>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
          Daftar dokumentasi absensi dan foto piket per shift (Shift Pagi &amp; Malam).
        </p>
      </div>

      <RiwayatView
        items={items}
        currentMonth={currentMonth}
        prevMonth={prevMonthStr}
        nextMonth={nextMonthStr}
        currentUserName={profileMap.get(user.id) ?? user.email ?? ''}
        isMaster={isMaster}
        today={today}
      />
    </div>
  );
}
