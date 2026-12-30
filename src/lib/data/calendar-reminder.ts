import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { todayWITA } from '@/lib/dates';
import { CANONICAL_APP_URL } from '@/lib/url';
import { createDefaultScheduleForMonth } from '@/lib/schedule/defaults';
import { SHIFT_TIMES_SETTING_KEY, parseGlobalShiftTimes } from '@/lib/data/shifts';
import {
  MonthlyScheduleData,
  SCHEDULE_ROSTER_SETTING_KEY,
  SHIFT_LEGEND_SETTING_KEY,
  SHIFT_OPTIONS,
  ScheduleMember,
  getScheduleSettingKey,
  mergeScheduleWithRoster,
  parseRosterSetting,
  parseShiftLegendSetting,
} from '@/lib/schedule/types';
import {
  mapScheduleCodeToAssignments,
  matchScheduleMemberToProfile,
  type ProfileLookupRow,
} from '@/lib/schedule/attendance-lock';
import type { JobType, ShiftType } from '@/lib/supabase/types';

export const GOOGLE_CALENDAR_REMINDER_SETTINGS_KEY = 'google_calendar_reminder_settings';

export interface GoogleCalendarReminderSettings {
  enabled: boolean;
  webhookUrl: string;
  secretToken: string;
  calendarName: string;
  reminderMinutesBefore: number;
  secondReminderAtStart: boolean;
  syncFutureOnly: boolean;
  sendGuestInvites: boolean;
  customEmails: Record<string, string>;
  lastSyncAt?: string | null;
  lastSyncMonth?: string | null;
  lastSyncStatus?: string | null;
  lastSyncedCount?: number | null;
  lastTestEventId?: string | null;
  updatedAt?: string | null;
}

const DEFAULT_CALENDAR_SETTINGS: GoogleCalendarReminderSettings = {
  enabled: false,
  webhookUrl: (process.env.GOOGLE_APPS_SCRIPT_CALENDAR_URL || '').trim(),
  secretToken: (process.env.GOOGLE_APPS_SCRIPT_CALENDAR_SECRET || 'icnt-cal-2026').trim(),
  calendarName: 'Jadwal Piket ICONNET',
  reminderMinutesBefore: 15,
  secondReminderAtStart: true,
  syncFutureOnly: true,
  sendGuestInvites: true,
  customEmails: {},
  lastSyncAt: null,
  lastSyncMonth: null,
  lastSyncStatus: null,
  lastSyncedCount: null,
  lastTestEventId: null,
  updatedAt: null,
};

export interface CalendarSyncEventPayload {
  key: string;
  sig: string;
  title: string;
  startIso: string;
  endIso: string;
  description: string;
  location: string;
  guestEmail: string | null;
  dateStr: string;
  shiftType: ShiftType;
  jobLabel: string;
  shiftCode: string;
  memberName: string;
}

export interface CalendarMemberCoverageItem {
  memberId: string;
  memberName: string;
  section: 'magang' | 'freelance';
  resolvedEmail: string | null;
  matchedProfileName: string | null;
  eventCount: number;
}

export interface CalendarMonthSyncPreview {
  month: string;
  rangeStartDate: string;
  rangeEndDate: string;
  totalEvents: number;
  eventsWithEmail: number;
  eventsWithoutEmail: number;
  memberCoverage: CalendarMemberCoverageItem[];
  sampleEvents: CalendarSyncEventPayload[];
}

function normalizeCustomEmails(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = k.trim();
    const cleanVal = String(v || '').trim().toLowerCase();
    if (cleanKey && cleanVal.includes('@')) {
      out[cleanKey] = cleanVal;
    }
  }
  return out;
}

function normalizeCalendarSettings(raw: unknown): GoogleCalendarReminderSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const reminderRaw = Number(obj.reminderMinutesBefore);
  const reminderMinutesBefore = Number.isFinite(reminderRaw)
    ? Math.max(0, Math.min(180, Math.round(reminderRaw)))
    : DEFAULT_CALENDAR_SETTINGS.reminderMinutesBefore;

  return {
    enabled: Boolean(obj.enabled),
    webhookUrl:
      typeof obj.webhookUrl === 'string' && obj.webhookUrl.trim()
        ? obj.webhookUrl.trim()
        : DEFAULT_CALENDAR_SETTINGS.webhookUrl,
    secretToken:
      typeof obj.secretToken === 'string' && obj.secretToken.trim()
        ? obj.secretToken.trim()
        : DEFAULT_CALENDAR_SETTINGS.secretToken,
    calendarName:
      typeof obj.calendarName === 'string' && obj.calendarName.trim()
        ? obj.calendarName.trim()
        : DEFAULT_CALENDAR_SETTINGS.calendarName,
    reminderMinutesBefore,
    secondReminderAtStart:
      typeof obj.secondReminderAtStart === 'boolean'
        ? obj.secondReminderAtStart
        : DEFAULT_CALENDAR_SETTINGS.secondReminderAtStart,
    syncFutureOnly:
      typeof obj.syncFutureOnly === 'boolean'
        ? obj.syncFutureOnly
        : DEFAULT_CALENDAR_SETTINGS.syncFutureOnly,
    sendGuestInvites:
      typeof obj.sendGuestInvites === 'boolean'
        ? obj.sendGuestInvites
        : DEFAULT_CALENDAR_SETTINGS.sendGuestInvites,
    customEmails: normalizeCustomEmails(obj.customEmails),
    lastSyncAt: typeof obj.lastSyncAt === 'string' ? obj.lastSyncAt : null,
    lastSyncMonth: typeof obj.lastSyncMonth === 'string' ? obj.lastSyncMonth : null,
    lastSyncStatus: typeof obj.lastSyncStatus === 'string' ? obj.lastSyncStatus : null,
    lastSyncedCount: typeof obj.lastSyncedCount === 'number' ? obj.lastSyncedCount : null,
    lastTestEventId: typeof obj.lastTestEventId === 'string' ? obj.lastTestEventId : null,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}

export async function getGoogleCalendarReminderSettings(
  customClient?: SupabaseClient | null
): Promise<GoogleCalendarReminderSettings> {
  const supabase = customClient || (await createClient());
  const { data } = await supabase
    .from('ticketing_settings')
    .select('value')
    .eq('key', GOOGLE_CALENDAR_REMINDER_SETTINGS_KEY)
    .maybeSingle();

  return normalizeCalendarSettings(data?.value);
}

export async function saveGoogleCalendarReminderSettings(
  input: Partial<GoogleCalendarReminderSettings>,
  customClient?: SupabaseClient | null
): Promise<{ success: boolean; settings: GoogleCalendarReminderSettings; error?: string }> {
  const supabase = customClient || (await createClient());
  const current = await getGoogleCalendarReminderSettings(supabase);
  const merged = normalizeCalendarSettings({
    ...current,
    ...input,
    customEmails: input.customEmails !== undefined ? input.customEmails : current.customEmails,
    updatedAt: new Date().toISOString(),
  });

  const { error } = await supabase.from('ticketing_settings').upsert({
    key: GOOGLE_CALENDAR_REMINDER_SETTINGS_KEY,
    value: merged,
    updated_at: merged.updatedAt || new Date().toISOString(),
  });

  if (error) {
    return { success: false, settings: current, error: error.message };
  }

  return { success: true, settings: merged };
}

export function buildGoogleCalendarAppsScriptCode(
  secretToken: string,
  calendarName = 'Jadwal Piket ICONNET'
): string {
  const safeSecret = (secretToken || 'icnt-cal-2026').replace(/'/g, "\\'");
  const safeCalendarName = (calendarName || 'Jadwal Piket ICONNET').replace(/'/g, "\\'");

  return `// =========================================================================
// GOOGLE APPS SCRIPT — PENGINGAT JADWAL PIKET KE GOOGLE CALENDAR
// 1. Buka https://script.google.com -> Proyek Baru -> tempel seluruh kode ini.
// 2. Klik "Deploy" -> "New deployment" -> Type: "Web app".
// 3. Execute as: "Me" | Who has access: "Anyone" -> Deploy & Authorize.
// 4. Salin URL Web App (/exec) ke Pengaturan -> Google Calendar di Web Absen.
// =========================================================================

var SECRET_TOKEN = '${safeSecret}';
var DEFAULT_CALENDAR_NAME = '${safeCalendarName}';
var APP_SCRIPT_VERSION = 2;

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function resolveCalendar(requestedName) {
  var name = (requestedName || DEFAULT_CALENDAR_NAME || '').trim();
  if (!name || name.toLowerCase() === 'default' || name.toLowerCase() === 'primary') {
    return CalendarApp.getDefaultCalendar();
  }
  var owned = CalendarApp.getOwnedCalendarsByName(name);
  if (owned && owned.length > 0) {
    return owned[0];
  }
  var cal = CalendarApp.createCalendar(name, {
    timeZone: 'Asia/Makassar',
    summary: 'Pengingat otomatis jadwal piket dan link absensi ICONNET',
  });
  return cal;
}

function applyReminders(event, minutesBefore, secondAtStart) {
  try {
    event.removeAllReminders();
    var m = Number(minutesBefore);
    if (!isNaN(m) && m > 0) {
      event.addPopupReminder(m);
    }
    if (secondAtStart !== false) {
      event.addPopupReminder(0);
    }
  } catch (e) {}
}

function syncEventGuests(event, guestEmail, sendInvites) {
  var desired = (guestEmail || '').trim().toLowerCase();
  var guests = event.getGuestList();
  var hasDesired = false;
  for (var i = 0; i < guests.length; i++) {
    var em = (guests[i].getEmail() || '').trim().toLowerCase();
    if (desired && em === desired) {
      hasDesired = true;
    } else if (em) {
      event.removeGuest(em);
    }
  }
  if (desired && !hasDesired) {
    event.addGuest(desired);
  }
}

function doGet() {
  return jsonOut({ ok: true, message: 'Google Calendar Sync Endpoint Active', version: APP_SCRIPT_VERSION });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut({ ok: false, error: 'Payload kosong' });
    }
    var data = JSON.parse(e.postData.contents);
    if ((data.secret || '') !== SECRET_TOKEN) {
      return jsonOut({ ok: false, error: 'Secret token tidak cocok.' });
    }

    // Lock agar 2 request sync beruntun tidak saling menimpa urutan eksekusi
    var lock = LockService.getScriptLock();
    lock.tryLock(25000);

    var cal = resolveCalendar(data.calendarName);
    var action = data.action || 'ping';

    if (action === 'ping') {
      return jsonOut({
        ok: true,
        version: APP_SCRIPT_VERSION,
        calendarName: cal.getName(),
        calendarId: cal.getId(),
        message: 'Koneksi Google Calendar berhasil (' + cal.getName() + ').',
      });
    }

    if (action === 'test_event') {
      var now = new Date();
      var start = new Date(now.getTime() + 3 * 60 * 1000);
      var end = new Date(start.getTime() + 15 * 60 * 1000);
      var opts = {
        description: 'Tes pengingat jadwal piket ICONNET.\\nLink Absen: ' + (data.absenUrl || 'https://www.magang-iconnet.online'),
        location: data.absenUrl || 'https://www.magang-iconnet.online',
      };
      var targetEmail = (data.testEmail || '').trim();
      if (targetEmail) {
        opts.guests = targetEmail;
        opts.sendInvites = true;
      }
      var testEv = cal.createEvent('TES Pengingat Piket ICONNET', start, end, opts);
      testEv.removeAllReminders();
      testEv.addPopupReminder(2);
      testEv.addPopupReminder(0);
      testEv.setTag('icnt_test_event', '1');
      return jsonOut({
        ok: true,
        version: APP_SCRIPT_VERSION,
        eventId: testEv.getId(),
        calendarName: cal.getName(),
        message: 'Event tes dibuat untuk 3 menit lagi (alarm 2 menit sebelum & tepat jam mulai).',
      });
    }

    if (action === 'delete_test_events') {
      var deletedTestCount = 0;
      var deletedIdsMap = {};
      var targetId = String(data.eventId || '').trim();
      if (targetId) {
        try {
          var byId = cal.getEventById(targetId);
          if (byId) {
            deletedIdsMap[byId.getId()] = true;
            byId.deleteEvent();
            deletedTestCount++;
          }
        } catch (e) {}
      }

      var nowMs = new Date().getTime();
      var scanStart = new Date(nowMs - 14 * 24 * 60 * 60 * 1000);
      var scanEnd = new Date(nowMs + 14 * 24 * 60 * 60 * 1000);
      var candidates = cal.getEvents(scanStart, scanEnd);
      for (var t = 0; t < candidates.length; t++) {
        var cev = candidates[t];
        if (deletedIdsMap[cev.getId()]) continue;
        var isTaggedTest = cev.getTag('icnt_test_event') === '1';
        var isTitleTest = cev.getTitle() === 'TES Pengingat Piket ICONNET';
        if (isTaggedTest || isTitleTest) {
          cev.deleteEvent();
          deletedTestCount++;
        }
      }

      return jsonOut({
        ok: true,
        version: APP_SCRIPT_VERSION,
        deleted: deletedTestCount,
        calendarName: cal.getName(),
        message:
          deletedTestCount > 0
            ? deletedTestCount + ' event tes berhasil dihapus dari ' + cal.getName() + '.'
            : 'Tidak ada event tes yang tersisa di ' + cal.getName() + '.',
      });
    }

    if (action === 'sync_events') {
      var month = String(data.month || '').trim();
      var rangeStart = new Date(data.rangeStartIso);
      var rangeEnd = new Date(data.rangeEndIso);
      var events = Array.isArray(data.events) ? data.events : [];
      var sendInvites = data.sendGuestInvites !== false;
      var minBefore = Number(data.reminderMinutesBefore);
      if (isNaN(minBefore)) minBefore = 15;
      var secondAtStart = data.secondReminderAtStart !== false;
      var finalizeCleanup = data.finalizeCleanup === true;
      var activeKeysArr = Array.isArray(data.activeKeys) ? data.activeKeys : [];
      var activeKeysMap = {};
      for (var ak = 0; ak < activeKeysArr.length; ak++) {
        activeKeysMap[String(activeKeysArr[ak])] = true;
      }

      var existingEvents = cal.getEvents(rangeStart, rangeEnd);
      var existingByKey = {};
      var deleted = 0;

      for (var i = 0; i < existingEvents.length; i++) {
        var ev = existingEvents[i];
        var key = ev.getTag('icnt_sync_key');
        if (!key) continue;
        if (existingByKey[key]) {
          // Hapus duplikat jika pernah ada key ganda
          ev.deleteEvent();
          deleted++;
          continue;
        }
        existingByKey[key] = ev;
      }

      var created = 0;
      var updated = 0;
      var skipped = 0;

      for (var j = 0; j < events.length; j++) {
        var item = events[j];
        var k = String(item.key || '');
        if (!k) continue;
        var sig = String(item.sig || '');
        var startDt = new Date(item.startIso);
        var endDt = new Date(item.endIso);
        var guest = sendInvites && item.guestEmail ? String(item.guestEmail).trim() : '';

        var found = existingByKey[k];
        if (found) {
          var existingSig = found.getTag('icnt_sig') || '';
          if (existingSig === sig) {
            skipped++;
            continue;
          }
          found.setTitle(item.title);
          found.setTime(startDt, endDt);
          found.setDescription(item.description || '');
          found.setLocation(item.location || '');
          if (sendInvites) {
            syncEventGuests(found, guest, true);
          } else {
            syncEventGuests(found, '', false);
          }
          applyReminders(found, minBefore, secondAtStart);
          found.setTag('icnt_sync_month', month);
          found.setTag('icnt_sig', sig);
          updated++;
        } else {
          var createOpts = {
            description: item.description || '',
            location: item.location || '',
          };
          if (guest) {
            createOpts.guests = guest;
            createOpts.sendInvites = true;
          }
          var createdEv = cal.createEvent(item.title, startDt, endDt, createOpts);
          applyReminders(createdEv, minBefore, secondAtStart);
          createdEv.setTag('icnt_sync_month', month);
          createdEv.setTag('icnt_sync_key', k);
          createdEv.setTag('icnt_sig', sig);
          created++;
        }
      }

      if (finalizeCleanup) {
        var monthPrefix = month + '|';
        for (var exKey in existingByKey) {
          if (!Object.prototype.hasOwnProperty.call(existingByKey, exKey)) continue;
          if (exKey.indexOf(monthPrefix) === 0 && !activeKeysMap[exKey]) {
            existingByKey[exKey].deleteEvent();
            deleted++;
          }
        }
      }

      return jsonOut({
        ok: true,
        version: APP_SCRIPT_VERSION,
        calendarName: cal.getName(),
        created: created,
        updated: updated,
        skipped: skipped,
        deleted: deleted,
      });
    }

    return jsonOut({ ok: false, error: 'Aksi tidak dikenal: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}
`;
}

async function postToCalendarAppsScript(
  settings: GoogleCalendarReminderSettings,
  payload: Record<string, unknown>,
  timeoutMs = 30000
): Promise<{
  ok: boolean;
  error?: string;
  version?: number;
  eventId?: string;
  calendarName?: string;
  calendarId?: string;
  created?: number;
  updated?: number;
  skipped?: number;
  deleted?: number;
  message?: string;
}> {
  const url = (settings.webhookUrl || '').trim();
  if (!url) {
    return { ok: false, error: 'URL Web App Google Apps Script belum diisi.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        secret: settings.secretToken,
        calendarName: settings.calendarName,
        ...payload,
      }),
      redirect: 'follow',
      signal: controller.signal,
    });

    const rawText = await res.text();
    if (rawText.trim().startsWith('<')) {
      return {
        ok: false,
        error:
          'Google Apps Script mengembalikan halaman HTML/Login. Pastikan Deploy Web App diset "Execute as: Me" dan "Who has access: Anyone".',
      };
    }

    const json = JSON.parse(rawText) as {
      ok?: boolean;
      error?: string;
      version?: number;
      eventId?: string;
      calendarName?: string;
      calendarId?: string;
      created?: number;
      updated?: number;
      skipped?: number;
      deleted?: number;
      message?: string;
    };

    if (!res.ok || !json.ok) {
      return {
        ok: false,
        error: json.error || `HTTP ${res.status} dari Google Apps Script.`,
      };
    }

    return { ...json, ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'Waktu koneksi ke Google Apps Script habis.'
            : err.message
          : 'Gagal terhubung ke Google Apps Script.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

function jobLabelIndonesian(jobType: JobType): string {
  if (jobType === 'marketer') return 'Marketer';
  if (jobType === 'qontak') return 'Qontak';
  return 'Ticket';
}

function toWitaIso(dateStr: string, hhMm: string): string {
  const safeTime = /^\d{2}:\d{2}$/.test(hhMm) ? hhMm : '08:00';
  return `${dateStr}T${safeTime}:00+08:00`;
}

function resolveMemberEmail(
  member: ScheduleMember,
  profiles: ProfileLookupRow[],
  customEmails: Record<string, string>
): { email: string | null; matchedProfileName: string | null } {
  const byIdOverride = customEmails[member.id];
  if (byIdOverride) {
    return { email: byIdOverride, matchedProfileName: member.name };
  }
  const byNameOverride = customEmails[member.name.trim().toLowerCase()];
  if (byNameOverride) {
    return { email: byNameOverride, matchedProfileName: member.name };
  }

  if (member.userEmail && member.userEmail.includes('@')) {
    const emailLow = member.userEmail.trim().toLowerCase();
    const matched = profiles.find((p) => (p.email || '').trim().toLowerCase() === emailLow);
    return {
      email: emailLow,
      matchedProfileName: matched?.full_name?.trim() || member.name,
    };
  }

  const matched = matchScheduleMemberToProfile(member, profiles, {});
  if (matched.matchedUserId) {
    const prof = profiles.find((p) => p.id === matched.matchedUserId);
    if (prof?.email && prof.email.includes('@')) {
      return {
        email: prof.email.trim().toLowerCase(),
        matchedProfileName: matched.matchedProfileName || prof.full_name || prof.email,
      };
    }
  }

  return { email: null, matchedProfileName: matched.matchedProfileName };
}

export async function buildMonthlyCalendarEventsPayload(
  month: string,
  settingsOverride?: Partial<GoogleCalendarReminderSettings>,
  customClient?: SupabaseClient | null,
  options?: { baseUrl?: string; includePastDays?: boolean; onlyDates?: string[] }
): Promise<{
  settings: GoogleCalendarReminderSettings;
  preview: CalendarMonthSyncPreview;
  events: CalendarSyncEventPayload[];
  rangeStartIso: string;
  rangeEndIso: string;
  scheduleUpdatedAt: string | null;
  skipSync?: boolean;
}> {
  const supabase = customClient || (await createClient());
  const baseSettings = await getGoogleCalendarReminderSettings(supabase);
  const settings: GoogleCalendarReminderSettings = {
    ...baseSettings,
    ...settingsOverride,
  };

  const scheduleKey = getScheduleSettingKey(month);
  const [{ data: settingsRows }, { data: profilesData }] = await Promise.all([
    supabase
      .from('ticketing_settings')
      .select('key, value')
      .in('key', [
        scheduleKey,
        SCHEDULE_ROSTER_SETTING_KEY,
        SHIFT_LEGEND_SETTING_KEY,
        SHIFT_TIMES_SETTING_KEY,
      ]),
    supabase.from('profiles').select('id, full_name, email, phone, is_approved'),
  ]);

  const legendRow = settingsRows?.find((r) => r.key === SHIFT_LEGEND_SETTING_KEY);
  const legend = legendRow?.value ? parseShiftLegendSetting(legendRow.value) : SHIFT_OPTIONS;
  const shiftTimesRow = settingsRows?.find((r) => r.key === SHIFT_TIMES_SETTING_KEY);
  const shiftTimes = parseGlobalShiftTimes(shiftTimesRow?.value);

  const schedRow = settingsRows?.find((r) => r.key === scheduleKey);
  const rosterRow = settingsRows?.find((r) => r.key === SCHEDULE_ROSTER_SETTING_KEY);
  const roster = rosterRow?.value ? parseRosterSetting(rosterRow.value) : null;
  const fallbackSched = createDefaultScheduleForMonth(month);
  const rawSched = schedRow?.value as Partial<MonthlyScheduleData> | null;
  const scheduleData: MonthlyScheduleData = mergeScheduleWithRoster(
    {
      month,
      redDates: Array.isArray(rawSched?.redDates) ? rawSched.redDates : fallbackSched.redDates,
      magangRows: Array.isArray(rawSched?.magangRows)
        ? rawSched.magangRows
        : fallbackSched.magangRows,
      freelanceRows: Array.isArray(rawSched?.freelanceRows)
        ? rawSched.freelanceRows
        : fallbackSched.freelanceRows,
    },
    roster
  );

  const profiles = (profilesData ?? []) as ProfileLookupRow[];
  const todayStr = todayWITA();
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;

  const useFutureOnly =
    options?.includePastDays === true ? false : Boolean(settings.syncFutureOnly);
  let rangeStartDate =
    useFutureOnly && todayStr > monthStart && todayStr <= monthEnd
      ? todayStr
      : useFutureOnly && todayStr > monthEnd
      ? monthEnd
      : monthStart;
  let rangeEndDate = monthEnd;
  let skipSync = false;

  const onlyDates = Array.isArray(options?.onlyDates)
    ? Array.from(
        new Set(
          options.onlyDates
            .map((d) => String(d || '').trim())
            .filter((d) => d >= monthStart && d <= monthEnd && (!useFutureOnly || d >= todayStr))
        )
      ).sort()
    : [];

  if (Array.isArray(options?.onlyDates) && options.onlyDates.length > 0) {
    if (onlyDates.length === 0) {
      skipSync = true;
    } else {
      rangeStartDate = onlyDates[0];
      rangeEndDate = onlyDates[onlyDates.length - 1];
    }
  }

  const baseUrl = (options?.baseUrl || CANONICAL_APP_URL).replace(/\/+$/, '');
  const events: CalendarSyncEventPayload[] = [];
  const memberCoverage: CalendarMemberCoverageItem[] = [];

  const collectSection = (section: 'magang' | 'freelance', rows: ScheduleMember[]) => {
    for (const member of rows) {
      const { email, matchedProfileName } = resolveMemberEmail(
        member,
        profiles,
        settings.customEmails
      );
      let memberEventCount = 0;

      for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${month}-${String(day).padStart(2, '0')}`;
        if (dateStr < rangeStartDate || dateStr > rangeEndDate) continue;

        const cellCode = (member.cells?.[dateStr] || '').trim().toUpperCase();
        if (!cellCode || cellCode === 'L') continue;

        const assignments = mapScheduleCodeToAssignments(cellCode, legend);
        for (const assign of assignments) {
          for (const shiftType of assign.shifts) {
            const jobName = jobLabelIndonesian(assign.jobType);
            const shiftTitle = shiftType === 'pagi' ? 'Shift 1 (Pagi)' : 'Shift 2 (Malam)';
            const startClock =
              shiftType === 'pagi' ? shiftTimes.pagi.start : shiftTimes.malam.start;
            const endClock = shiftType === 'pagi' ? shiftTimes.pagi.end : shiftTimes.malam.end;
            const startIso = toWitaIso(dateStr, startClock);
            const endIso = toWitaIso(dateStr, endClock);
            const absenUrl = `${baseUrl}/absen/${dateStr}/${shiftType}`;

            const key = `${month}|${member.id}|${dateStr}|${shiftType}|${assign.jobType}`;
            const title = `Piket ICONNET: ${jobName} ${shiftTitle} (${assign.code}) — ${member.name}`;
            const description = [
              `Petugas: ${member.name}`,
              `Tugas: ${jobName} (Kode Jadwal: ${assign.code})`,
              `Waktu: ${shiftTitle} (${startClock} - ${endClock} WITA)`,
              '',
              `Link Absen Piket: ${absenUrl}`,
              ...(assign.jobType === 'tiket' ? [`Dashboard Tiket: ${baseUrl}/ticketing`] : []),
            ].join('\n');

            const guestEmail = settings.sendGuestInvites ? email : null;
            const sig = [
              title,
              startIso,
              endIso,
              guestEmail || '',
              String(settings.reminderMinutesBefore),
              String(settings.secondReminderAtStart),
            ].join('|');

            events.push({
              key,
              sig,
              title,
              startIso,
              endIso,
              description,
              location: absenUrl,
              guestEmail,
              dateStr,
              shiftType,
              jobLabel: jobName,
              shiftCode: assign.code,
              memberName: member.name,
            });
            memberEventCount++;
          }
        }
      }

      memberCoverage.push({
        memberId: member.id,
        memberName: member.name,
        section,
        resolvedEmail: email,
        matchedProfileName,
        eventCount: memberEventCount,
      });
    }
  };

  collectSection('magang', scheduleData.magangRows);
  collectSection('freelance', scheduleData.freelanceRows);

  const eventsWithEmail = events.filter((e) => Boolean(e.guestEmail)).length;
  const eventsWithoutEmail = events.length - eventsWithEmail;

  return {
    settings,
    events: skipSync ? [] : events,
    rangeStartIso: `${rangeStartDate}T00:00:00+08:00`,
    rangeEndIso: `${rangeEndDate}T23:59:59+08:00`,
    scheduleUpdatedAt: scheduleData.updatedAt || null,
    skipSync,
    preview: {
      month,
      rangeStartDate,
      rangeEndDate,
      totalEvents: events.length,
      eventsWithEmail,
      eventsWithoutEmail,
      memberCoverage,
      sampleEvents: events.slice(0, 8),
    },
  };
}

export async function testGoogleCalendarConnection(
  overrideSettings?: Partial<GoogleCalendarReminderSettings>,
  customClient?: SupabaseClient | null
) {
  const base = await getGoogleCalendarReminderSettings(customClient);
  const merged = normalizeCalendarSettings({ ...base, ...overrideSettings });
  return postToCalendarAppsScript(merged, { action: 'ping' }, 15000);
}

export async function createGoogleCalendarTestEvent(
  testEmail: string,
  overrideSettings?: Partial<GoogleCalendarReminderSettings>,
  customClient?: SupabaseClient | null,
  baseUrl?: string
) {
  const supabase = customClient || (await createClient());
  const base = await getGoogleCalendarReminderSettings(supabase);
  const merged = normalizeCalendarSettings({ ...base, ...overrideSettings });
  const res = await postToCalendarAppsScript(
    merged,
    {
      action: 'test_event',
      testEmail: testEmail.trim(),
      absenUrl: (baseUrl || CANONICAL_APP_URL).replace(/\/+$/, ''),
    },
    20000
  );

  if (res.ok && res.eventId) {
    await saveGoogleCalendarReminderSettings(
      { lastTestEventId: res.eventId },
      supabase
    ).catch(() => {});
  }

  return res;
}

export async function deleteGoogleCalendarTestEvents(
  overrideSettings?: Partial<GoogleCalendarReminderSettings>,
  customClient?: SupabaseClient | null
) {
  const supabase = customClient || (await createClient());
  const base = await getGoogleCalendarReminderSettings(supabase);
  const merged = normalizeCalendarSettings({ ...base, ...overrideSettings });
  const res = await postToCalendarAppsScript(
    merged,
    {
      action: 'delete_test_events',
      eventId: merged.lastTestEventId || '',
    },
    20000
  );

  if (!res.ok && res.error?.includes('delete_test_events')) {
    return {
      ok: false,
      error:
        'Apps Script Anda masih versi v1 sehingga belum mendukung hapus event tes otomatis. Klik "Lihat / Salin Kode Apps Script", tempel ulang ke script.google.com, lalu klik Deploy -> Manage deployments -> Edit -> Version: New version -> Deploy.',
    };
  }

  if (res.ok) {
    await saveGoogleCalendarReminderSettings({ lastTestEventId: null }, supabase).catch(() => {});
  }

  return res;
}

export async function clearScheduleMonthFromGoogleCalendar(
  month: string,
  options?: { overrideSettings?: Partial<GoogleCalendarReminderSettings> },
  customClient?: SupabaseClient | null
): Promise<{
  ok: boolean;
  month: string;
  deleted: number;
  calendarName?: string;
  error?: string;
}> {
  const supabase = customClient || (await createClient());
  const base = await getGoogleCalendarReminderSettings(supabase);
  const merged = normalizeCalendarSettings({ ...base, ...options?.overrideSettings });
  if (!merged.webhookUrl) {
    return {
      ok: false,
      month,
      deleted: 0,
      error: 'URL Web App Google Apps Script belum diisi.',
    };
  }

  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const rangeStartIso = `${month}-01T00:00:00+08:00`;
  const rangeEndIso = `${month}-${String(daysInMonth).padStart(2, '0')}T23:59:59+08:00`;

  const res = await postToCalendarAppsScript(
    merged,
    {
      action: 'sync_events',
      month,
      rangeStartIso,
      rangeEndIso,
      calendarName: merged.calendarName,
      events: [],
      finalizeCleanup: true,
      activeKeys: [],
    },
    60000
  );

  if (!res.ok) {
    return {
      ok: false,
      month,
      deleted: 0,
      error: res.error || 'Gagal menghapus event sync bulan ini.',
    };
  }

  const deletedCount = res.deleted || 0;
  const calName = res.calendarName || merged.calendarName;
  await saveGoogleCalendarReminderSettings(
    {
      lastSyncAt: new Date().toISOString(),
      lastSyncMonth: month,
      lastSyncStatus: `Dibersihkan (${calName}): ${deletedCount} event dihapus`,
      lastSyncedCount: 0,
    },
    supabase
  ).catch(() => {});

  return {
    ok: true,
    month,
    deleted: deletedCount,
    calendarName: calName,
  };
}

async function isScheduleSnapshotStale(
  supabase: SupabaseClient,
  month: string,
  expectedUpdatedAt?: string | null
): Promise<boolean> {
  if (!expectedUpdatedAt) return false;
  try {
    const { data } = await supabase
      .from('ticketing_settings')
      .select('value')
      .eq('key', getScheduleSettingKey(month))
      .maybeSingle();
    const latestUpdatedAt = (data?.value as { updatedAt?: string } | null)?.updatedAt;
    return Boolean(latestUpdatedAt && latestUpdatedAt !== expectedUpdatedAt);
  } catch {
    return false;
  }
}

export async function syncScheduleMonthToGoogleCalendar(
  month: string,
  options?: {
    overrideSettings?: Partial<GoogleCalendarReminderSettings>;
    baseUrl?: string;
    includePastDays?: boolean;
    onlyDates?: string[];
    expectedScheduleUpdatedAt?: string | null;
  },
  customClient?: SupabaseClient | null
): Promise<{
  ok: boolean;
  month: string;
  created: number;
  updated: number;
  skipped: number;
  deleted: number;
  totalEvents: number;
  calendarName?: string;
  skippedStale?: boolean;
  error?: string;
}> {
  const supabase = customClient || (await createClient());
  const built = await buildMonthlyCalendarEventsPayload(
    month,
    options?.overrideSettings,
    supabase,
    {
      baseUrl: options?.baseUrl,
      includePastDays: options?.includePastDays,
      onlyDates: options?.onlyDates,
    }
  );

  if (built.skipSync) {
    return {
      ok: true,
      month,
      created: 0,
      updated: 0,
      skipped: 0,
      deleted: 0,
      totalEvents: 0,
      calendarName: built.settings.calendarName,
    };
  }

  const expectedUpdatedAt = options?.expectedScheduleUpdatedAt ?? built.scheduleUpdatedAt;

  if (!built.settings.webhookUrl) {
    return {
      ok: false,
      month,
      created: 0,
      updated: 0,
      skipped: 0,
      deleted: 0,
      totalEvents: built.events.length,
      error: 'URL Web App Google Apps Script belum diisi.',
    };
  }

  const chunkSize = 12;
  const chunks: CalendarSyncEventPayload[][] = [];
  if (built.events.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < built.events.length; i += chunkSize) {
      chunks.push(built.events.slice(i, i + chunkSize));
    }
  }

  const activeKeys = built.events.map((e) => e.key);
  let totalCreated = 0;
  let totalUpdated = 0;
  let totalSkipped = 0;
  let totalDeleted = 0;
  let calendarName = built.settings.calendarName;

  for (let idx = 0; idx < chunks.length; idx++) {
    // Jika admin sudah melakukan simpan jadwal yang lebih baru, batalkan sync lama agar tidak menimpa data terbaru
    if (await isScheduleSnapshotStale(supabase, month, expectedUpdatedAt)) {
      return {
        ok: true,
        month,
        created: totalCreated,
        updated: totalUpdated,
        skipped: totalSkipped,
        deleted: totalDeleted,
        totalEvents: built.events.length,
        calendarName,
        skippedStale: true,
      };
    }

    const isLast = idx === chunks.length - 1;
    const res = await postToCalendarAppsScript(
      built.settings,
      {
        action: 'sync_events',
        month,
        rangeStartIso: built.rangeStartIso,
        rangeEndIso: built.rangeEndIso,
        calendarName: built.settings.calendarName,
        sendGuestInvites: built.settings.sendGuestInvites,
        reminderMinutesBefore: built.settings.reminderMinutesBefore,
        secondReminderAtStart: built.settings.secondReminderAtStart,
        events: chunks[idx],
        finalizeCleanup: isLast,
        ...(isLast ? { activeKeys } : {}),
      },
      45000
    );

    if (!res.ok) {
      const errMsg = res.error || 'Gagal menyinkronkan ke Google Calendar.';
      await saveGoogleCalendarReminderSettings(
        {
          lastSyncAt: new Date().toISOString(),
          lastSyncMonth: month,
          lastSyncStatus: `Gagal: ${errMsg}`,
        },
        supabase
      ).catch(() => {});

      return {
        ok: false,
        month,
        created: totalCreated,
        updated: totalUpdated,
        skipped: totalSkipped,
        deleted: totalDeleted,
        totalEvents: built.events.length,
        error: errMsg,
      };
    }

    totalCreated += res.created || 0;
    totalUpdated += res.updated || 0;
    totalSkipped += res.skipped || 0;
    totalDeleted += res.deleted || 0;
    if (res.calendarName) calendarName = res.calendarName;
  }

  // Jangan timpa status sync di DB bila selama chunk terakhir berjalan ada penyimpanan yang lebih baru
  if (await isScheduleSnapshotStale(supabase, month, expectedUpdatedAt)) {
    return {
      ok: true,
      month,
      created: totalCreated,
      updated: totalUpdated,
      skipped: totalSkipped,
      deleted: totalDeleted,
      totalEvents: built.events.length,
      calendarName,
      skippedStale: true,
    };
  }

  const rangeTag =
    options?.onlyDates && options.onlyDates.length > 0
      ? ` [${built.preview.rangeStartDate}${
          built.preview.rangeEndDate !== built.preview.rangeStartDate
            ? `..${built.preview.rangeEndDate}`
            : ''
        }]`
      : '';
  const statusText = `Sukses (${calendarName}${rangeTag}): +${totalCreated} baru, ${totalUpdated} diubah, ${totalSkipped} tetap, ${totalDeleted} dihapus`;
  await saveGoogleCalendarReminderSettings(
    {
      lastSyncAt: new Date().toISOString(),
      lastSyncMonth: month,
      lastSyncStatus: statusText,
      lastSyncedCount: built.events.length,
    },
    supabase
  ).catch(() => {});

  return {
    ok: true,
    month,
    created: totalCreated,
    updated: totalUpdated,
    skipped: totalSkipped,
    deleted: totalDeleted,
    totalEvents: built.events.length,
    calendarName,
  };
}

export async function syncScheduleMonthChunkToGoogleCalendar(
  month: string,
  options: {
    chunkIndex: number;
    chunkSize?: number;
    overrideSettings?: Partial<GoogleCalendarReminderSettings>;
    baseUrl?: string;
    includePastDays?: boolean;
    accumulated?: { created: number; updated: number; skipped: number; deleted: number };
  },
  customClient?: SupabaseClient | null
): Promise<{
  ok: boolean;
  month: string;
  chunkIndex: number;
  totalChunks: number;
  processedEvents: number;
  totalEvents: number;
  created: number;
  updated: number;
  skipped: number;
  deleted: number;
  calendarName?: string;
  error?: string;
}> {
  const supabase = customClient || (await createClient());
  const built = await buildMonthlyCalendarEventsPayload(
    month,
    options.overrideSettings,
    supabase,
    {
      baseUrl: options.baseUrl,
      includePastDays: options.includePastDays,
    }
  );

  if (!built.settings.webhookUrl) {
    return {
      ok: false,
      month,
      chunkIndex: options.chunkIndex,
      totalChunks: 1,
      processedEvents: 0,
      totalEvents: built.events.length,
      created: 0,
      updated: 0,
      skipped: 0,
      deleted: 0,
      error: 'URL Web App Google Apps Script belum diisi.',
    };
  }

  const size = Math.max(5, Math.min(25, Math.round(options.chunkSize || 10)));
  const totalChunks = Math.max(1, Math.ceil(built.events.length / size));
  const safeIndex = Math.max(0, Math.min(totalChunks - 1, Math.floor(options.chunkIndex || 0)));
  const start = safeIndex * size;
  const slice = built.events.slice(start, start + size);
  const isLast = safeIndex === totalChunks - 1;
  const activeKeys = isLast ? built.events.map((e) => e.key) : undefined;

  const res = await postToCalendarAppsScript(
    built.settings,
    {
      action: 'sync_events',
      month,
      rangeStartIso: built.rangeStartIso,
      rangeEndIso: built.rangeEndIso,
      calendarName: built.settings.calendarName,
      sendGuestInvites: built.settings.sendGuestInvites,
      reminderMinutesBefore: built.settings.reminderMinutesBefore,
      secondReminderAtStart: built.settings.secondReminderAtStart,
      events: slice,
      finalizeCleanup: isLast,
      ...(activeKeys ? { activeKeys } : {}),
    },
    45000
  );

  if (!res.ok) {
    const errMsg = res.error || 'Gagal menyinkronkan ke Google Calendar.';
    await saveGoogleCalendarReminderSettings(
      {
        lastSyncAt: new Date().toISOString(),
        lastSyncMonth: month,
        lastSyncStatus: `Gagal (${safeIndex + 1}/${totalChunks}): ${errMsg}`,
      },
      supabase
    ).catch(() => {});

    return {
      ok: false,
      month,
      chunkIndex: safeIndex,
      totalChunks,
      processedEvents: start,
      totalEvents: built.events.length,
      created: 0,
      updated: 0,
      skipped: 0,
      deleted: 0,
      error: errMsg,
    };
  }

  const created = res.created || 0;
  const updated = res.updated || 0;
  const skipped = res.skipped || 0;
  const deleted = res.deleted || 0;
  const calendarName = res.calendarName || built.settings.calendarName;

  if (isLast) {
    const totC = (options.accumulated?.created || 0) + created;
    const totU = (options.accumulated?.updated || 0) + updated;
    const totS = (options.accumulated?.skipped || 0) + skipped;
    const totD = (options.accumulated?.deleted || 0) + deleted;
    const statusText = `Sukses (${calendarName}): +${totC} baru, ${totU} diubah, ${totS} tetap, ${totD} dihapus`;
    await saveGoogleCalendarReminderSettings(
      {
        lastSyncAt: new Date().toISOString(),
        lastSyncMonth: month,
        lastSyncStatus: statusText,
        lastSyncedCount: built.events.length,
      },
      supabase
    ).catch(() => {});
  }

  return {
    ok: true,
    month,
    chunkIndex: safeIndex,
    totalChunks,
    processedEvents: Math.min(built.events.length, start + slice.length),
    totalEvents: built.events.length,
    created,
    updated,
    skipped,
    deleted,
    calendarName,
  };
}

export async function syncScheduleMonthsIfCalendarEnabled(
  months: string[],
  customClient?: SupabaseClient | null,
  baseUrl?: string,
  options?: { onlyDates?: string[]; expectedUpdatedAt?: string | null }
) {
  try {
    const supabase = customClient || (await createClient());
    const settings = await getGoogleCalendarReminderSettings(supabase);
    if (!settings.enabled || !settings.webhookUrl) {
      return;
    }

    const uniqueMonths = Array.from(
      new Set(months.filter((m) => /^\d{4}-\d{2}$/.test(String(m || '').trim())))
    );
    for (const month of uniqueMonths) {
      const monthOnlyDates = options?.onlyDates?.filter((d) => d.startsWith(`${month}-`));
      await syncScheduleMonthToGoogleCalendar(
        month,
        {
          baseUrl,
          onlyDates: monthOnlyDates && monthOnlyDates.length > 0 ? monthOnlyDates : undefined,
          expectedScheduleUpdatedAt: options?.expectedUpdatedAt,
        },
        supabase
      ).catch(() => {});
    }
  } catch {
    // Jangan ganggu aksi utama simpan/tukar jadwal jika Google Calendar sedang bermasalah
  }
}
