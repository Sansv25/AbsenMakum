export interface ScheduleMember {
  id: string;
  name: string;
  roleOrArea: string;
  cells: Record<string, string>;
}

export interface MonthlyScheduleData {
  month: string; // YYYY-MM
  redDates: string[]; // Standalone tanggal merah (YYYY-MM-DD)
  magangRows: ScheduleMember[];
  freelanceRows: ScheduleMember[];
  updatedAt?: string;
  updatedBy?: string;
}

export interface ShiftCodeMeta {
  code: string;
  label: string;
  shortDesc: string;
  cellClass: string;
  excelFillHex: string;
  excelFontHex: string;
  category: 'marketer' | 'qontak' | 'ticket' | 'off' | 'other';
}

export const SHIFT_OPTIONS: ShiftCodeMeta[] = [
  {
    code: 'M2',
    label: 'Piket Marketer Sore',
    shortDesc: '14:00 - 22:00',
    cellClass: 'bg-purple-600 text-white border-purple-700',
    excelFillHex: '9900FF',
    excelFontHex: 'FFFFFF',
    category: 'marketer',
  },
  {
    code: 'M1',
    label: 'Marketer Pagi',
    shortDesc: '08:00 - 17:00',
    cellClass: 'bg-blue-800 text-white border-blue-900',
    excelFillHex: '1C4587',
    excelFontHex: 'FFFFFF',
    category: 'marketer',
  },
  {
    code: 'M1-2',
    label: 'Marketer Full',
    shortDesc: '08:00 - 22:00',
    cellClass: 'bg-violet-700 text-white border-violet-800',
    excelFillHex: '674EA7',
    excelFontHex: 'FFFFFF',
    category: 'marketer',
  },
  {
    code: 'Q1',
    label: 'Piket Qontak Pagi',
    shortDesc: '08:00 - 17:00',
    cellClass: 'bg-sky-500 text-white border-sky-600',
    excelFillHex: '00B0F0',
    excelFontHex: 'FFFFFF',
    category: 'qontak',
  },
  {
    code: 'Q2',
    label: 'Piket Qontak Sore',
    shortDesc: '14:00 - 22:00',
    cellClass: 'bg-blue-900 text-white border-blue-950',
    excelFillHex: '1C4587',
    excelFontHex: 'FFFFFF',
    category: 'qontak',
  },
  {
    code: 'Q1-2',
    label: 'Qontak Full',
    shortDesc: '08:00 - 22:00',
    cellClass: 'bg-cyan-600 text-white border-cyan-700',
    excelFillHex: '0097A7',
    excelFontHex: 'FFFFFF',
    category: 'qontak',
  },
  {
    code: 'T1',
    label: 'Ticket Pagi',
    shortDesc: '08:00 - 17:00',
    cellClass: 'bg-emerald-700 text-white border-emerald-800',
    excelFillHex: '38761D',
    excelFontHex: 'FFFFFF',
    category: 'ticket',
  },
  {
    code: 'T2',
    label: 'Ticket Sore',
    shortDesc: '14:00 - 22:00',
    cellClass: 'bg-green-800 text-white border-green-900',
    excelFillHex: '274E13',
    excelFontHex: 'FFFFFF',
    category: 'ticket',
  },
  {
    code: 'T1-2',
    label: 'Ticket Full',
    shortDesc: '08:00 - 22:00',
    cellClass: 'bg-green-700 text-white border-green-800',
    excelFillHex: '38761D',
    excelFontHex: 'FFFFFF',
    category: 'ticket',
  },
  {
    code: 'L',
    label: 'Libur / Off',
    shortDesc: 'Tidak bertugas',
    cellClass: 'bg-slate-200 text-slate-600 border-slate-300 dark:bg-slate-700/80 dark:text-slate-300 dark:border-slate-600',
    excelFillHex: 'EDEDED',
    excelFontHex: '475569',
    category: 'off',
  },
];

const SHIFT_MAP = new Map<string, ShiftCodeMeta>(
  SHIFT_OPTIONS.map((opt) => [opt.code.toUpperCase(), opt])
);

export function getShiftMeta(rawCode?: string | null): ShiftCodeMeta | null {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return null;
  const known = SHIFT_MAP.get(code);
  if (known) return known;
  return {
    code,
    label: `Kode ${code}`,
    shortDesc: 'Custom',
    cellClass: 'bg-amber-500 text-white border-amber-600',
    excelFillHex: 'F59E0B',
    excelFontHex: 'FFFFFF',
    category: 'other',
  };
}

export interface ScheduleDayColumn {
  dateStr: string; // YYYY-MM-DD
  dayNum: number;
  shortDay: string; // sen, sel, rab, kam, jum, sab, min
  isPrevMonthOverflow: boolean;
  isWeekend: boolean;
  isRedDate: boolean;
  monthLabel: string;
}

const SHORT_DAYS_ID = ['min', 'sen', 'sel', 'rab', 'kam', 'jum', 'sab'];
const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

export function formatMonthTitleID(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  if (!y || !m) return yearMonth;
  return `${MONTH_NAMES_ID[m - 1] || ''} ${y}`;
}

export function getPrevYearMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
}

export function getNextYearMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  if (m === 12) return `${y + 1}-01`;
  return `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Builds header date columns matching the Excel matrix (3 prev-month tail days + full current month). */
export function buildScheduleColumns(
  yearMonth: string,
  redDates: string[] = [],
  includePrevOverflow = true
): ScheduleDayColumn[] {
  const [y, m] = yearMonth.split('-').map(Number);
  const redSet = new Set(redDates);
  const cols: ScheduleDayColumn[] = [];

  if (includePrevOverflow) {
    const prevYm = getPrevYearMonth(yearMonth);
    const [py, pm] = prevYm.split('-').map(Number);
    const prevDaysCount = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const startOverflowDay = Math.max(1, prevDaysCount - 2);
    for (let d = startOverflowDay; d <= prevDaysCount; d++) {
      const dateStr = `${prevYm}-${String(d).padStart(2, '0')}`;
      const utcDay = new Date(Date.UTC(py, pm - 1, d)).getUTCDay();
      const isWeekend = utcDay === 0 || utcDay === 6;
      cols.push({
        dateStr,
        dayNum: d,
        shortDay: SHORT_DAYS_ID[utcDay],
        isPrevMonthOverflow: true,
        isWeekend,
        isRedDate: isWeekend || redSet.has(dateStr),
        monthLabel: (MONTH_NAMES_ID[pm - 1] || '').slice(0, 3).toUpperCase(),
      });
    }
  }

  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${yearMonth}-${String(d).padStart(2, '0')}`;
    const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const isWeekend = utcDay === 0 || utcDay === 6;
    cols.push({
      dateStr,
      dayNum: d,
      shortDay: SHORT_DAYS_ID[utcDay],
      isPrevMonthOverflow: false,
      isWeekend,
      isRedDate: isWeekend || redSet.has(dateStr),
      monthLabel: (MONTH_NAMES_ID[m - 1] || '').toUpperCase(),
    });
  }

  return cols;
}

export function getScheduleSettingKey(yearMonth: string): string {
  return `piket_schedule_${yearMonth}`;
}
