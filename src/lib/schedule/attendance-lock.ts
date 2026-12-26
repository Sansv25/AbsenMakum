import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { toWhatsAppNumber } from '@/lib/phone';
import { createDefaultScheduleForMonth } from '@/lib/schedule/defaults';
import {
  MonthlyScheduleData,
  SCHEDULE_ROSTER_SETTING_KEY,
  SHIFT_LEGEND_SETTING_KEY,
  ScheduleMember,
  ShiftCodeMeta,
  getScheduleSettingKey,
  getShiftCategory,
  getShiftMeta,
  mergeScheduleWithRoster,
  parseRosterSetting,
  parseShiftLegendSetting,
  splitScheduleCellCodes,
} from '@/lib/schedule/types';
import type { JobType, ShiftType } from '@/lib/supabase/types';

export const SCHEDULE_SWAPS_SETTING_KEY = 'piket_schedule_swaps';
export const SCHEDULE_AUDIT_SETTING_KEY = 'piket_schedule_audit_logs';
export const PIKET_WA_REMINDER_SETTING_KEY = 'piket_wa_reminder_settings';

export interface SchedulePrefetchedData {
  settingsMap?: Map<string, unknown>;
  profiles?: ProfileLookupRow[];
  holidays?: Array<{ holiday_date: string; name: string }>;
  attendances?: Array<{
    id: string;
    work_date: string;
    shift_type: ShiftType;
    job_type: JobType;
    note: string | null;
  }>;
  attachments?: Array<{ attendance_id: string; kind: string }>;
  attendanceMonth?: string;
}

export type ScheduleSwapMode = 'direct' | 'replace' | 'open';
export type ScheduleSwapStatus = 'open' | 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface ScheduleSwapRequest {
  id: string;
  mode: ScheduleSwapMode;
  requesterUserId: string;
  requesterName: string;
  requesterSection: 'magang' | 'freelance';
  requesterMemberId: string;
  requesterMemberName: string;
  requesterDate: string;
  requesterCode: string;
  targetSection: 'magang' | 'freelance';
  targetMemberId: string;
  targetMemberName: string;
  targetMatchedUserId: string | null;
  targetDate: string;
  targetCode: string;
  reason: string;
  status: ScheduleSwapStatus;
  createdAt: string;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
}

export interface ScheduleAuditChangeItem {
  dateStr: string;
  memberName: string;
  section?: 'magang' | 'freelance';
  fromCode: string;
  toCode: string;
}

export interface ScheduleAuditLogEntry {
  id: string;
  createdAt: string;
  actorUserId: string;
  actorName: string;
  category: 'swap' | 'auto_link' | 'holiday' | 'schedule' | 'attendance';
  summary: string;
  month?: string;
  dates?: string[];
  changes?: ScheduleAuditChangeItem[];
}

export interface InvalidScheduleAttendanceItem {
  attendanceId: string;
  workDate: string;
  shiftType: ShiftType;
  jobType: JobType;
  reason: 'mismatch' | 'unscheduled';
  actualUserId: string;
  actualUserName: string;
  actualUserEmail: string | null;
  scheduledOfficers: Array<{
    memberName: string;
    shiftCode: string;
    section: 'magang' | 'freelance';
  }>;
  attachmentCount: number;
  hasNote: boolean;
}

export interface UpcomingUserShiftItem {
  dateStr: string;
  shiftCode: string;
  shiftLabel: string;
  jobType: JobType;
  shifts: ShiftType[];
  status: 'kosong' | 'sebagian' | 'lengkap';
  isHoliday: boolean;
  holidayName?: string;
}

export interface SchedulePlanRealizationRow {
  memberId: string;
  memberName: string;
  section: 'magang' | 'freelance';
  userId: string | null;
  userEmail: string | null;
  plannedToDate: number;
  completedFull: number;
  completedPartial: number;
  missedToDate: number;
  upcomingRemaining: number;
}

export interface ProfileLookupRow {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  is_approved?: boolean | null;
}

export interface ScheduleUserContext {
  userId: string | null;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  isMaster: boolean;
}

export interface AssignedScheduleOfficer {
  section: 'magang' | 'freelance';
  memberId: string;
  memberName: string;
  shiftCode: string;
  shiftLabel: string;
  matchedUserId: string | null;
  matchedProfileName: string | null;
  isCurrentUser: boolean;
}

export interface ScheduleSlotAccess {
  workDate: string;
  shiftType: ShiftType;
  jobType: JobType;
  hasScheduleAssignment: boolean;
  assignedOfficers: AssignedScheduleOfficer[];
  isAssignedUser: boolean;
  canBypassSchedule: boolean;
  isAllowed: boolean;
  blockReason: string | null;
}

function mapSingleScheduleCode(
  code: string,
  legend: ShiftCodeMeta[]
): { code: string; jobType: JobType; shifts: ShiftType[]; meta: ShiftCodeMeta | null } | null {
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

  return { code, jobType, shifts, meta };
}

export function mapScheduleCodeToAssignments(
  rawCode: string,
  legend: ShiftCodeMeta[]
): Array<{ code: string; jobType: JobType; shifts: ShiftType[]; meta: ShiftCodeMeta | null }> {
  const parts = splitScheduleCellCodes(rawCode);
  const out: Array<{ code: string; jobType: JobType; shifts: ShiftType[]; meta: ShiftCodeMeta | null }> = [];
  for (const part of parts) {
    const mapped = mapSingleScheduleCode(part, legend);
    if (mapped) out.push(mapped);
  }
  return out;
}

export function mapScheduleCodeToJobAndShifts(
  rawCode: string,
  legend: ShiftCodeMeta[]
): { jobType: JobType; shifts: ShiftType[]; meta: ShiftCodeMeta | null } | null {
  const first = mapScheduleCodeToAssignments(rawCode, legend)[0];
  if (!first) return null;
  return { jobType: first.jobType, shifts: first.shifts, meta: first.meta };
}

function normalizeCustomPhonesMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const mapSource =
    obj.customPhones && typeof obj.customPhones === 'object'
      ? (obj.customPhones as Record<string, unknown>)
      : {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(mapSource)) {
    const cleanKey = k.trim();
    const cleanVal = String(v || '').trim();
    if (cleanKey && cleanVal) out[cleanKey] = cleanVal;
  }
  return out;
}

export function matchScheduleMemberToProfile(
  member: Pick<ScheduleMember, 'id' | 'name' | 'userId' | 'userEmail'>,
  profiles: ProfileLookupRow[],
  customPhones: Record<string, string> = {}
): { matchedUserId: string | null; matchedProfileName: string | null } {
  if (member.userId) {
    const byId = profiles.find((p) => p.id === member.userId);
    if (byId) {
      return {
        matchedUserId: byId.id,
        matchedProfileName:
          byId.full_name || byId.email || member.userEmail || member.name || null,
      };
    }
    // Bila member.userId masih UUID lama (mis. hasil migrasi), lanjutkan pencocokan ke userEmail/nama
  }

  if (member.userEmail) {
    const targetEmail = member.userEmail.trim().toLowerCase();
    const byEmail = profiles.find(
      (p) => (p.email || '').trim().toLowerCase() === targetEmail
    );
    if (byEmail) {
      return {
        matchedUserId: byEmail.id,
        matchedProfileName: byEmail.full_name || byEmail.email || null,
      };
    }
  }

  const cleanName = member.name.trim().toLowerCase();
  if (!cleanName) return { matchedUserId: null, matchedProfileName: null };

  const overridePhone =
    customPhones[member.id] ||
    customPhones[member.name] ||
    customPhones[cleanName] ||
    null;

  if (overridePhone) {
    const targetWa = toWhatsAppNumber(overridePhone);
    if (targetWa) {
      const byPhone = profiles.find((p) => toWhatsAppNumber(p.phone) === targetWa);
      if (byPhone) {
        return {
          matchedUserId: byPhone.id,
          matchedProfileName: byPhone.full_name || byPhone.email || null,
        };
      }
    }
  }

  const scored: Array<{ score: number; profile: ProfileLookupRow }> = [];

  for (const p of profiles) {
    const fullLower = (p.full_name || '').trim().toLowerCase();
    const emailPrefix = (p.email || '').split('@')[0]?.trim().toLowerCase() || '';
    const words = fullLower ? fullLower.split(/\s+/) : [];

    let score = 0;
    if (fullLower && fullLower === cleanName) {
      score = 100;
    } else if (words.includes(cleanName)) {
      score = 85;
    } else if (
      cleanName.length >= 3 &&
      words.some((w) => w.startsWith(cleanName) || cleanName.startsWith(w))
    ) {
      score = 70;
    } else if (cleanName.length >= 4 && fullLower.includes(cleanName)) {
      score = 50;
    } else if (
      cleanName.length >= 4 &&
      emailPrefix &&
      (emailPrefix === cleanName || emailPrefix.includes(cleanName))
    ) {
      score = 35;
    }

    if (score > 0) {
      if (p.is_approved) score += 5;
      if (p.phone) score += 2;
      scored.push({ score, profile: p });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.profile;
  if (!best) return { matchedUserId: null, matchedProfileName: null };

  return {
    matchedUserId: best.id,
    matchedProfileName: best.full_name || best.email || null,
  };
}

export function isUserMatchedToMember(
  member: Pick<ScheduleMember, 'id' | 'name' | 'userId' | 'userEmail'>,
  matchedUserId: string | null,
  currentUser: Pick<ScheduleUserContext, 'userId' | 'fullName' | 'phone' | 'email'>,
  customPhones: Record<string, string> = {}
): boolean {
  if (!currentUser.userId) return false;
  if (member.userId && member.userId === currentUser.userId) {
    return true;
  }
  if (member.userEmail && currentUser.email) {
    if (member.userEmail.trim().toLowerCase() === currentUser.email.trim().toLowerCase()) {
      return true;
    }
  }
  if (matchedUserId && matchedUserId === currentUser.userId) {
    return true;
  }
  // Jika member punya userEmail resmi yang berbeda dengan email user aktif, jangan cocokkan lewat nama
  if (
    member.userEmail &&
    currentUser.email &&
    member.userEmail.trim().toLowerCase() !== currentUser.email.trim().toLowerCase()
  ) {
    return false;
  }

  const cleanName = member.name.trim().toLowerCase();
  const overridePhone =
    customPhones[member.id] ||
    customPhones[member.name] ||
    customPhones[cleanName] ||
    null;

  if (overridePhone && currentUser.phone) {
    if (toWhatsAppNumber(overridePhone) === toWhatsAppNumber(currentUser.phone)) {
      return true;
    }
  }

  const fullLower = (currentUser.fullName || '').trim().toLowerCase();
  if (!fullLower || !cleanName) return false;
  const words = fullLower.split(/\s+/);
  return (
    fullLower === cleanName ||
    words.includes(cleanName) ||
    (cleanName.length >= 3 &&
      words.some((w) => w.startsWith(cleanName) || cleanName.startsWith(w)))
  );
}

export function buildSlotAccessKey(
  workDate: string,
  shiftType: ShiftType,
  jobType: JobType
): string {
  return `${workDate}__${shiftType}__${jobType}`;
}

export function normalizeMonthlyScheduleRow(
  yearMonth: string,
  raw: unknown,
  rosterRaw?: unknown
): MonthlyScheduleData {
  const fallback = createDefaultScheduleForMonth(yearMonth);
  const obj = raw && typeof raw === 'object' ? (raw as Partial<MonthlyScheduleData>) : null;
  const base: MonthlyScheduleData = {
    month: yearMonth,
    redDates: Array.isArray(obj?.redDates) ? obj.redDates : fallback.redDates,
    magangRows: Array.isArray(obj?.magangRows) ? obj.magangRows : fallback.magangRows,
    freelanceRows: Array.isArray(obj?.freelanceRows) ? obj.freelanceRows : fallback.freelanceRows,
    updatedAt: obj?.updatedAt,
    updatedBy: obj?.updatedBy,
  };
  const roster = rosterRaw ? parseRosterSetting(rosterRaw) : null;
  return mergeScheduleWithRoster(base, roster);
}

async function resolveSettingsMap(
  settingKeys: string[],
  supabase: SupabaseClient,
  prefetched?: SchedulePrefetchedData
): Promise<Map<string, unknown>> {
  const result = new Map<string, unknown>();
  const missingKeys: string[] = [];
  for (const key of settingKeys) {
    if (prefetched?.settingsMap && prefetched.settingsMap.has(key)) {
      result.set(key, prefetched.settingsMap.get(key));
    } else {
      missingKeys.push(key);
    }
  }
  if (missingKeys.length > 0) {
    const { data } = await supabase
      .from('ticketing_settings')
      .select('key, value')
      .in('key', missingKeys);
    for (const row of (data ?? []) as Array<{ key: string; value: unknown }>) {
      result.set(row.key, row.value);
    }
  }
  return result;
}

export async function getScheduleAccessForSlots(
  slots: Array<{ workDate: string; shiftType: ShiftType; jobType: JobType }>,
  currentUser: ScheduleUserContext,
  client?: SupabaseClient,
  prefetched?: SchedulePrefetchedData
): Promise<Map<string, ScheduleSlotAccess>> {
  const result = new Map<string, ScheduleSlotAccess>();
  if (slots.length === 0) return result;

  const supabase = client ?? (await createServerClient());
  const months = Array.from(new Set(slots.map((s) => s.workDate.slice(0, 7))));
  const settingKeys = [
    SHIFT_LEGEND_SETTING_KEY,
    SCHEDULE_ROSTER_SETTING_KEY,
    PIKET_WA_REMINDER_SETTING_KEY,
    ...months.map((m) => getScheduleSettingKey(m)),
  ];

  const [settingsMap, profiles] = await Promise.all([
    resolveSettingsMap(settingKeys, supabase, prefetched),
    prefetched?.profiles
      ? Promise.resolve(prefetched.profiles)
      : supabase
          .from('profiles')
          .select('id, full_name, email, phone, is_approved')
          .then((res) => (res.data ?? []) as ProfileLookupRow[]),
  ]);

  const legend = parseShiftLegendSetting(settingsMap.get(SHIFT_LEGEND_SETTING_KEY));
  const rosterRaw = settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY);
  const customPhones = normalizeCustomPhonesMap(settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY));

  const scheduleByMonth = new Map<string, MonthlyScheduleData>();
  for (const m of months) {
    scheduleByMonth.set(
      m,
      normalizeMonthlyScheduleRow(m, settingsMap.get(getScheduleSettingKey(m)), rosterRaw)
    );
  }

  for (const slot of slots) {
    const slotKey = buildSlotAccessKey(slot.workDate, slot.shiftType, slot.jobType);
    if (result.has(slotKey)) continue;

    const month = slot.workDate.slice(0, 7);
    const schedule = scheduleByMonth.get(month);
    const assignedOfficers: AssignedScheduleOfficer[] = [];

    if (schedule) {
      const scanSection = (section: 'magang' | 'freelance', members: ScheduleMember[]) => {
        for (const member of members) {
          const code = String(member.cells?.[slot.workDate] || '')
            .trim()
            .toUpperCase();
          if (!code || code === 'L') continue;

          const assignments = mapScheduleCodeToAssignments(code, legend);
          if (assignments.length === 0) continue;

          const matchedAssignments = assignments.filter(
            (m) => m.jobType === slot.jobType && m.shifts.includes(slot.shiftType)
          );
          if (matchedAssignments.length === 0) continue;

          const match = matchScheduleMemberToProfile(member, profiles, customPhones);
          const isMe = isUserMatchedToMember(member, match.matchedUserId, currentUser, customPhones);

          assignedOfficers.push({
            section,
            memberId: member.id,
            memberName: member.name,
            shiftCode: matchedAssignments.map((m) => m.code).join('/'),
            shiftLabel: matchedAssignments.map((m) => m.meta?.label || m.code).join(' + '),
            matchedUserId: match.matchedUserId,
            matchedProfileName: match.matchedProfileName,
            isCurrentUser: isMe,
          });
        }
      };

      scanSection('magang', schedule.magangRows);
      scanSection('freelance', schedule.freelanceRows);
    }

    const hasScheduleAssignment = assignedOfficers.length > 0;
    const isAssignedUser = assignedOfficers.some((o) => o.isCurrentUser);
    const canBypassSchedule = currentUser.isMaster;
    const isAllowed = canBypassSchedule || !hasScheduleAssignment || isAssignedUser;

    const namesText = assignedOfficers.map((o) => o.memberName).join(', ');
    const blockReason = !isAllowed
      ? `Absensi slot ini terkunci sesuai Jadwal Piket karena dijadwalkan untuk ${namesText}. Ajukan tukar jadwal jika Anda menggantikan.`
      : null;

    result.set(slotKey, {
      workDate: slot.workDate,
      shiftType: slot.shiftType,
      jobType: slot.jobType,
      hasScheduleAssignment,
      assignedOfficers,
      isAssignedUser,
      canBypassSchedule,
      isAllowed,
      blockReason,
    });
  }

  return result;
}

export async function getScheduleAccessForSlot(
  workDate: string,
  shiftType: ShiftType,
  jobType: JobType,
  currentUser: ScheduleUserContext,
  client?: SupabaseClient
): Promise<ScheduleSlotAccess> {
  const map = await getScheduleAccessForSlots(
    [{ workDate, shiftType, jobType }],
    currentUser,
    client
  );
  return (
    map.get(buildSlotAccessKey(workDate, shiftType, jobType)) ?? {
      workDate,
      shiftType,
      jobType,
      hasScheduleAssignment: false,
      assignedOfficers: [],
      isAssignedUser: false,
      canBypassSchedule: currentUser.isMaster,
      isAllowed: true,
      blockReason: null,
    }
  );
}

export async function checkAttendanceScheduleAccessById(
  supabase: SupabaseClient,
  attendanceId: string,
  currentUser: ScheduleUserContext
): Promise<ScheduleSlotAccess | null> {
  const { data: att } = await supabase
    .from('attendances')
    .select('work_date, shift_type, job_type')
    .eq('id', attendanceId)
    .maybeSingle();

  if (!att) return null;

  return getScheduleAccessForSlot(
    att.work_date,
    att.shift_type as ShiftType,
    (att.job_type || 'marketer') as JobType,
    currentUser,
    supabase
  );
}

export function normalizeScheduleSwaps(raw: unknown): ScheduleSwapRequest[] {
  if (!Array.isArray(raw)) return [];
  const items: ScheduleSwapRequest[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const id = String(obj.id || '').trim();
    const requesterDate = String(obj.requesterDate || '').trim();
    const mode: ScheduleSwapMode =
      obj.mode === 'open' ? 'open' : obj.mode === 'replace' ? 'replace' : 'direct';
    const rawTargetDate = String(obj.targetDate || '').trim();
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(rawTargetDate)
      ? rawTargetDate
      : requesterDate;
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(requesterDate)) {
      continue;
    }
    const statusRaw = String(obj.status || 'pending');
    const status: ScheduleSwapStatus = [
      'open',
      'pending',
      'approved',
      'rejected',
      'cancelled',
    ].includes(statusRaw)
      ? (statusRaw as ScheduleSwapStatus)
      : 'pending';

    items.push({
      id,
      mode,
      requesterUserId: String(obj.requesterUserId || ''),
      requesterName: String(obj.requesterName || 'Petugas'),
      requesterSection: obj.requesterSection === 'freelance' ? 'freelance' : 'magang',
      requesterMemberId: String(obj.requesterMemberId || ''),
      requesterMemberName: String(obj.requesterMemberName || ''),
      requesterDate,
      requesterCode: String(obj.requesterCode || 'L').trim().toUpperCase() || 'L',
      targetSection: obj.targetSection === 'freelance' ? 'freelance' : 'magang',
      targetMemberId: String(obj.targetMemberId || ''),
      targetMemberName: String(obj.targetMemberName || ''),
      targetMatchedUserId: obj.targetMatchedUserId ? String(obj.targetMatchedUserId) : null,
      targetDate,
      targetCode: String(obj.targetCode || 'L').trim().toUpperCase() || 'L',
      reason: String(obj.reason || '').trim(),
      status,
      createdAt: String(obj.createdAt || new Date().toISOString()),
      reviewedBy: obj.reviewedBy ? String(obj.reviewedBy) : null,
      reviewedByName: obj.reviewedByName ? String(obj.reviewedByName) : null,
      reviewedAt: obj.reviewedAt ? String(obj.reviewedAt) : null,
      reviewNote: obj.reviewNote ? String(obj.reviewNote) : null,
    });
  }
  return items.slice(0, 200);
}

export async function getScheduleSwaps(
  client?: SupabaseClient
): Promise<ScheduleSwapRequest[]> {
  const supabase = client ?? (await createServerClient());
  const { data } = await supabase
    .from('ticketing_settings')
    .select('value')
    .eq('key', SCHEDULE_SWAPS_SETTING_KEY)
    .maybeSingle();

  return normalizeScheduleSwaps(data?.value);
}

export async function saveScheduleSwaps(
  swaps: ScheduleSwapRequest[],
  client?: SupabaseClient
): Promise<{ success: boolean; error?: string }> {
  const supabase = client ?? (await createServerClient());
  const trimmed = swaps.slice(0, 200);
  const { error } = await supabase.from('ticketing_settings').upsert({
    key: SCHEDULE_SWAPS_SETTING_KEY,
    value: trimmed,
    updated_at: new Date().toISOString(),
  });
  if (error) return { success: false, error: error.message };
  return { success: true };
}

export function findMemberRowInSchedule(
  schedule: MonthlyScheduleData,
  section: 'magang' | 'freelance',
  memberId: string,
  memberName: string
): ScheduleMember | null {
  const rows = section === 'freelance' ? schedule.freelanceRows : schedule.magangRows;
  const norm = memberName.trim().toLowerCase();
  const byId = rows.find((r) => r.id === memberId);
  if (byId) return byId;
  const byName = rows.find((r) => r.name.trim().toLowerCase() === norm);
  if (byName) return byName;

  const altRows = section === 'freelance' ? schedule.magangRows : schedule.freelanceRows;
  return (
    altRows.find((r) => r.id === memberId) ||
    altRows.find((r) => r.name.trim().toLowerCase() === norm) ||
    null
  );
}

export async function getScheduleAuditLogs(
  client?: SupabaseClient
): Promise<ScheduleAuditLogEntry[]> {
  const supabase = client ?? (await createServerClient());
  const { data } = await supabase
    .from('ticketing_settings')
    .select('value')
    .eq('key', SCHEDULE_AUDIT_SETTING_KEY)
    .maybeSingle();

  if (!Array.isArray(data?.value)) return [];
  return (data.value as ScheduleAuditLogEntry[]).slice(0, 150);
}

export async function appendScheduleAuditLog(
  entry: Omit<ScheduleAuditLogEntry, 'id' | 'createdAt'>,
  client?: SupabaseClient
): Promise<void> {
  try {
    const supabase = client ?? (await createServerClient());
    const current = await getScheduleAuditLogs(supabase);
    const nextItem: ScheduleAuditLogEntry = {
      id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      ...entry,
    };
    const next = [nextItem, ...current].slice(0, 150);
    await supabase.from('ticketing_settings').upsert({
      key: SCHEDULE_AUDIT_SETTING_KEY,
      value: next,
      updated_at: nextItem.createdAt,
    });
  } catch {
    // Non-blocking audit log
  }
}

function addDaysYmd(ymd: string, offset: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

export async function getUpcomingScheduleForUser(
  currentUser: ScheduleUserContext,
  startDate: string,
  daysCount: number = 7,
  client?: SupabaseClient,
  prefetched?: SchedulePrefetchedData
): Promise<UpcomingUserShiftItem[]> {
  if (!currentUser.userId) return [];
  const supabase = client ?? (await createServerClient());
  const dates = Array.from({ length: daysCount }, (_, i) => addDaysYmd(startDate, i));
  const months = Array.from(new Set(dates.map((d) => d.slice(0, 7))));
  const settingKeys = [
    SHIFT_LEGEND_SETTING_KEY,
    SCHEDULE_ROSTER_SETTING_KEY,
    PIKET_WA_REMINDER_SETTING_KEY,
    ...months.map((m) => getScheduleSettingKey(m)),
  ];

  const canReuseAttendances = Boolean(
    prefetched?.attendances &&
      prefetched?.attachments &&
      prefetched?.attendanceMonth &&
      months.length === 1 &&
      months[0] === prefetched.attendanceMonth
  );

  const dateSet = new Set(dates);

  const [settingsMap, profiles, holidaysList, attendancesRes] = await Promise.all([
    resolveSettingsMap(settingKeys, supabase, prefetched),
    prefetched?.profiles
      ? Promise.resolve(prefetched.profiles)
      : supabase
          .from('profiles')
          .select('id, full_name, email, phone, is_approved')
          .then((res) => (res.data ?? []) as ProfileLookupRow[]),
    prefetched?.holidays
      ? Promise.resolve(prefetched.holidays.filter((h) => dateSet.has(h.holiday_date)))
      : supabase
          .from('holidays')
          .select('holiday_date, name')
          .in('holiday_date', dates)
          .then((res) => (res.data ?? []) as Array<{ holiday_date: string; name: string }>),
    canReuseAttendances
      ? Promise.resolve(prefetched!.attendances!.filter((a) => dateSet.has(a.work_date)))
      : supabase
          .from('attendances')
          .select('id, work_date, shift_type, job_type, note')
          .in('work_date', dates)
          .then(
            (res) =>
              (res.data ?? []) as Array<{
                id: string;
                work_date: string;
                shift_type: ShiftType;
                job_type: JobType;
                note: string | null;
              }>
          ),
  ]);

  const attendancesData = attendancesRes;
  const attIds = attendancesData.map((a) => a.id);
  const attIdSet = new Set(attIds);
  const attachmentsData = canReuseAttendances
    ? prefetched!.attachments!.filter((at) => attIdSet.has(at.attendance_id))
    : attIds.length > 0
      ? ((await supabase.from('attachments').select('attendance_id, kind').in('attendance_id', attIds))
          .data ?? [])
      : [];

  const attBySlot = new Map<string, 'kosong' | 'sebagian' | 'lengkap'>();
  const attachByAtt = new Map<string, Array<{ kind: string }>>();
  for (const at of attachmentsData as Array<{ attendance_id: string; kind: string }>) {
    if (!attachByAtt.has(at.attendance_id)) attachByAtt.set(at.attendance_id, []);
    attachByAtt.get(at.attendance_id)!.push({ kind: at.kind });
  }
  for (const a of attendancesData) {
    const list = attachByAtt.get(a.id) ?? [];
    const hasMulai = list.some((x) => x.kind === 'mulai');
    const hasSelesai = list.some((x) => x.kind === 'selesai');
    const actCount = list.filter((x) => x.kind === 'aktivitas').length;
    const hasNote = Boolean(a.note && a.note.trim());
    let st: 'kosong' | 'sebagian' | 'lengkap' = 'kosong';
    if (hasMulai && hasSelesai && actCount >= 2) st = 'lengkap';
    else if (hasMulai || hasSelesai || list.length > 0 || hasNote) st = 'sebagian';
    attBySlot.set(`${a.work_date}__${a.shift_type}__${a.job_type || 'marketer'}`, st);
  }

  const legend = parseShiftLegendSetting(settingsMap.get(SHIFT_LEGEND_SETTING_KEY));
  const rosterRaw = settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY);
  const customPhones = normalizeCustomPhonesMap(settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY));
  const holidayMap = new Map(holidaysList.map((h) => [h.holiday_date, h.name]));

  const scheduleByMonth = new Map<string, MonthlyScheduleData>();
  for (const m of months) {
    scheduleByMonth.set(
      m,
      normalizeMonthlyScheduleRow(m, settingsMap.get(getScheduleSettingKey(m)), rosterRaw)
    );
  }

  const items: UpcomingUserShiftItem[] = [];
  for (const dateStr of dates) {
    const sched = scheduleByMonth.get(dateStr.slice(0, 7));
    if (!sched) continue;

    const allRows = [...sched.magangRows, ...sched.freelanceRows];
    for (const member of allRows) {
      const code = String(member.cells?.[dateStr] || '').trim().toUpperCase();
      if (!code || code === 'L') continue;
      const match = matchScheduleMemberToProfile(member, profiles, customPhones);
      const isMe = isUserMatchedToMember(member, match.matchedUserId, currentUser, customPhones);
      if (!isMe) continue;

      const assignments = mapScheduleCodeToAssignments(code, legend);
      if (assignments.length === 0) continue;

      const [yy, mm, dd] = dateStr.split('-').map(Number);
      const dow = new Date(Date.UTC(yy, mm - 1, dd)).getUTCDay();
      const holidayName = holidayMap.get(dateStr);
      const isHoliday = Boolean(
        holidayName || dow === 0 || dow === 6 || sched.redDates.includes(dateStr)
      );

      for (const mapped of assignments) {
        const statuses = mapped.shifts.map(
          (sh) => attBySlot.get(`${dateStr}__${sh}__${mapped.jobType}`) ?? 'kosong'
        );
        let status: 'kosong' | 'sebagian' | 'lengkap' = 'kosong';
        if (statuses.every((s) => s === 'lengkap')) status = 'lengkap';
        else if (statuses.some((s) => s !== 'kosong')) status = 'sebagian';

        items.push({
          dateStr,
          shiftCode: mapped.code,
          shiftLabel: mapped.meta?.label || mapped.code,
          jobType: mapped.jobType,
          shifts: mapped.shifts,
          status,
          isHoliday,
          holidayName,
        });
      }
    }
  }

  return items;
}

export async function getSchedulePlanVsRealization(
  yearMonth: string,
  todayStr: string,
  client?: SupabaseClient,
  prefetched?: SchedulePrefetchedData
): Promise<SchedulePlanRealizationRow[]> {
  const supabase = client ?? (await createServerClient());
  const [y, m] = yearMonth.split('-').map(Number);
  const nextDt = new Date(Date.UTC(y, m, 1));
  const nextMonth = `${nextDt.getUTCFullYear()}-${String(nextDt.getUTCMonth() + 1).padStart(
    2,
    '0'
  )}`;

  const settingKeys = [
    getScheduleSettingKey(yearMonth),
    SCHEDULE_ROSTER_SETTING_KEY,
    SHIFT_LEGEND_SETTING_KEY,
    PIKET_WA_REMINDER_SETTING_KEY,
  ];

  const canReuseAttendances = Boolean(
    prefetched?.attendances &&
      prefetched?.attachments &&
      prefetched?.attendanceMonth === yearMonth
  );

  const [settingsMap, profiles, attendancesData] = await Promise.all([
    resolveSettingsMap(settingKeys, supabase, prefetched),
    prefetched?.profiles
      ? Promise.resolve(prefetched.profiles)
      : supabase
          .from('profiles')
          .select('id, full_name, email, phone, is_approved')
          .then((res) => (res.data ?? []) as ProfileLookupRow[]),
    canReuseAttendances
      ? Promise.resolve(prefetched!.attendances!)
      : supabase
          .from('attendances')
          .select('id, work_date, shift_type, job_type, note')
          .gte('work_date', `${yearMonth}-01`)
          .lt('work_date', `${nextMonth}-01`)
          .then(
            (res) =>
              (res.data ?? []) as Array<{
                id: string;
                work_date: string;
                shift_type: ShiftType;
                job_type: JobType;
                note: string | null;
              }>
          ),
  ]);

  const attIds = attendancesData.map((a) => a.id);
  const attachmentsData = canReuseAttendances
    ? prefetched!.attachments!
    : attIds.length > 0
      ? ((await supabase.from('attachments').select('attendance_id, kind').in('attendance_id', attIds))
          .data ?? [])
      : [];

  const attachByAtt = new Map<string, Array<{ kind: string }>>();
  for (const at of attachmentsData as Array<{ attendance_id: string; kind: string }>) {
    if (!attachByAtt.has(at.attendance_id)) attachByAtt.set(at.attendance_id, []);
    attachByAtt.get(at.attendance_id)!.push({ kind: at.kind });
  }

  const slotStatusMap = new Map<string, 'kosong' | 'sebagian' | 'lengkap'>();
  for (const a of attendancesData) {
    const list = attachByAtt.get(a.id) ?? [];
    const hasMulai = list.some((x) => x.kind === 'mulai');
    const hasSelesai = list.some((x) => x.kind === 'selesai');
    const actCount = list.filter((x) => x.kind === 'aktivitas').length;
    const hasNote = Boolean(a.note && a.note.trim());
    let st: 'kosong' | 'sebagian' | 'lengkap' = 'kosong';
    if (hasMulai && hasSelesai && actCount >= 2) st = 'lengkap';
    else if (hasMulai || hasSelesai || list.length > 0 || hasNote) st = 'sebagian';
    slotStatusMap.set(`${a.work_date}__${a.shift_type}__${a.job_type || 'marketer'}`, st);
  }

  const schedule = normalizeMonthlyScheduleRow(
    yearMonth,
    settingsMap.get(getScheduleSettingKey(yearMonth)),
    settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY)
  );
  const legend = parseShiftLegendSetting(settingsMap.get(SHIFT_LEGEND_SETTING_KEY));
  const customPhones = normalizeCustomPhonesMap(settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY));

  const rows: SchedulePlanRealizationRow[] = [];
  const evaluateRows = (section: 'magang' | 'freelance', members: ScheduleMember[]) => {
    for (const member of members) {
      const match = matchScheduleMemberToProfile(member, profiles, customPhones);
      const matchedProfile = match.matchedUserId
        ? profiles.find((p) => p.id === match.matchedUserId)
        : null;

      let plannedToDate = 0;
      let completedFull = 0;
      let completedPartial = 0;
      let missedToDate = 0;
      let upcomingRemaining = 0;

      for (const [dateStr, rawCode] of Object.entries(member.cells || {})) {
        if (!dateStr.startsWith(`${yearMonth}-`)) continue;
        const code = String(rawCode || '').trim().toUpperCase();
        if (!code || code === 'L') continue;
        const assignments = mapScheduleCodeToAssignments(code, legend);
        if (assignments.length === 0) continue;

        for (const mapped of assignments) {
          for (const shiftType of mapped.shifts) {
            if (dateStr > todayStr) {
              upcomingRemaining += 1;
              continue;
            }
            plannedToDate += 1;
            const st = slotStatusMap.get(`${dateStr}__${shiftType}__${mapped.jobType}`) ?? 'kosong';
            if (st === 'lengkap') completedFull += 1;
            else if (st === 'sebagian') completedPartial += 1;
            else missedToDate += 1;
          }
        }
      }

      if (plannedToDate > 0 || upcomingRemaining > 0) {
        rows.push({
          memberId: member.id,
          memberName: member.name,
          section,
          userId: member.userId || match.matchedUserId || null,
          userEmail: member.userEmail || matchedProfile?.email || null,
          plannedToDate,
          completedFull,
          completedPartial,
          missedToDate,
          upcomingRemaining,
        });
      }
    }
  };

  evaluateRows('magang', schedule.magangRows);
  evaluateRows('freelance', schedule.freelanceRows);

  return rows.sort((a, b) => b.plannedToDate - a.plannedToDate || a.memberName.localeCompare(b.memberName));
}

export interface ScheduleDiffResult {
  changes: ScheduleAuditChangeItem[];
  dates: string[];
  metaNotes: string[];
  hasChanges: boolean;
  summary: string;
}

export function computeScheduleChanges(
  prevSchedule: MonthlyScheduleData | null,
  nextSchedule: MonthlyScheduleData,
  fallbackNotice?: string
): ScheduleDiffResult {
  const monthPrefix = `${nextSchedule.month}-`;
  const changes: ScheduleAuditChangeItem[] = [];
  const metaNotes: string[] = [];

  const diffSection = (
    section: 'magang' | 'freelance',
    prevRows: ScheduleMember[],
    nextRows: ScheduleMember[]
  ) => {
    const prevById = new Map(prevRows.map((r) => [r.id, r]));
    const prevByName = new Map(prevRows.map((r) => [r.name.trim().toLowerCase(), r]));
    const matchedPrevIds = new Set<string>();

    for (const nextMember of nextRows) {
      let prevMember = prevById.get(nextMember.id);
      if (!prevMember) {
        const candidate = prevByName.get(nextMember.name.trim().toLowerCase());
        if (candidate && !matchedPrevIds.has(candidate.id)) {
          prevMember = candidate;
        }
      }

      if (!prevMember) {
        metaNotes.push(`Tambah anggota: ${nextMember.name}`);
      } else {
        matchedPrevIds.add(prevMember.id);
        if (prevMember.name.trim() !== nextMember.name.trim()) {
          metaNotes.push(`Ubah nama: ${prevMember.name} -> ${nextMember.name}`);
        } else if ((prevMember.userEmail || '') !== (nextMember.userEmail || '')) {
          metaNotes.push(`Tautkan akun ${nextMember.name}`);
        }
      }

      const prevCells = prevMember?.cells || {};
      const nextCells = nextMember.cells || {};
      const dateKeys = Array.from(
        new Set([...Object.keys(prevCells), ...Object.keys(nextCells)])
      )
        .filter((d) => d.startsWith(monthPrefix))
        .sort();

      for (const dateStr of dateKeys) {
        const fromCode = String(prevCells[dateStr] || '').trim().toUpperCase();
        const toCode = String(nextCells[dateStr] || '').trim().toUpperCase();
        if (fromCode !== toCode) {
          changes.push({
            dateStr,
            memberName: nextMember.name,
            section,
            fromCode: fromCode || '-',
            toCode: toCode || '-',
          });
        }
      }
    }

    for (const prevMember of prevRows) {
      if (matchedPrevIds.has(prevMember.id)) continue;
      metaNotes.push(`Hapus anggota: ${prevMember.name}`);
      const prevCells = prevMember.cells || {};
      for (const dateStr of Object.keys(prevCells).filter((d) => d.startsWith(monthPrefix)).sort()) {
        const fromCode = String(prevCells[dateStr] || '').trim().toUpperCase();
        if (fromCode) {
          changes.push({
            dateStr,
            memberName: prevMember.name,
            section,
            fromCode,
            toCode: '-',
          });
        }
      }
    }

    if (
      prevRows.length === nextRows.length &&
      prevRows.length > 0 &&
      prevRows.some((r, idx) => r.id !== nextRows[idx]?.id)
    ) {
      metaNotes.push(`Ubah urutan baris (${section})`);
    }
  };

  diffSection('magang', prevSchedule?.magangRows || [], nextSchedule.magangRows || []);
  diffSection('freelance', prevSchedule?.freelanceRows || [], nextSchedule.freelanceRows || []);

  const prevRedSet = new Set((prevSchedule?.redDates || []).filter((d) => d.startsWith(monthPrefix)));
  const nextRedSet = new Set((nextSchedule.redDates || []).filter((d) => d.startsWith(monthPrefix)));
  const allRedDates = Array.from(new Set([...prevRedSet, ...nextRedSet])).sort();
  for (const dateStr of allRedDates) {
    const wasRed = prevRedSet.has(dateStr);
    const isRed = nextRedSet.has(dateStr);
    if (wasRed !== isRed) {
      changes.push({
        dateStr,
        memberName: 'Tanggal Merah',
        fromCode: wasRed ? 'Merah' : 'Normal',
        toCode: isRed ? 'Merah' : 'Normal',
      });
    }
  }

  const dates = Array.from(new Set(changes.map((c) => c.dateStr))).sort();
  const hasChanges = changes.length > 0 || metaNotes.length > 0;

  let summary = '';
  if (changes.length > 0) {
    const preview = changes
      .slice(0, 3)
      .map((c) => `${c.memberName} (${c.dateStr.slice(-2)}): ${c.fromCode} -> ${c.toCode}`)
      .join(', ');
    const extra = changes.length > 3 ? ` (+${changes.length - 3} perubahan lain)` : '';
    summary = `[${nextSchedule.month}] ${preview}${extra}`;
  } else if (metaNotes.length > 0) {
    summary = `[${nextSchedule.month}] ${metaNotes.slice(0, 3).join('; ')}`;
  } else if (fallbackNotice && fallbackNotice.trim() && fallbackNotice !== 'Tersimpan') {
    summary = `[${nextSchedule.month}] ${fallbackNotice.trim()}`;
  }

  return {
    changes: changes.slice(0, 120),
    dates: dates.slice(0, 31),
    metaNotes,
    hasChanges,
    summary,
  };
}

export function evaluateInvalidScheduleAttendances(params: {
  yearMonth: string;
  schedule: MonthlyScheduleData;
  legend: ShiftCodeMeta[];
  customPhones: Record<string, string>;
  profiles: ProfileLookupRow[];
  attendances: Array<{
    id: string;
    user_id: string | null;
    work_date: string;
    shift_type: ShiftType;
    job_type: JobType | null;
    note: string | null;
  }>;
  attachments: Array<{
    attendance_id: string;
    user_id: string | null;
  }>;
}): InvalidScheduleAttendanceItem[] {
  const { yearMonth, schedule, legend, customPhones, profiles, attendances, attachments } = params;
  const monthPrefix = `${yearMonth}-`;
  const profilesById = new Map(profiles.map((p) => [p.id, p]));

  const attachByAtt = new Map<string, Array<{ user_id: string | null }>>();
  for (const at of attachments) {
    if (!attachByAtt.has(at.attendance_id)) attachByAtt.set(at.attendance_id, []);
    attachByAtt.get(at.attendance_id)!.push({ user_id: at.user_id });
  }

  const slotOfficersMap = new Map<
    string,
    Array<{
      member: ScheduleMember;
      section: 'magang' | 'freelance';
      shiftCode: string;
      matchedUserId: string | null;
    }>
  >();

  const registerSection = (section: 'magang' | 'freelance', rows: ScheduleMember[]) => {
    for (const member of rows) {
      const match = matchScheduleMemberToProfile(member, profiles, customPhones);
      for (const [dateStr, rawCode] of Object.entries(member.cells || {})) {
        if (!dateStr.startsWith(monthPrefix)) continue;
        const code = String(rawCode || '').trim().toUpperCase();
        if (!code || code === 'L') continue;
        const assignments = mapScheduleCodeToAssignments(code, legend);
        if (assignments.length === 0) continue;

        for (const mapped of assignments) {
          for (const shiftType of mapped.shifts) {
            const slotKey = buildSlotAccessKey(dateStr, shiftType, mapped.jobType);
            if (!slotOfficersMap.has(slotKey)) slotOfficersMap.set(slotKey, []);
            slotOfficersMap.get(slotKey)!.push({
              member,
              section,
              shiftCode: mapped.code,
              matchedUserId: match.matchedUserId,
            });
          }
        }
      }
    }
  };

  registerSection('magang', schedule.magangRows || []);
  registerSection('freelance', schedule.freelanceRows || []);

  const invalidItems: InvalidScheduleAttendanceItem[] = [];

  for (const att of attendances) {
    if (!att.work_date || !att.work_date.startsWith(monthPrefix)) continue;
    const attList = attachByAtt.get(att.id) ?? [];
    const hasNote = Boolean(att.note && att.note.trim().length > 0);
    if (attList.length === 0 && !hasNote) {
      continue;
    }

    const actualUserId = attList.find((x) => x.user_id)?.user_id || att.user_id || '';
    if (!actualUserId) continue;

    const actualProfile = profilesById.get(actualUserId);
    const actualUserCtx: ScheduleUserContext = {
      userId: actualUserId,
      fullName: actualProfile?.full_name || '',
      email: actualProfile?.email || null,
      phone: actualProfile?.phone || null,
      isMaster: false,
    };

    const jobType: JobType = att.job_type || 'marketer';
    const slotKey = buildSlotAccessKey(att.work_date, att.shift_type, jobType);
    const slotOfficers = slotOfficersMap.get(slotKey) ?? [];

    const isMatched = slotOfficers.some((officer) =>
      isUserMatchedToMember(
        officer.member,
        officer.matchedUserId,
        actualUserCtx,
        customPhones
      )
    );

    if (!isMatched) {
      invalidItems.push({
        attendanceId: att.id,
        workDate: att.work_date,
        shiftType: att.shift_type,
        jobType,
        reason: slotOfficers.length === 0 ? 'unscheduled' : 'mismatch',
        actualUserId,
        actualUserName:
          actualProfile?.full_name || actualProfile?.email || 'Petugas Tidak Dikenal',
        actualUserEmail: actualProfile?.email || null,
        scheduledOfficers: slotOfficers.map((o) => ({
          memberName: o.member.name,
          shiftCode: o.shiftCode,
          section: o.section,
        })),
        attachmentCount: attList.length,
        hasNote,
      });
    }
  }

  return invalidItems.sort(
    (a, b) =>
      b.workDate.localeCompare(a.workDate) ||
      a.shiftType.localeCompare(b.shiftType) ||
      a.jobType.localeCompare(b.jobType)
  );
}

export async function getInvalidScheduleAttendances(
  yearMonth: string,
  client?: SupabaseClient
): Promise<InvalidScheduleAttendanceItem[]> {
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) return [];
  const supabase = client ?? (await createServerClient());
  const [y, m] = yearMonth.split('-').map(Number);
  const nextDt = new Date(Date.UTC(y, m, 1));
  const nextMonth = `${nextDt.getUTCFullYear()}-${String(nextDt.getUTCMonth() + 1).padStart(
    2,
    '0'
  )}`;

  const settingKeys = [
    getScheduleSettingKey(yearMonth),
    SCHEDULE_ROSTER_SETTING_KEY,
    SHIFT_LEGEND_SETTING_KEY,
    PIKET_WA_REMINDER_SETTING_KEY,
  ];

  const [{ data: settingsRows }, { data: profilesData }, { data: attendancesData }] =
    await Promise.all([
      supabase.from('ticketing_settings').select('key, value').in('key', settingKeys),
      supabase.from('profiles').select('id, full_name, email, phone, is_approved'),
      supabase
        .from('attendances')
        .select('id, user_id, work_date, shift_type, job_type, note')
        .gte('work_date', `${yearMonth}-01`)
        .lt('work_date', `${nextMonth}-01`),
    ]);

  const attendances = (attendancesData ?? []) as Array<{
    id: string;
    user_id: string | null;
    work_date: string;
    shift_type: ShiftType;
    job_type: JobType | null;
    note: string | null;
  }>;

  if (attendances.length === 0) return [];

  const attIds = attendances.map((a) => a.id);
  const { data: attachmentsData } = await supabase
    .from('attachments')
    .select('attendance_id, user_id')
    .in('attendance_id', attIds);

  const settingsMap = new Map(
    ((settingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value])
  );
  const schedule = normalizeMonthlyScheduleRow(
    yearMonth,
    settingsMap.get(getScheduleSettingKey(yearMonth)),
    settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY)
  );
  const legend = parseShiftLegendSetting(settingsMap.get(SHIFT_LEGEND_SETTING_KEY));
  const customPhones = normalizeCustomPhonesMap(settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY));
  const profiles = (profilesData ?? []) as ProfileLookupRow[];

  return evaluateInvalidScheduleAttendances({
    yearMonth,
    schedule,
    legend,
    customPhones,
    profiles,
    attendances,
    attachments: (attachmentsData ?? []) as Array<{ attendance_id: string; user_id: string | null }>,
  });
}

