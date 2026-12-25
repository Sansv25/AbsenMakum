import { JOB_TYPES, jobLabel, type JobType } from '@/lib/shifts';
import type { ShiftStatus, ShiftType } from '@/lib/supabase/types';

export const WEEKDAY_INCENTIVE_RATE = 50000;
export const HOLIDAY_INCENTIVE_RATE = 75000;

export interface IncentiveJobEntry {
  job_type: JobType;
  status: ShiftStatus;
  userName?: string | null;
  isFreelance?: boolean;
}

export interface IncentiveShiftGroup {
  work_date: string;
  shift_type: ShiftType;
  isHoliday: boolean;
  jobs: Record<JobType, IncentiveJobEntry>;
}

export interface IncentiveRecapResult {
  text: string;
  periodLabel: string;
  magangTotal: number;
  freelanceTotal: number;
  grandTotal: number;
  entryCount: number;
  skippedPartialCount: number;
}

const MONTH_NAMES_ID = [
  'JANUARI',
  'FEBRUARI',
  'MARET',
  'APRIL',
  'MEI',
  'JUNI',
  'JULI',
  'AGUSTUS',
  'SEPTEMBER',
  'OKTOBER',
  'NOVEMBER',
  'DESEMBER',
];

const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function getUtcDow(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function getDayNameId(dateStr: string): string {
  return DAY_NAMES_ID[getUtcDow(dateStr)] || '';
}

function formatAmount(amount: number): string {
  return new Intl.NumberFormat('id-ID').format(amount);
}

function isOffDay(dateStr: string, isNationalHoliday: boolean): boolean {
  if (isNationalHoliday) return true;
  const dow = getUtcDow(dateStr);
  return dow === 0 || dow === 6;
}

function formatPeriodLabel(startDate: string, endDate: string): string {
  const [, sm, sd] = startDate.split('-').map(Number);
  const [, em, ed] = endDate.split('-').map(Number);
  const startMonth = MONTH_NAMES_ID[sm - 1] || '';
  const endMonth = MONTH_NAMES_ID[em - 1] || '';

  if (startDate === endDate) {
    return `${sd} ${startMonth}`;
  }
  if (sm === em && startDate.slice(0, 4) === endDate.slice(0, 4)) {
    return `${sd} - ${ed} ${endMonth}`;
  }
  return `${sd} ${startMonth} - ${ed} ${endMonth}`;
}

interface DailyOfficerBucket {
  workDate: string;
  isOff: boolean;
  officerName: string;
  isFreelance: boolean;
  jobType: JobType;
  shifts: Set<ShiftType>;
  amount: number;
}

/**
 * Menyusun teks rekap insentif piket format WhatsApp untuk Anak Magang & Freelance.
 * Hari biasa: Rp 50.000/shift | Sabtu/Minggu/Tanggal Merah: Rp 75.000/shift.
 */
export function buildIncentiveRecapText(
  items: IncentiveShiftGroup[],
  rangeStart?: string,
  rangeEnd?: string,
  options?: { includePartial?: boolean }
): IncentiveRecapResult {
  const includePartial = Boolean(options?.includePartial);
  const validItems = [...items].sort((a, b) => {
    if (a.work_date !== b.work_date) return a.work_date.localeCompare(b.work_date);
    return a.shift_type === 'pagi' ? -1 : 1;
  });

  const minDate = rangeStart || validItems[0]?.work_date || '';
  const maxDate = rangeEnd || validItems[validItems.length - 1]?.work_date || minDate;
  const periodLabel = minDate ? formatPeriodLabel(minDate, maxDate) : '-';

  // Agregasi per (tanggal, petugas, pekerjaan) agar shift pagi+malam di hari sama jadi "2 shift"
  const buckets = new Map<string, DailyOfficerBucket>();
  let skippedPartialCount = 0;

  for (const shiftGroup of validItems) {
    const off = isOffDay(shiftGroup.work_date, shiftGroup.isHoliday);
    const rate = off ? HOLIDAY_INCENTIVE_RATE : WEEKDAY_INCENTIVE_RATE;

    for (const jt of JOB_TYPES) {
      const job = shiftGroup.jobs[jt];
      if (!job || job.status === 'kosong' || !job.userName) continue;
      if (!includePartial && job.status !== 'lengkap') {
        skippedPartialCount += 1;
        continue;
      }

      const cleanName = job.userName.trim();
      const key = `${shiftGroup.work_date}::${job.isFreelance ? 'F' : 'M'}::${cleanName.toLowerCase()}::${jt}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          workDate: shiftGroup.work_date,
          isOff: off,
          officerName: cleanName,
          isFreelance: Boolean(job.isFreelance),
          jobType: jt,
          shifts: new Set<ShiftType>(),
          amount: 0,
        };
        buckets.set(key, bucket);
      }
      if (!bucket.shifts.has(shiftGroup.shift_type)) {
        bucket.shifts.add(shiftGroup.shift_type);
        bucket.amount += rate;
      }
    }
  }

  const allBuckets = Array.from(buckets.values());
  const magangBuckets = allBuckets.filter((b) => !b.isFreelance);
  const freelanceBuckets = allBuckets.filter((b) => b.isFreelance);

  const magangTotal = magangBuckets.reduce((sum, b) => sum + b.amount, 0);
  const freelanceTotal = freelanceBuckets.reduce((sum, b) => sum + b.amount, 0);

  const lines: string[] = [
    `*REKAP INSENTIF ANAK MAGANG dan FREELANCE PERIODE ${periodLabel}*`,
    '',
    '*ANAK MAGANG*',
  ];

  if (magangBuckets.length === 0) {
    lines.push('_Belum ada data piket anak magang pada periode ini._');
  } else {
    const byDate = new Map<string, DailyOfficerBucket[]>();
    for (const b of magangBuckets) {
      if (!byDate.has(b.workDate)) byDate.set(b.workDate, []);
      byDate.get(b.workDate)!.push(b);
    }

    const sortedDates = Array.from(byDate.keys()).sort();
    sortedDates.forEach((dateStr, idx) => {
      const dayTitle = getDayNameId(dateStr).toUpperCase();
      lines.push(`*${dayTitle}*`);

      const entries = byDate.get(dateStr)!;
      entries.sort((a, b) => JOB_TYPES.indexOf(a.jobType) - JOB_TYPES.indexOf(b.jobType));

      for (const entry of entries) {
        const shiftDesc =
          entry.shifts.size >= 2
            ? '2 Shift'
            : entry.shifts.has('pagi')
            ? 'Shift 1'
            : 'Shift 2';
        lines.push(
          `* ${entry.officerName}: ${jobLabel(entry.jobType)} ${shiftDesc} = ${formatAmount(entry.amount)}`
        );
      }

      if (idx < sortedDates.length - 1) {
        lines.push('');
      }
    });
  }

  lines.push('', '', '*FREELANCE*');

  if (freelanceBuckets.length === 0) {
    lines.push('_Belum ada data piket freelance pada periode ini._');
  } else {
    const byPerson = new Map<string, { displayName: string; rows: DailyOfficerBucket[] }>();
    for (const b of freelanceBuckets) {
      const pKey = b.officerName.toLowerCase();
      if (!byPerson.has(pKey)) {
        byPerson.set(pKey, { displayName: b.officerName, rows: [] });
      }
      byPerson.get(pKey)!.rows.push(b);
    }

    const people = Array.from(byPerson.values());
    people.forEach((person, pIdx) => {
      lines.push(`*${person.displayName}*`);

      const sortedRows = [...person.rows].sort((a, b) => {
        if (a.workDate !== b.workDate) return a.workDate.localeCompare(b.workDate);
        return JOB_TYPES.indexOf(a.jobType) - JOB_TYPES.indexOf(b.jobType);
      });

      interface FreelanceDisplayRun {
        startDate: string;
        endDate: string;
        isOff: boolean;
        jobType: JobType;
        shiftDesc: string;
        amount: number;
      }

      const runs: FreelanceDisplayRun[] = [];
      for (const row of sortedRows) {
        const shiftDesc =
          row.shifts.size >= 2
            ? '2 shift'
            : row.shifts.has('pagi')
            ? 'shift 1'
            : 'shift 2';

        const prev = runs[runs.length - 1];
        const canMergeConsecutiveWeekday =
          prev &&
          !prev.isOff &&
          !row.isOff &&
          prev.jobType === row.jobType &&
          prev.shiftDesc === shiftDesc &&
          Date.parse(`${row.workDate}T00:00:00Z`) - Date.parse(`${prev.endDate}T00:00:00Z`) ===
            86400000;

        if (canMergeConsecutiveWeekday) {
          prev.endDate = row.workDate;
          prev.amount += row.amount;
        } else {
          runs.push({
            startDate: row.workDate,
            endDate: row.workDate,
            isOff: row.isOff,
            jobType: row.jobType,
            shiftDesc,
            amount: row.amount,
          });
        }
      }

      let personTotal = 0;
      for (const run of runs) {
        personTotal += run.amount;
        const dayText =
          run.startDate === run.endDate
            ? getDayNameId(run.startDate)
            : `${getDayNameId(run.startDate)} - ${getDayNameId(run.endDate)}`;
        lines.push(
          `* ${dayText}: ${jobLabel(run.jobType)} ${run.shiftDesc} = ${formatAmount(run.amount)}`
        );
      }

      lines.push(`Total ${formatAmount(personTotal)}`);
      if (pIdx < people.length - 1) {
        lines.push('');
      }
    });
  }

  return {
    text: lines.join('\n'),
    periodLabel,
    magangTotal,
    freelanceTotal,
    grandTotal: magangTotal + freelanceTotal,
    entryCount: allBuckets.length,
    skippedPartialCount,
  };
}
