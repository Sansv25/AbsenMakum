import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { todayWITA } from '@/lib/dates';
import { toWhatsAppNumber } from '@/lib/phone';
import { CANONICAL_APP_URL } from '@/lib/url';
import { createDefaultScheduleForMonth } from '@/lib/schedule/defaults';
import { SHIFT_TIMES_SETTING_KEY, parseGlobalShiftTimes } from '@/lib/data/shifts';
import {
  MonthlyScheduleData,
  SCHEDULE_ROSTER_SETTING_KEY,
  ScheduleMember,
  ShiftCodeMeta,
  SHIFT_LEGEND_SETTING_KEY,
  SHIFT_OPTIONS,
  getScheduleSettingKey,
  getShiftCategory,
  getShiftMeta,
  mergeScheduleWithRoster,
  parseRosterSetting,
  parseShiftLegendSetting,
  splitScheduleCellCodes,
} from '@/lib/schedule/types';
import type { JobType, ShiftType } from '@/lib/supabase/types';

export const PIKET_WA_REMINDER_SETTING_KEY = 'piket_wa_reminder_settings';

export const DEFAULT_PIKET_WA_TEMPLATE = `Halo *{name}*, pengingat jadwal piket hari ini ({date}):

• Tugas: *{jobLabel}* (Kode: *{shiftCode}*)
• Shift: *{shiftLabel}* ({scheduleTime})
• Status Absen: *Belum absen mulai piket*{ticketNote}

Mohon segera melakukan absen piket di link berikut:
{absenUrl}

Terima kasih`;

export interface PiketWaReminderLog {
  id: string;
  sentAt: string;
  dateStr: string;
  shiftType: ShiftType;
  memberName: string;
  targetPhone: string;
  jobLabel: string;
  status: 'success' | 'failed';
  detail: string;
}

export const DEFAULT_BOT_SENDER_PHONE = '6285151670374';

export interface PiketWaReminderSettings {
  enabled: boolean;
  fonnteToken: string;
  senderPhone: string;
  webhookAutoReplyEnabled: boolean;
  pagiReminderTime: string; // HH:MM WITA
  malamReminderTime: string; // HH:MM WITA
  skipDayOff: boolean;
  includeTicketWarning: boolean;
  messageTemplate: string;
  customPhones: Record<string, string>; // key: member.id or lowercase member.name
  waActivatedPhones: Record<string, string>; // key: 628..., value: ISO timestamp chat terakhir ke bot
  lastSentDates: Record<string, string>; // key: `${dateStr}_${shiftType}_${jobType}_${memberKey}`
  lastLogs: PiketWaReminderLog[];
  updatedAt?: string;
}

export const DEFAULT_PIKET_WA_SETTINGS: PiketWaReminderSettings = {
  enabled: false,
  fonnteToken: '',
  senderPhone: DEFAULT_BOT_SENDER_PHONE,
  webhookAutoReplyEnabled: true,
  pagiReminderTime: '08:15',
  malamReminderTime: '14:15',
  skipDayOff: false,
  includeTicketWarning: true,
  messageTemplate: DEFAULT_PIKET_WA_TEMPLATE,
  customPhones: {},
  waActivatedPhones: {},
  lastSentDates: {},
  lastLogs: [],
};

export interface TodayPiketReminderCandidate {
  key: string; // `${dateStr}_${shiftType}_${jobType}_${memberId}`
  memberId: string;
  memberName: string;
  section: 'magang' | 'freelance';
  shiftCode: string;
  shiftLabelText: string;
  scheduleTime: string;
  shiftType: ShiftType;
  jobType: JobType;
  jobLabelText: string;
  attendanceStatus: 'belum_absen' | 'sebagian' | 'lengkap';
  hasMulai: boolean;
  hasSelesai: boolean;
  matchedProfileId: string | null;
  matchedProfileName: string | null;
  rawPhone: string | null;
  waTarget: string | null;
  reminderTimeStr: string;
  reminderTimeReached: boolean;
  alreadySentToday: boolean;
  lastSentAt: string | null;
  waActivated: boolean;
}

export interface TodayPiketReminderEvaluation {
  dateStr: string;
  witaTimeStr: string;
  witaMinutes: number;
  isWeekend: boolean;
  holidayName: string | null;
  isDayOff: boolean;
  ticketsSummary: {
    queued: number;
    inConversation: number;
    needsAdmin: number;
  };
  candidates: TodayPiketReminderCandidate[];
  unmatchedMembers: string[];
}

interface ProfilePhoneRow {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  roles?: string[] | null;
  is_approved?: boolean | null;
}

export function getCurrentWitaTimeParts(): {
  dateStr: string;
  timeStr: string;
  minutesOfDay: number;
  dayOfWeek: number;
} {
  const dateStr = todayWITA();
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const wita = new Date(utcMs + 8 * 3600000);
  const hh = String(wita.getHours()).padStart(2, '0');
  const mm = String(wita.getMinutes()).padStart(2, '0');
  const dayOfWeek = wita.getDay() === 0 ? 7 : wita.getDay();
  return {
    dateStr,
    timeStr: `${hh}:${mm}`,
    minutesOfDay: wita.getHours() * 60 + wita.getMinutes(),
    dayOfWeek,
  };
}

function parseTimeMinutes(hhmm: string | undefined, fallbackMin: number): number {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm.trim())) return fallbackMin;
  const [h, m] = hhmm.trim().split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMin;
  }
  return h * 60 + m;
}

function formatDateIndonesian(dateStr: string): string {
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Makassar',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(dt);
  } catch {
    return dateStr;
  }
}

export function normalizePiketWaSettings(raw: unknown): PiketWaReminderSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const customPhonesRaw =
    obj.customPhones && typeof obj.customPhones === 'object'
      ? (obj.customPhones as Record<string, unknown>)
      : {};
  const customPhones: Record<string, string> = {};
  for (const [k, v] of Object.entries(customPhonesRaw)) {
    if (typeof v === 'string' && v.trim()) {
      customPhones[k] = v.trim();
    }
  }

  const lastSentRaw =
    obj.lastSentDates && typeof obj.lastSentDates === 'object'
      ? (obj.lastSentDates as Record<string, unknown>)
      : {};
  const lastSentDates: Record<string, string> = {};
  const today = todayWITA();
  for (const [k, v] of Object.entries(lastSentRaw)) {
    // Simpan hanya riwayat 7 hari terakhir agar JSON settings tetap ringan
    const keyDate = k.slice(0, 10);
    if (typeof v === 'string' && (!/^\d{4}-\d{2}-\d{2}$/.test(keyDate) || keyDate >= getOffsetDateStr(today, -7))) {
      lastSentDates[k] = v;
    }
  }

  const logsRaw = Array.isArray(obj.lastLogs) ? obj.lastLogs : [];
  const lastLogs: PiketWaReminderLog[] = logsRaw
    .filter((item): item is PiketWaReminderLog => Boolean(item && typeof item === 'object'))
    .slice(0, 25);

  const waActivatedRaw =
    obj.waActivatedPhones && typeof obj.waActivatedPhones === 'object'
      ? (obj.waActivatedPhones as Record<string, unknown>)
      : {};
  const waActivatedPhones: Record<string, string> = {};
  for (const [k, v] of Object.entries(waActivatedRaw)) {
    const normalizedKey = toWhatsAppNumber(k);
    if (normalizedKey && typeof v === 'string' && v.trim()) {
      waActivatedPhones[normalizedKey] = v.trim();
    }
  }

  const rawSender = typeof obj.senderPhone === 'string' ? toWhatsAppNumber(obj.senderPhone) : '';
  const senderPhone = isUsableWaNumber(rawSender)
    ? rawSender
    : DEFAULT_BOT_SENDER_PHONE;

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_PIKET_WA_SETTINGS.enabled,
    fonnteToken:
      typeof obj.fonnteToken === 'string' ? obj.fonnteToken.trim() : DEFAULT_PIKET_WA_SETTINGS.fonnteToken,
    senderPhone,
    webhookAutoReplyEnabled:
      typeof obj.webhookAutoReplyEnabled === 'boolean'
        ? obj.webhookAutoReplyEnabled
        : DEFAULT_PIKET_WA_SETTINGS.webhookAutoReplyEnabled,
    pagiReminderTime:
      typeof obj.pagiReminderTime === 'string' && /^\d{2}:\d{2}$/.test(obj.pagiReminderTime.trim())
        ? obj.pagiReminderTime.trim()
        : DEFAULT_PIKET_WA_SETTINGS.pagiReminderTime,
    malamReminderTime:
      typeof obj.malamReminderTime === 'string' && /^\d{2}:\d{2}$/.test(obj.malamReminderTime.trim())
        ? obj.malamReminderTime.trim()
        : DEFAULT_PIKET_WA_SETTINGS.malamReminderTime,
    skipDayOff: typeof obj.skipDayOff === 'boolean' ? obj.skipDayOff : false,
    includeTicketWarning:
      typeof obj.includeTicketWarning === 'boolean' ? obj.includeTicketWarning : true,
    messageTemplate:
      typeof obj.messageTemplate === 'string' && obj.messageTemplate.trim()
        ? obj.messageTemplate
        : DEFAULT_PIKET_WA_TEMPLATE,
    customPhones,
    waActivatedPhones,
    lastSentDates,
    lastLogs,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
  };
}

function getOffsetDateStr(baseDateStr: string, offsetDays: number): string {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export async function getPiketWaReminderSettings(
  client?: SupabaseClient
): Promise<PiketWaReminderSettings> {
  const supabase = client ?? (await createServerClient());
  const { data } = await supabase
    .from('ticketing_settings')
    .select('value')
    .eq('key', PIKET_WA_REMINDER_SETTING_KEY)
    .maybeSingle();

  return normalizePiketWaSettings(data?.value);
}

export async function savePiketWaReminderSettings(
  settings: PiketWaReminderSettings,
  client?: SupabaseClient
): Promise<{ success: boolean; settings: PiketWaReminderSettings; error?: string }> {
  const supabase = client ?? (await createServerClient());
  const normalized = normalizePiketWaSettings({
    ...settings,
    updatedAt: new Date().toISOString(),
  });

  const { error } = await supabase.from('ticketing_settings').upsert({
    key: PIKET_WA_REMINDER_SETTING_KEY,
    value: normalized,
    updated_at: normalized.updatedAt,
  });

  if (error) {
    return { success: false, settings: normalized, error: error.message };
  }
  return { success: true, settings: normalized };
}

function mapSingleCodeToJobAndShifts(
  code: string,
  legend: ShiftCodeMeta[]
): { code: string; jobType: JobType; jobLabelText: string; shifts: ShiftType[]; meta: ShiftCodeMeta | null } | null {
  if (!code || code === 'L') return null;

  const meta = getShiftMeta(code, legend);
  const cat = getShiftCategory(code, legend);

  let jobType: JobType | null = null;
  if (cat === 'marketer') jobType = 'marketer';
  else if (cat === 'qontak') jobType = 'qontak';
  else if (cat === 'ticket') jobType = 'tiket';
  else if (code.startsWith('M')) jobType = 'marketer';
  else if (code.startsWith('Q')) jobType = 'qontak';
  else if (code.startsWith('T')) jobType = 'tiket';

  if (!jobType) return null;

  const jobLabelText =
    jobType === 'marketer' ? 'Marketer' : jobType === 'qontak' ? 'Qontak' : 'Tiket';

  let shifts: ShiftType[];
  if (code.includes('1-2') || code.includes('1&2') || code === 'FULL') {
    shifts = ['pagi', 'malam'];
  } else if (code.endsWith('1')) {
    shifts = ['pagi'];
  } else if (code.endsWith('2')) {
    shifts = ['malam'];
  } else {
    shifts = ['malam'];
  }

  return { code, jobType, jobLabelText, shifts, meta };
}

function mapCodeToAssignments(
  rawCode: string,
  legend: ShiftCodeMeta[]
): Array<{ code: string; jobType: JobType; jobLabelText: string; shifts: ShiftType[]; meta: ShiftCodeMeta | null }> {
  const parts = splitScheduleCellCodes(rawCode);
  const out: Array<{ code: string; jobType: JobType; jobLabelText: string; shifts: ShiftType[]; meta: ShiftCodeMeta | null }> = [];
  for (const part of parts) {
    const mapped = mapSingleCodeToJobAndShifts(part, legend);
    if (mapped) out.push(mapped);
  }
  return out;
}

export function isUsableWaNumber(waNum: string): boolean {
  if (!waNum || !/^628[1-9][0-9]{7,12}$/.test(waNum)) return false;
  // Tolak nomor placeholder dummy seperti 62123123123123
  if (/^62(123)+/.test(waNum)) return false;
  return true;
}

export function buildBotVcardContent(senderPhone: string): string {
  const wa = toWhatsAppNumber(senderPhone) || DEFAULT_BOT_SENDER_PHONE;
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'FN:Bot Pengingat Piket ICONNET',
    'N:ICONNET;Bot Pengingat Piket;;;',
    'ORG:ICONNET Magang & Piket',
    `TEL;TYPE=CELL,VOICE:+${wa}`,
    'NOTE:Simpan nomor ini agar pengingat jadwal piket & tiket WhatsApp masuk lancar.',
    'END:VCARD',
    '',
  ].join('\r\n');
}

export function matchMemberToPhone(
  member: ScheduleMember,
  profiles: ProfilePhoneRow[],
  customPhones: Record<string, string>
): {
  matchedProfileId: string | null;
  matchedProfileName: string | null;
  rawPhone: string | null;
  waTarget: string | null;
} {
  const cleanName = member.name.trim().toLowerCase();
  const overridePhone =
    customPhones[member.id] ||
    customPhones[member.name] ||
    customPhones[cleanName] ||
    null;

  if (overridePhone) {
    const wa = toWhatsAppNumber(overridePhone);
    if (isUsableWaNumber(wa)) {
      return {
        matchedProfileId: member.userId || null,
        matchedProfileName: 'Nomor Custom Manual',
        rawPhone: overridePhone,
        waTarget: wa,
      };
    }
  }

  // Prioritas 1: Relasi langsung via userId atau userEmail yang terhubung di Jadwal Piket
  if (member.userId) {
    const linked = profiles.find((p) => p.id === member.userId);
    if (linked) {
      const wa = toWhatsAppNumber(linked.phone);
      return {
        matchedProfileId: linked.id,
        matchedProfileName: linked.full_name || linked.email || null,
        rawPhone: linked.phone || null,
        waTarget: isUsableWaNumber(wa) ? wa : null,
      };
    }
  }

  if (member.userEmail) {
    const cleanEmail = member.userEmail.trim().toLowerCase();
    const linkedByEmail = profiles.find(
      (p) => (p.email || '').trim().toLowerCase() === cleanEmail
    );
    if (linkedByEmail) {
      const wa = toWhatsAppNumber(linkedByEmail.phone);
      return {
        matchedProfileId: linkedByEmail.id,
        matchedProfileName: linkedByEmail.full_name || linkedByEmail.email || null,
        rawPhone: linkedByEmail.phone || null,
        waTarget: isUsableWaNumber(wa) ? wa : null,
      };
    }
  }

  const validProfiles = profiles.filter((p) => p.full_name && p.phone);
  const scored: Array<{ score: number; profile: ProfilePhoneRow }> = [];

  for (const p of validProfiles) {
    const fullLower = (p.full_name || '').trim().toLowerCase();
    if (!fullLower) continue;
    const words = fullLower.split(/\s+/);

    let score = 0;
    if (fullLower === cleanName) {
      score = 100;
    } else if (words.includes(cleanName)) {
      score = 85;
    } else if (cleanName.length >= 4 && words.some((w) => w.startsWith(cleanName) || cleanName.startsWith(w))) {
      score = 70;
    } else if (cleanName.length >= 4 && fullLower.includes(cleanName)) {
      score = 50;
    }

    if (score > 0) {
      if (p.is_approved) score += 5;
      scored.push({ score, profile: p });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.profile;
  if (!best) {
    return {
      matchedProfileId: null,
      matchedProfileName: null,
      rawPhone: null,
      waTarget: null,
    };
  }

  const wa = toWhatsAppNumber(best.phone);
  return {
    matchedProfileId: best.id,
    matchedProfileName: best.full_name || best.email || null,
    rawPhone: best.phone || null,
    waTarget: isUsableWaNumber(wa) ? wa : null,
  };
}

export async function evaluateTodayPiketReminders(
  client?: SupabaseClient,
  settingsOverride?: PiketWaReminderSettings
): Promise<TodayPiketReminderEvaluation> {
  const supabase = client ?? (await createServerClient());
  const settings = settingsOverride ?? (await getPiketWaReminderSettings(supabase));
  const { dateStr, timeStr, minutesOfDay, dayOfWeek } = getCurrentWitaTimeParts();
  const yearMonth = dateStr.slice(0, 7);
  const scheduleKey = getScheduleSettingKey(yearMonth);

  const [
    { data: settingsRows },
    { data: holidayData },
    { data: attendancesData },
    { data: profilesData },
    { data: ticketsData },
  ] = await Promise.all([
    supabase
      .from('ticketing_settings')
      .select('key, value')
      .in('key', [
        scheduleKey,
        SHIFT_LEGEND_SETTING_KEY,
        SCHEDULE_ROSTER_SETTING_KEY,
        SHIFT_TIMES_SETTING_KEY,
      ]),
    supabase
      .from('holidays')
      .select('id, name')
      .eq('holiday_date', dateStr)
      .maybeSingle(),
    supabase
      .from('attendances')
      .select('id, work_date, shift_type, job_type, note, user_id')
      .eq('work_date', dateStr),
    supabase
      .from('profiles')
      .select('id, full_name, email, phone, roles, is_approved'),
    supabase
      .from('tickets')
      .select('id, status')
      .in('status', ['queued', 'in_conversation', 'needs_admin']),
  ]);

  const legendRow = settingsRows?.find((r) => r.key === SHIFT_LEGEND_SETTING_KEY);
  const legend = legendRow?.value ? parseShiftLegendSetting(legendRow.value) : SHIFT_OPTIONS;

  const shiftTimesRow = settingsRows?.find((r) => r.key === SHIFT_TIMES_SETTING_KEY);
  const globalShiftTimes = parseGlobalShiftTimes(shiftTimesRow?.value);
  const pagiScheduleLabel = `${globalShiftTimes.pagi.start} - ${globalShiftTimes.pagi.end}`;
  const malamScheduleLabel = `${globalShiftTimes.malam.start} - ${globalShiftTimes.malam.end}`;

  const schedRow = settingsRows?.find((r) => r.key === scheduleKey);
  const rosterRow = settingsRows?.find((r) => r.key === SCHEDULE_ROSTER_SETTING_KEY);
  const roster = rosterRow?.value ? parseRosterSetting(rosterRow.value) : null;
  const fallbackSched = createDefaultScheduleForMonth(yearMonth);
  const rawSched = schedRow?.value as Partial<MonthlyScheduleData> | null;
  const scheduleData: MonthlyScheduleData = mergeScheduleWithRoster(
    {
      month: yearMonth,
      redDates: Array.isArray(rawSched?.redDates) ? rawSched.redDates : fallbackSched.redDates,
      magangRows: Array.isArray(rawSched?.magangRows) ? rawSched.magangRows : fallbackSched.magangRows,
      freelanceRows: Array.isArray(rawSched?.freelanceRows) ? rawSched.freelanceRows : fallbackSched.freelanceRows,
    },
    roster
  );

  const attendances = (attendancesData ?? []) as Array<{
    id: string;
    work_date: string;
    shift_type: ShiftType;
    job_type: JobType;
    note: string | null;
  }>;
  const attIds = attendances.map((a) => a.id);
  const { data: attachmentsData } =
    attIds.length > 0
      ? await supabase
          .from('attachments')
          .select('id, attendance_id, kind')
          .in('attendance_id', attIds)
      : { data: [] };

  const attachMap = new Map<string, Array<{ kind: string }>>();
  for (const att of (attachmentsData ?? []) as Array<{ attendance_id: string; kind: string }>) {
    if (!attachMap.has(att.attendance_id)) attachMap.set(att.attendance_id, []);
    attachMap.get(att.attendance_id)!.push({ kind: att.kind });
  }

  const attByShiftJob = new Map<
    string,
    { status: 'belum_absen' | 'sebagian' | 'lengkap'; hasMulai: boolean; hasSelesai: boolean }
  >();
  for (const a of attendances) {
    const list = attachMap.get(a.id) ?? [];
    const hasMulai = list.some((x) => x.kind === 'mulai');
    const hasSelesai = list.some((x) => x.kind === 'selesai');
    const aktivitasCount = list.filter((x) => x.kind === 'aktivitas').length;
    const hasNote = Boolean(a.note && a.note.trim().length > 0);

    let status: 'belum_absen' | 'sebagian' | 'lengkap' = 'belum_absen';
    if (hasMulai && hasSelesai && aktivitasCount >= 2) {
      status = 'lengkap';
    } else if (hasMulai || hasSelesai || list.length > 0 || hasNote) {
      status = 'sebagian';
    }

    attByShiftJob.set(`${a.shift_type}_${a.job_type || 'marketer'}`, {
      status,
      hasMulai,
      hasSelesai,
    });
  }

  const ticketsList = (ticketsData ?? []) as Array<{ status: string }>;
  const ticketsSummary = {
    queued: ticketsList.filter((t) => t.status === 'queued').length,
    inConversation: ticketsList.filter((t) => t.status === 'in_conversation').length,
    needsAdmin: ticketsList.filter((t) => t.status === 'needs_admin').length,
  };

  const profiles = (profilesData ?? []) as ProfilePhoneRow[];
  const pagiTargetMin = parseTimeMinutes(settings.pagiReminderTime, 8 * 60 + 15);
  const malamTargetMin = parseTimeMinutes(settings.malamReminderTime, 14 * 60 + 15);

  const isWeekend = dayOfWeek === 6 || dayOfWeek === 7;
  const holidayName = holidayData?.name ? String(holidayData.name) : null;
  const isRedDateInSchedule = scheduleData.redDates.includes(dateStr);
  const isDayOff = Boolean(holidayName || isWeekend || isRedDateInSchedule);

  const candidates: TodayPiketReminderCandidate[] = [];
  const unmatchedSet = new Set<string>();

  const processRows = (section: 'magang' | 'freelance', rows: ScheduleMember[]) => {
    for (const member of rows) {
      const cellCode = (member.cells?.[dateStr] || '').trim().toUpperCase();
      if (!cellCode || cellCode === 'L') continue;

      const assignments = mapCodeToAssignments(cellCode, legend);
      if (assignments.length === 0) continue;

      const match = matchMemberToPhone(member, profiles, settings.customPhones);
      if (!match.waTarget) {
        unmatchedSet.add(member.name);
      }

      for (const mapped of assignments) {
        for (const shiftType of mapped.shifts) {
          const attState = attByShiftJob.get(`${shiftType}_${mapped.jobType}`);
          const attendanceStatus = attState?.status ?? 'belum_absen';
          const hasMulai = attState?.hasMulai ?? false;
          const hasSelesai = attState?.hasSelesai ?? false;

          const reminderTimeStr =
            shiftType === 'pagi' ? settings.pagiReminderTime : settings.malamReminderTime;
          const targetMin = shiftType === 'pagi' ? pagiTargetMin : malamTargetMin;
          const reminderTimeReached = minutesOfDay >= targetMin;

          const dedupeKey = `${dateStr}_${shiftType}_${mapped.jobType}_${member.id}`;
          const lastSentAt = settings.lastSentDates[dedupeKey] || null;
          const alreadySentToday = Boolean(lastSentAt);

          const defaultScheduleTime =
            shiftType === 'pagi' ? pagiScheduleLabel : malamScheduleLabel;

          candidates.push({
            key: dedupeKey,
            memberId: member.id,
            memberName: member.name,
            section,
            shiftCode: mapped.code,
            shiftLabelText: shiftType === 'pagi' ? 'Shift 1 (Pagi)' : 'Shift 2 (Malam)',
            scheduleTime: defaultScheduleTime,
            shiftType,
            jobType: mapped.jobType,
            jobLabelText: mapped.jobLabelText,
            attendanceStatus,
            hasMulai,
            hasSelesai,
            matchedProfileId: match.matchedProfileId,
            matchedProfileName: match.matchedProfileName,
            rawPhone: match.rawPhone,
            waTarget: match.waTarget,
            reminderTimeStr,
            reminderTimeReached,
            alreadySentToday,
            lastSentAt,
            waActivated: Boolean(
              match.waTarget && settings.waActivatedPhones[match.waTarget]
            ),
          });
        }
      }
    }
  };

  processRows('magang', scheduleData.magangRows);
  processRows('freelance', scheduleData.freelanceRows);

  return {
    dateStr,
    witaTimeStr: timeStr,
    witaMinutes: minutesOfDay,
    isWeekend,
    holidayName,
    isDayOff,
    ticketsSummary,
    candidates,
    unmatchedMembers: Array.from(unmatchedSet),
  };
}

export function formatPiketReminderMessage(
  template: string,
  candidate: TodayPiketReminderCandidate,
  evaluation: TodayPiketReminderEvaluation,
  baseUrl: string,
  includeTicketWarning: boolean
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const absenUrl = `${cleanBase}/absen/${evaluation.dateStr}/${candidate.shiftType}`;
  const ticketUrl = `${cleanBase}/ticketing`;

  let ticketNote = '';
  const { queued, inConversation, needsAdmin } = evaluation.ticketsSummary;
  if (includeTicketWarning && candidate.jobType === 'tiket') {
    const parts: string[] = [];
    if (queued > 0) parts.push(`${queued} antrean`);
    if (needsAdmin > 0) parts.push(`${needsAdmin} butuh admin`);
    if (inConversation > 0) parts.push(`${inConversation} sedang berjalan`);
    if (parts.length > 0) {
      ticketNote = `\n• Info Tiket: Ada *${parts.join(', ')}* (${ticketUrl})`;
    }
  }

  return template
    .replace(/\{name\}/g, candidate.memberName)
    .replace(/\{shiftCode\}/g, candidate.shiftCode)
    .replace(/\{jobLabel\}/g, candidate.jobLabelText)
    .replace(/\{shiftLabel\}/g, candidate.shiftLabelText)
    .replace(/\{date\}/g, formatDateIndonesian(evaluation.dateStr))
    .replace(/\{scheduleTime\}/g, candidate.scheduleTime)
    .replace(/\{absenUrl\}/g, absenUrl)
    .replace(/\{ticketUrl\}/g, ticketUrl)
    .replace(/\{ticketNote\}/g, ticketNote);
}

export async function sendFonnteWhatsApp(params: {
  token: string;
  target: string;
  message: string;
  delay?: string;
  inboxid?: string;
  fileUrl?: string;
  filename?: string;
  poll?: {
    name: string;
    choices: string[];
    select?: 'single' | 'multiple';
  };
}): Promise<{ ok: boolean; detail: string; messageId?: string }> {
  const token = params.token.trim();
  if (!token) {
    return { ok: false, detail: 'Token Fonnte belum diatur.' };
  }

  const executeSend = async (includeInboxId: boolean) => {
    const body = new URLSearchParams();
    body.set('target', params.target);
    body.set('message', params.message);
    body.set('countryCode', '62');
    if (params.delay) {
      body.set('delay', params.delay);
    }
    if (includeInboxId && params.inboxid) {
      body.set('inboxid', params.inboxid);
    }
    if (params.fileUrl) {
      body.set('url', params.fileUrl);
    }
    if (params.filename) {
      body.set('filename', params.filename);
    }
    if (params.poll && params.poll.name.trim() && params.poll.choices.length >= 2) {
      body.set('pollname', params.poll.name.trim());
      body.set(
        'choices',
        params.poll.choices
          .map((c) => c.replace(/,/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 12)
          .join(',')
      );
      body.set('select', params.poll.select || 'single');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch('https://api.fonnte.com/send', {
        method: 'POST',
        headers: {
          Authorization: token,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: controller.signal,
      });

      const json = (await res.json().catch(() => null)) as
        | { status?: boolean; reason?: string; detail?: string; id?: Array<string | number> }
        | null;

      const messageId =
        Array.isArray(json?.id) && json.id.length > 0 ? String(json.id[0]) : undefined;

      if (res.ok && json?.status !== false) {
        const baseDetail = json?.detail || 'Pesan WhatsApp masuk antrean Fonnte';
        return {
          ok: true,
          rejectedByApi: false,
          detail: messageId ? `${baseDetail} (ID: ${messageId})` : baseDetail,
          messageId,
        };
      }

      const failDetail = json?.reason || json?.detail || `HTTP ${res.status} dari Fonnte`;
      return {
        ok: false,
        rejectedByApi: Boolean(json && json.status === false),
        detail: failDetail,
        messageId,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        rejectedByApi: false,
        detail: err instanceof Error ? err.message : 'Gagal menghubungi API Fonnte',
      };
    } finally {
      clearTimeout(timeout);
    }
  };

  // Kirim 1x saja (jangan retry timeout/5xx agar tidak terjadi pesan WA ganda di antrean Fonnte)
  const firstAttempt = await executeSend(Boolean(params.inboxid));
  if (firstAttempt.ok) {
    return {
      ok: true,
      detail: firstAttempt.detail,
      messageId: firstAttempt.messageId,
    };
  }

  // Jika Fonnte eksplisit menolak (status: false, belum masuk antrean) karena inboxid basi/tidak ditemukan,
  // kirim ulang 1x tanpa inboxid agar balasan WA tetap sampai ke grup.
  if (
    params.inboxid &&
    firstAttempt.rejectedByApi &&
    /inbox|reply|message/i.test(firstAttempt.detail)
  ) {
    const fallbackAttempt = await executeSend(false);
    return {
      ok: fallbackAttempt.ok,
      detail: fallbackAttempt.detail,
      messageId: fallbackAttempt.messageId,
    };
  }

  return {
    ok: false,
    detail: firstAttempt.detail,
    messageId: firstAttempt.messageId,
  };
}

export async function runPiketWaReminders(
  client?: SupabaseClient,
  options?: {
    force?: boolean;
    targetKeys?: string[];
    baseUrl?: string;
  }
): Promise<{
  success: boolean;
  skippedReason?: string;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  results: Array<{
    key: string;
    memberName: string;
    shiftType: ShiftType;
    jobLabel: string;
    targetPhone: string;
    status: 'success' | 'failed';
    detail: string;
  }>;
}> {
  const supabase = client ?? (await createServerClient());
  const settings = await getPiketWaReminderSettings(supabase);
  const force = Boolean(options?.force);

  if (!force && !settings.enabled) {
    return {
      success: true,
      skippedReason: 'Pengingat WA Fonnte sedang nonaktif.',
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      results: [],
    };
  }

  const effectiveToken = settings.fonnteToken || (process.env.FONNTE_TOKEN || '').trim();
  if (!effectiveToken) {
    return {
      success: false,
      skippedReason: 'Token Fonnte belum diisi di Pengaturan WA maupun env FONNTE_TOKEN.',
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      results: [],
    };
  }

  const evaluation = await evaluateTodayPiketReminders(supabase, settings);

  if (!force && settings.skipDayOff && evaluation.isDayOff) {
    return {
      success: true,
      skippedReason: `Hari ini hari libur (${evaluation.holidayName || 'Akhir Pekan'}).`,
      sentCount: 0,
      failedCount: 0,
      skippedCount: evaluation.candidates.length,
      results: [],
    };
  }

  const baseUrl = (options?.baseUrl || CANONICAL_APP_URL).replace(/\/+$/, '');

  const targetKeySet = options?.targetKeys ? new Set(options.targetKeys) : null;

  const eligible = evaluation.candidates.filter((c) => {
    if (targetKeySet && !targetKeySet.has(c.key)) return false;
    if (c.hasMulai) return false;
    if (!c.waTarget) return false;
    if (!force && (!c.reminderTimeReached || c.alreadySentToday)) return false;
    return true;
  });

  if (eligible.length === 0) {
    return {
      success: true,
      skippedReason: 'Tidak ada petugas piket terjadwal yang perlu diingatkan saat ini.',
      sentCount: 0,
      failedCount: 0,
      skippedCount: evaluation.candidates.length,
      results: [],
    };
  }

  const nextLastSent = { ...settings.lastSentDates };
  const newLogs: PiketWaReminderLog[] = [];
  const results: Array<{
    key: string;
    memberName: string;
    shiftType: ShiftType;
    jobLabel: string;
    targetPhone: string;
    status: 'success' | 'failed';
    detail: string;
  }> = [];

  let sentCount = 0;
  let failedCount = 0;

  for (let i = 0; i < eligible.length; i++) {
    const candidate = eligible[i];
    if (i > 0) {
      // Beri jeda antar request untuk menekan risiko rate-limit / Error 463 WhatsApp
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }

    const msg = formatPiketReminderMessage(
      settings.messageTemplate,
      candidate,
      evaluation,
      baseUrl,
      settings.includeTicketWarning
    );

    const sendRes = await sendFonnteWhatsApp({
      token: effectiveToken,
      target: candidate.waTarget!,
      message: msg,
      delay: eligible.length > 1 ? '3-8' : undefined,
    });

    const nowIso = new Date().toISOString();
    const status = sendRes.ok ? 'success' : 'failed';

    if (sendRes.ok) {
      sentCount++;
      nextLastSent[candidate.key] = nowIso;
    } else {
      failedCount++;
    }

    newLogs.push({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sentAt: nowIso,
      dateStr: evaluation.dateStr,
      shiftType: candidate.shiftType,
      memberName: candidate.memberName,
      targetPhone: candidate.waTarget!,
      jobLabel: `${candidate.jobLabelText} (${candidate.shiftCode})`,
      status,
      detail: sendRes.detail,
    });

    results.push({
      key: candidate.key,
      memberName: candidate.memberName,
      shiftType: candidate.shiftType,
      jobLabel: `${candidate.jobLabelText} (${candidate.shiftCode})`,
      targetPhone: candidate.waTarget!,
      status,
      detail: sendRes.detail,
    });
  }

  await savePiketWaReminderSettings(
    {
      ...settings,
      lastSentDates: nextLastSent,
      lastLogs: [...newLogs, ...settings.lastLogs].slice(0, 25),
    },
    supabase
  );

  return {
    success: failedCount === 0 || sentCount > 0,
    sentCount,
    failedCount,
    skippedCount: Math.max(0, evaluation.candidates.length - eligible.length),
    results,
  };
}
