export interface ScheduleEligibleUser {
  id: string;
  fullName: string;
  email: string;
  roles: string[];
  isApproved: boolean;
}

export interface ScheduleMember {
  id: string;
  name: string;
  roleOrArea: string;
  cells: Record<string, string>;
  userId?: string;
  userEmail?: string;
  nameBgColor?: string;
  nameTextColor?: string;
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
  bgColor: string;
  textColor: string;
  excelFillHex: string;
  excelFontHex: string;
  category: 'marketer' | 'qontak' | 'ticket' | 'off' | 'other';
}

export const SHIFT_LEGEND_SETTING_KEY = 'piket_schedule_shift_legend';
export const SCHEDULE_ROSTER_SETTING_KEY = 'piket_schedule_roster';
export const SHIFT_TIMES_SETTING_KEY = 'piket_shift_times';

export interface ScheduleShiftTimes {
  pagi: { start: string; end: string };
  malam: { start: string; end: string };
}

export const ALLOWED_MAGANG_SHIFT_CODES = [
  'M1',
  'M2',
  'M1-2',
  'Q1',
  'Q2',
  'Q1-2',
  'T1',
  'T2',
  'T1-2',
] as const;

export const ALLOWED_FREELANCE_SHIFT_CODES = [
  ...ALLOWED_MAGANG_SHIFT_CODES,
  'L',
] as const;

const ALLOWED_MAGANG_SET = new Set<string>(ALLOWED_MAGANG_SHIFT_CODES);
const ALLOWED_FREELANCE_SET = new Set<string>(ALLOWED_FREELANCE_SHIFT_CODES);

export function splitScheduleCellCodes(rawCode?: string | null): string[] {
  return String(rawCode || '')
    .split('/')
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 2);
}

export function formatSplitScheduleCode(codes: string[]): string {
  const unique: string[] = [];
  for (const raw of codes) {
    const clean = String(raw || '').trim().toUpperCase();
    if (!clean || unique.includes(clean)) continue;
    unique.push(clean);
    if (unique.length >= 2) break;
  }
  return unique.join('/');
}

export function isAllowedShiftCode(
  rawCode?: string | null,
  section: 'magang' | 'freelance' = 'freelance'
): boolean {
  const trimmed = String(rawCode || '').trim().toUpperCase();
  if (!trimmed) return false;
  const rawParts = trimmed.split('/').map((p) => p.trim());
  if (rawParts.some((p) => !p) || rawParts.length > 2) return false;

  if (rawParts.length === 1) {
    return section === 'magang'
      ? ALLOWED_MAGANG_SET.has(rawParts[0])
      : ALLOWED_FREELANCE_SET.has(rawParts[0]);
  }

  const [first, second] = rawParts;
  if (!ALLOWED_MAGANG_SET.has(first) || !ALLOWED_MAGANG_SET.has(second)) {
    return false;
  }
  if (first === second) return false;
  const catFirst = getShiftCategory(first);
  const catSecond = getShiftCategory(second);
  if (!catFirst || !catSecond || catFirst === catSecond) {
    return false;
  }
  return true;
}

export interface ScheduleRosterMember {
  id: string;
  name: string;
  roleOrArea: string;
  userId?: string;
  userEmail?: string;
  nameBgColor?: string;
  nameTextColor?: string;
}

export interface ScheduleRosterSetting {
  magangRoster: ScheduleRosterMember[];
  freelanceRoster: ScheduleRosterMember[];
  updatedAt?: string;
}

export const SHIFT_OPTIONS: ShiftCodeMeta[] = [
  {
    code: 'M1',
    label: 'Marketer Pagi',
    shortDesc: '08:00 - 17:00',
    bgColor: '#1D4ED8',
    textColor: '#FFFFFF',
    excelFillHex: '1D4ED8',
    excelFontHex: 'FFFFFF',
    category: 'marketer',
  },
  {
    code: 'M2',
    label: 'Piket Marketer Sore',
    shortDesc: '18:00 - 22:00',
    bgColor: '#9333EA',
    textColor: '#FFFFFF',
    excelFillHex: '9333EA',
    excelFontHex: 'FFFFFF',
    category: 'marketer',
  },
  {
    code: 'M1-2',
    label: 'Marketer Full',
    shortDesc: '08:00 - 22:00',
    bgColor: '#6D28D9',
    textColor: '#FFFFFF',
    excelFillHex: '6D28D9',
    excelFontHex: 'FFFFFF',
    category: 'marketer',
  },
  {
    code: 'Q1',
    label: 'Piket Qontak Pagi',
    shortDesc: '08:00 - 17:00',
    bgColor: '#00B0F0',
    textColor: '#FFFFFF',
    excelFillHex: '00B0F0',
    excelFontHex: 'FFFFFF',
    category: 'qontak',
  },
  {
    code: 'Q2',
    label: 'Piket Qontak Sore',
    shortDesc: '18:00 - 22:00',
    bgColor: '#1C4587',
    textColor: '#FFFFFF',
    excelFillHex: '1C4587',
    excelFontHex: 'FFFFFF',
    category: 'qontak',
  },
  {
    code: 'Q1-2',
    label: 'Qontak Full',
    shortDesc: '08:00 - 22:00',
    bgColor: '#0284C7',
    textColor: '#FFFFFF',
    excelFillHex: '0284C7',
    excelFontHex: 'FFFFFF',
    category: 'qontak',
  },
  {
    code: 'T1',
    label: 'Ticket Pagi',
    shortDesc: '08:00 - 17:00',
    bgColor: '#15803D',
    textColor: '#FFFFFF',
    excelFillHex: '15803D',
    excelFontHex: 'FFFFFF',
    category: 'ticket',
  },
  {
    code: 'T2',
    label: 'Ticket Sore',
    shortDesc: '18:00 - 22:00',
    bgColor: '#38761D',
    textColor: '#FFFFFF',
    excelFillHex: '38761D',
    excelFontHex: 'FFFFFF',
    category: 'ticket',
  },
  {
    code: 'T1-2',
    label: 'Ticket Full',
    shortDesc: '08:00 - 22:00',
    bgColor: '#166534',
    textColor: '#FFFFFF',
    excelFillHex: '166534',
    excelFontHex: 'FFFFFF',
    category: 'ticket',
  },
  {
    code: 'L',
    label: 'Libur / Off (Freelance)',
    shortDesc: 'Tidak bertugas',
    bgColor: '#475569',
    textColor: '#FFFFFF',
    excelFillHex: '475569',
    excelFontHex: 'FFFFFF',
    category: 'off',
  },
];

function formatShiftHhMm(raw?: string | null, fallback = '08:00'): string {
  const match = String(raw || '').match(/(\d{2}:\d{2})/);
  return match ? match[1] : fallback;
}

export function parseScheduleShiftTimes(raw: unknown): ScheduleShiftTimes {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const pagiObj = obj?.pagi && typeof obj.pagi === 'object' ? (obj.pagi as Record<string, unknown>) : null;
  const malamObj = obj?.malam && typeof obj.malam === 'object' ? (obj.malam as Record<string, unknown>) : null;

  return {
    pagi: {
      start: formatShiftHhMm(typeof pagiObj?.start === 'string' ? pagiObj.start : null, '08:00'),
      end: formatShiftHhMm(typeof pagiObj?.end === 'string' ? pagiObj.end : null, '17:00'),
    },
    malam: {
      start: formatShiftHhMm(typeof malamObj?.start === 'string' ? malamObj.start : null, '18:00'),
      end: formatShiftHhMm(typeof malamObj?.end === 'string' ? malamObj.end : null, '22:00'),
    },
  };
}

export function resolveShiftShortDesc(code: string, shiftTimes: ScheduleShiftTimes): string {
  const upper = code.trim().toUpperCase();
  if (upper === 'M1' || upper === 'Q1' || upper === 'T1') {
    return `${shiftTimes.pagi.start} - ${shiftTimes.pagi.end}`;
  }
  if (upper === 'M2' || upper === 'Q2' || upper === 'T2') {
    return `${shiftTimes.malam.start} - ${shiftTimes.malam.end}`;
  }
  if (upper === 'M1-2' || upper === 'Q1-2' || upper === 'T1-2') {
    return `${shiftTimes.pagi.start} - ${shiftTimes.malam.end}`;
  }
  if (upper === 'L') {
    return 'Tidak bertugas';
  }
  return '';
}

function normalizeHex(hex: unknown, fallback: string): string {
  const s = String(hex || '').trim().toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(s)) return s;
  if (/^[0-9A-F]{6}$/.test(s)) return `#${s}`;
  return fallback;
}

/**
 * Menormalkan legenda kode shift agar selalu mengikuti 10 kode baku (Q/M/T 1,2,1-2 + L),
 * sambil tetap mempertahankan custom label/warna per kode dan menyinkronkan jam dari Pengaturan.
 */
export function parseShiftLegendSetting(raw: unknown, shiftTimesRaw?: unknown): ShiftCodeMeta[] {
  const shiftTimes = parseScheduleShiftTimes(shiftTimesRaw);
  const customByCode = new Map<string, Record<string, unknown>>();

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const code = String(obj.code || '').trim().toUpperCase().slice(0, 12);
      if (!code || !ALLOWED_FREELANCE_SET.has(code) || customByCode.has(code)) continue;
      customByCode.set(code, obj);
    }
  }

  return SHIFT_OPTIONS.map((def) => {
    const custom = customByCode.get(def.code);
    const bgColor = custom
      ? normalizeHex(custom.bgColor || custom.excelFillHex, def.bgColor)
      : def.bgColor;
    const textColor = custom
      ? normalizeHex(custom.textColor || custom.excelFontHex, def.textColor)
      : def.textColor;
    const label = custom
      ? String(custom.label || def.label).trim() || def.label
      : def.label;
    const shortDesc = shiftTimesRaw
      ? resolveShiftShortDesc(def.code, shiftTimes)
      : (custom ? String(custom.shortDesc || '').trim() : '') || resolveShiftShortDesc(def.code, shiftTimes);

    return {
      code: def.code,
      label,
      shortDesc,
      bgColor,
      textColor,
      excelFillHex: bgColor.slice(1),
      excelFontHex: textColor.slice(1),
      category: def.category,
    };
  });
}

function getSingleShiftMeta(
  code: string,
  customLegend: ShiftCodeMeta[] = SHIFT_OPTIONS
): ShiftCodeMeta {
  const known =
    customLegend.find((opt) => opt.code.toUpperCase() === code) ||
    SHIFT_OPTIONS.find((opt) => opt.code.toUpperCase() === code);
  if (known) return known;
  return {
    code,
    label: `Kode ${code}`,
    shortDesc: 'Custom',
    bgColor: '#D97706',
    textColor: '#FFFFFF',
    excelFillHex: 'D97706',
    excelFontHex: 'FFFFFF',
    category: 'other',
  };
}

export function getSplitShiftMetas(
  rawCode?: string | null,
  customLegend: ShiftCodeMeta[] = SHIFT_OPTIONS
): ShiftCodeMeta[] {
  return splitScheduleCellCodes(rawCode).map((code) =>
    getSingleShiftMeta(code, customLegend)
  );
}

export function getShiftMeta(
  rawCode?: string | null,
  customLegend: ShiftCodeMeta[] = SHIFT_OPTIONS
): ShiftCodeMeta | null {
  const parts = splitScheduleCellCodes(rawCode);
  if (parts.length === 0) return null;
  if (parts.length === 1) {
    return getSingleShiftMeta(parts[0], customLegend);
  }
  const metas = parts.map((p) => getSingleShiftMeta(p, customLegend));
  return {
    code: `${metas[0].code}/${metas[1].code}`,
    label: `${metas[0].label} + ${metas[1].label}`,
    shortDesc: [metas[0].shortDesc, metas[1].shortDesc].filter(Boolean).join(' • '),
    bgColor: metas[0].bgColor,
    textColor: metas[0].textColor,
    excelFillHex: metas[0].excelFillHex,
    excelFontHex: metas[0].excelFontHex,
    category: metas[0].category,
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

function toRosterMember(m: ScheduleMember): ScheduleRosterMember {
  const entry: ScheduleRosterMember = {
    id: String(m.id || '').trim() || `member-${m.name.toLowerCase().replace(/\s+/g, '_')}`,
    name: String(m.name || '').trim(),
    roleOrArea: String(m.roleOrArea || '').trim(),
  };
  if (m.userId) entry.userId = String(m.userId).trim();
  if (m.userEmail) entry.userEmail = String(m.userEmail).trim().toLowerCase();
  if (m.nameBgColor) {
    entry.nameBgColor = normalizeHex(m.nameBgColor, m.nameBgColor);
    entry.nameTextColor = normalizeHex(m.nameTextColor, '#FFFFFF');
  }
  return entry;
}

/** Extracts persistent team roster (order, names, group colors) without monthly shift cells. */
export function extractRosterFromSchedule(
  data: Pick<MonthlyScheduleData, 'magangRows' | 'freelanceRows'>
): ScheduleRosterSetting {
  return {
    magangRoster: (data.magangRows || []).filter((m) => m?.name?.trim()).map(toRosterMember),
    freelanceRoster: (data.freelanceRows || []).filter((m) => m?.name?.trim()).map(toRosterMember),
    updatedAt: new Date().toISOString(),
  };
}

function parseRosterList(raw: unknown): ScheduleRosterMember[] {
  if (!Array.isArray(raw)) return [];
  const out: ScheduleRosterMember[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = String(obj.name || '').trim();
    if (!name) continue;
    const id = String(obj.id || '').trim() || `member-${name.toLowerCase().replace(/\s+/g, '_')}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const entry: ScheduleRosterMember = {
      id,
      name,
      roleOrArea: String(obj.roleOrArea || '').trim(),
    };
    const userIdRaw = String(obj.userId || '').trim();
    const userEmailRaw = String(obj.userEmail || '').trim().toLowerCase();
    if (userIdRaw) entry.userId = userIdRaw;
    if (userEmailRaw) entry.userEmail = userEmailRaw;
    const bgRaw = String(obj.nameBgColor || '').trim();
    if (bgRaw) {
      entry.nameBgColor = normalizeHex(bgRaw, bgRaw);
      entry.nameTextColor = normalizeHex(obj.nameTextColor, '#FFFFFF');
    }
    out.push(entry);
  }
  return out;
}

export function parseRosterSetting(raw: unknown): ScheduleRosterSetting | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const magangRoster = parseRosterList(obj.magangRoster);
  const freelanceRoster = parseRosterList(obj.freelanceRoster);
  if (magangRoster.length === 0 && freelanceRoster.length === 0) return null;
  return {
    magangRoster,
    freelanceRoster,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
  };
}

/** Merges global roster order & group colors into a month's rows while preserving monthly shift cells. */
export function applyRosterToMonthRows(
  rosterList: ScheduleRosterMember[],
  monthRows: ScheduleMember[]
): ScheduleMember[] {
  if (!Array.isArray(rosterList) || rosterList.length === 0) return monthRows;

  const byId = new Map<string, ScheduleMember>();
  const byName = new Map<string, ScheduleMember>();
  for (const r of monthRows) {
    if (r.id) byId.set(r.id, r);
    const norm = r.name.trim().toLowerCase();
    if (norm && !byName.has(norm)) byName.set(norm, r);
  }

  const matchedIds = new Set<string>();
  const merged: ScheduleMember[] = rosterList.map((rm) => {
    const existing = byId.get(rm.id) || byName.get(rm.name.trim().toLowerCase());
    if (existing) matchedIds.add(existing.id);
    return {
      id: rm.id,
      name: rm.name,
      roleOrArea: rm.roleOrArea || existing?.roleOrArea || '',
      cells: existing?.cells ? { ...existing.cells } : {},
      userId: rm.userId || existing?.userId,
      userEmail: rm.userEmail || existing?.userEmail,
      nameBgColor: rm.nameBgColor,
      nameTextColor: rm.nameBgColor ? rm.nameTextColor || '#FFFFFF' : undefined,
    };
  });

  // Preserve legacy month rows that actually have assigned shift cells
  for (const r of monthRows) {
    if (matchedIds.has(r.id)) continue;
    const hasAnyCell = Object.values(r.cells || {}).some((v) => String(v || '').trim() !== '');
    if (hasAnyCell) {
      merged.push(r);
    }
  }

  return merged;
}

/** Applies a global roster setting to both sections of a monthly schedule. */
export function mergeScheduleWithRoster(
  schedule: MonthlyScheduleData,
  roster: ScheduleRosterSetting | null | undefined
): MonthlyScheduleData {
  if (!roster) return schedule;
  return {
    ...schedule,
    magangRows:
      roster.magangRoster.length > 0
        ? applyRosterToMonthRows(roster.magangRoster, schedule.magangRows)
        : schedule.magangRows,
    freelanceRows:
      roster.freelanceRoster.length > 0
        ? applyRosterToMonthRows(roster.freelanceRoster, schedule.freelanceRows)
        : schedule.freelanceRows,
  };
}

export function getShiftCategory(
  rawCode: string,
  customLegend: ShiftCodeMeta[] = SHIFT_OPTIONS
): ShiftCodeMeta['category'] | null {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || code === 'L') return null;
  const meta = getShiftMeta(code, customLegend);
  const cat = meta?.category || 'other';
  if (cat !== 'other') return cat;
  if (code.startsWith('M')) return 'marketer';
  if (code.startsWith('Q')) return 'qontak';
  if (code.startsWith('T')) return 'ticket';
  return 'other';
}

export function getShiftCategoryLabel(category: ShiftCodeMeta['category'] | null, code: string): string {
  if (category === 'ticket') return 'Ticket';
  if (category === 'marketer') return 'Marketer';
  if (category === 'qontak') return 'Qontak';
  return code.trim().toUpperCase();
}

function getCodeShiftSlots(rawCode: string): { pagi: boolean; malam: boolean } {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || code === 'L') return { pagi: false, malam: false };
  if (code.includes('1-2') || code.includes('1&2') || code === 'FULL') {
    return { pagi: true, malam: true };
  }
  if (code.endsWith('1')) {
    return { pagi: true, malam: false };
  }
  return { pagi: false, malam: true };
}

/**
 * Menghitung bobot skor shift dari kode jadwal (M1/M2 = 1, M1-2/Q1-2/T1-2 = 2, L = 0).
 */
export function getShiftScoreWeight(rawCode?: string | null): number {
  let total = 0;
  for (const part of splitScheduleCellCodes(rawCode)) {
    const slots = getCodeShiftSlots(part);
    total += (slots.pagi ? 1 : 0) + (slots.malam ? 1 : 0);
  }
  return total;
}

/**
 * Mengecek kelengkapan slot kerja Marketer, Qontak, dan Ticket untuk 1 tanggal.
 * - Hari biasa: wajib Shift 2 / Malam (M2, Q2, T2 atau *1-2).
 * - Tanggal merah / akhir pekan: wajib Shift 1 (Pagi) DAN Shift 2 (Malam) untuk M, Q, T.
 */
export function getMissingScheduleJobsForDay(
  daySubCodes: string[],
  isRedDate: boolean,
  customLegend: ShiftCodeMeta[] = SHIFT_OPTIONS
): string[] {
  const coverage: Record<'marketer' | 'qontak' | 'ticket', { pagi: boolean; malam: boolean }> = {
    marketer: { pagi: false, malam: false },
    qontak: { pagi: false, malam: false },
    ticket: { pagi: false, malam: false },
  };

  for (const raw of daySubCodes) {
    for (const sub of splitScheduleCellCodes(raw)) {
      const cat = getShiftCategory(sub, customLegend);
      if (cat !== 'marketer' && cat !== 'qontak' && cat !== 'ticket') continue;
      const slots = getCodeShiftSlots(sub);
      if (slots.pagi) coverage[cat].pagi = true;
      if (slots.malam) coverage[cat].malam = true;
    }
  }

  const jobs: Array<{ key: 'marketer' | 'qontak' | 'ticket'; label: string; prefix: string }> = [
    { key: 'marketer', label: 'Marketer', prefix: 'M' },
    { key: 'qontak', label: 'Qontak', prefix: 'Q' },
    { key: 'ticket', label: 'Ticket', prefix: 'T' },
  ];

  const missing: string[] = [];
  for (const job of jobs) {
    const c = coverage[job.key];
    if (isRedDate) {
      if (!c.pagi && !c.malam) {
        missing.push(`${job.label} (${job.prefix}1 & ${job.prefix}2)`);
      } else if (!c.pagi) {
        missing.push(`${job.label} Shift 1 (${job.prefix}1)`);
      } else if (!c.malam) {
        missing.push(`${job.label} Shift 2 (${job.prefix}2)`);
      }
    } else if (!c.malam) {
      missing.push(`${job.label} (${job.prefix}2)`);
    }
  }

  return missing;
}

function doSingleShiftsConflictOnSameDay(
  codeA: string,
  codeB: string,
  customLegend: ShiftCodeMeta[] = SHIFT_OPTIONS
): boolean {
  const a = String(codeA || '').trim().toUpperCase();
  const b = String(codeB || '').trim().toUpperCase();
  if (!a || !b || a === 'L' || b === 'L') return false;
  if (a === b) return true;

  const catA = getShiftCategory(a, customLegend);
  const catB = getShiftCategory(b, customLegend);
  if (!catA || !catB || catA !== catB) return false;

  const slotsA = getCodeShiftSlots(a);
  const slotsB = getCodeShiftSlots(b);
  return (slotsA.pagi && slotsB.pagi) || (slotsA.malam && slotsB.malam);
}

/**
 * Returns true if two shift codes (including split-cell codes like "T1/M2") overlap
 * on the same shift slot for the same job category on the same day.
 * - Different shift slots (e.g. T1 Pagi vs T2 Sore, M1 vs M2, Q1 vs Q2) do NOT conflict.
 * - Same shift slot (e.g. T1 vs T1, T2 vs T2) or Full (*1-2) vs *1/*2 DO conflict.
 */
export function doShiftsConflictOnSameDay(
  codeA: string,
  codeB: string,
  customLegend: ShiftCodeMeta[] = SHIFT_OPTIONS
): boolean {
  const partsA = splitScheduleCellCodes(codeA);
  const partsB = splitScheduleCellCodes(codeB);
  if (partsA.length === 0 || partsB.length === 0) return false;

  for (const a of partsA) {
    for (const b of partsB) {
      if (doSingleShiftsConflictOnSameDay(a, b, customLegend)) {
        return true;
      }
    }
  }
  return false;
}
