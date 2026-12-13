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
} from '@/lib/schedule/types';
import type { JobType, ShiftType } from '@/lib/supabase/types';

export const SCHEDULE_SWAPS_SETTING_KEY = 'piket_schedule_swaps';
const PIKET_WA_REMINDER_SETTING_KEY = 'piket_wa_reminder_settings';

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

export type ScheduleSwapStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface ScheduleSwapRequest {
  id: string;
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

export function mapScheduleCodeToJobAndShifts(
  rawCode: string,
  legend: ShiftCodeMeta[]
): { jobType: JobType; shifts: ShiftType[]; meta: ShiftCodeMeta | null } | null {
  const code = String(rawCode || '').trim().toUpperCase();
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

  return { jobType, shifts, meta };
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
    return {
      matchedUserId: member.userId,
      matchedProfileName:
        byId?.full_name || byId?.email || member.userEmail || member.name || null,
    };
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
  if (member.userId) {
    return member.userId === currentUser.userId;
  }
  if (member.userEmail && currentUser.email) {
    if (member.userEmail.trim().toLowerCase() === currentUser.email.trim().toLowerCase()) {
      return true;
    }
  }
  if (matchedUserId) {
    return matchedUserId === currentUser.userId;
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

export async function getScheduleAccessForSlots(
  slots: Array<{ workDate: string; shiftType: ShiftType; jobType: JobType }>,
  currentUser: ScheduleUserContext,
  client?: SupabaseClient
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

  const [{ data: settingsRows }, { data: profilesData }] = await Promise.all([
    supabase.from('ticketing_settings').select('key, value').in('key', settingKeys),
    supabase.from('profiles').select('id, full_name, email, phone, is_approved'),
  ]);

  const rowsList = (settingsRows ?? []) as Array<{ key: string; value: unknown }>;
  const settingsMap = new Map(rowsList.map((r) => [r.key, r.value]));
  const legend = parseShiftLegendSetting(settingsMap.get(SHIFT_LEGEND_SETTING_KEY));
  const rosterRaw = settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY);
  const customPhones = normalizeCustomPhonesMap(settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY));
  const profiles = (profilesData ?? []) as ProfileLookupRow[];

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

          const mapped = mapScheduleCodeToJobAndShifts(code, legend);
          if (!mapped) continue;
          if (mapped.jobType !== slot.jobType) continue;
          if (!mapped.shifts.includes(slot.shiftType)) continue;

          const match = matchScheduleMemberToProfile(member, profiles, customPhones);
          const isMe = isUserMatchedToMember(member, match.matchedUserId, currentUser, customPhones);

          assignedOfficers.push({
            section,
            memberId: member.id,
            memberName: member.name,
            shiftCode: code,
            shiftLabel: mapped.meta?.label || code,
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
    const targetDate = String(obj.targetDate || '').trim();
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(requesterDate) || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      continue;
    }
    const statusRaw = String(obj.status || 'pending');
    const status: ScheduleSwapStatus = ['pending', 'approved', 'rejected', 'cancelled'].includes(
      statusRaw
    )
      ? (statusRaw as ScheduleSwapStatus)
      : 'pending';

    items.push({
      id,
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
