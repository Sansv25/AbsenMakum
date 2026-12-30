import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { wakeBotGate } from '@/lib/cloudflare/bot-gate-client';
import { syncScheduleMonthsIfCalendarEnabled } from '@/lib/data/calendar-reminder';
import { resolveOriginFromHeaders } from '@/lib/url';
import {
  SCHEDULE_ROSTER_SETTING_KEY,
  SHIFT_LEGEND_SETTING_KEY,
  SHIFT_TIMES_SETTING_KEY,
  extractRosterFromSchedule,
  getScheduleSettingKey,
  isAllowedShiftCode,
  parseShiftLegendSetting,
  type MonthlyScheduleData,
  type ScheduleMember,
  type ShiftCodeMeta,
} from '@/lib/schedule/types';
import {
  appendScheduleAuditLog,
  computeScheduleChanges,
  getInvalidScheduleAttendances,
  getScheduleAuditLogs,
  matchScheduleMemberToProfile,
  normalizeMonthlyScheduleRow,
  type ProfileLookupRow,
} from '@/lib/schedule/attendance-lock';

const PIKET_WA_REMINDER_SETTING_KEY = 'piket_wa_reminder_settings';

function sanitizeMemberRow(
  raw: ScheduleMember,
  month: string,
  section: 'magang' | 'freelance'
): ScheduleMember {
  const monthPrefix = `${month}-`;
  const cleanCells: Record<string, string> = {};
  for (const [dateStr, val] of Object.entries(raw.cells || {})) {
    if (!dateStr.startsWith(monthPrefix)) continue;
    const code = String(val || '').trim().toUpperCase().slice(0, 12);
    if (isAllowedShiftCode(code, section)) {
      cleanCells[dateStr] = code;
    }
  }
  return {
    id: String(raw.id || '').trim(),
    name: String(raw.name || '').trim().slice(0, 80),
    roleOrArea: String(raw.roleOrArea || '').trim().slice(0, 40),
    cells: cleanCells,
    ...(raw.userId ? { userId: String(raw.userId).trim() } : {}),
    ...(raw.userEmail ? { userEmail: String(raw.userEmail).trim().toLowerCase() } : {}),
    ...(raw.nameBgColor ? { nameBgColor: String(raw.nameBgColor).trim() } : {}),
    ...(raw.nameTextColor ? { nameTextColor: String(raw.nameTextColor).trim() } : {}),
  };
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const profile = await getCurrentUserProfile();
  if (!profile.userId || !profile.canAccessPiket) {
    return NextResponse.json({ error: 'Tidak memiliki akses.' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const monthParam = String(searchParams.get('month') || '').trim();
  const validMonth = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : null;

  const [logs, invalidAttendances] = await Promise.all([
    getScheduleAuditLogs(supabase),
    validMonth ? getInvalidScheduleAttendances(validMonth, supabase) : Promise.resolve([]),
  ]);

  return NextResponse.json({ logs, invalidAttendances });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const profile = await getCurrentUserProfile();
  if (!profile.userId || !(profile.isOwner || profile.isAdmin)) {
    return NextResponse.json(
      { error: 'Hanya Admin atau Owner yang dapat melakukan aksi ini.' },
      { status: 403 }
    );
  }

  let body: {
    action?: 'save_schedule' | 'save_legend' | 'auto_link' | 'toggle_red_date' | 'log_change';
    month?: string;
    dateStr?: string;
    makeRed?: boolean;
    summary?: string;
    notice?: string;
    syncRoster?: boolean;
    schedule?: MonthlyScheduleData;
    shiftLegend?: ShiftCodeMeta[];
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
  }

  const actorName = profile.fullName || profile.email || 'Admin';

  if (body.action === 'save_schedule') {
    const month = String(body.month || body.schedule?.month || '').trim();
    if (!/^\d{4}-\d{2}$/.test(month) || !body.schedule) {
      return NextResponse.json({ error: 'Data jadwal atau format bulan tidak valid.' }, { status: 400 });
    }

    const schedKey = getScheduleSettingKey(month);
    const { data: settingsRows } = await supabase
      .from('ticketing_settings')
      .select('key, value')
      .in('key', [schedKey, SCHEDULE_ROSTER_SETTING_KEY]);

    const settingsMap = new Map(
      ((settingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value])
    );
    const prevSchedule = normalizeMonthlyScheduleRow(
      month,
      settingsMap.get(schedKey),
      settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY)
    );

    const nowIso = new Date().toISOString();
    const monthPrefix = `${month}-`;
    const nextSchedule: MonthlyScheduleData = {
      month,
      redDates: Array.from(
        new Set(
          (Array.isArray(body.schedule.redDates) ? body.schedule.redDates : []).filter((d) =>
            String(d).startsWith(monthPrefix)
          )
        )
      ).sort(),
      magangRows: (Array.isArray(body.schedule.magangRows) ? body.schedule.magangRows : [])
        .map((r) => sanitizeMemberRow(r, month, 'magang'))
        .filter((r) => r.id && r.name),
      freelanceRows: (Array.isArray(body.schedule.freelanceRows) ? body.schedule.freelanceRows : [])
        .map((r) => sanitizeMemberRow(r, month, 'freelance'))
        .filter((r) => r.id && r.name),
      updatedAt: nowIso,
      updatedBy: actorName,
    };

    const diff = computeScheduleChanges(prevSchedule, nextSchedule, body.notice);
    const nextRoster = body.syncRoster ? extractRosterFromSchedule(nextSchedule) : null;

    const upserts = [
      supabase.from('ticketing_settings').upsert({
        key: schedKey,
        value: nextSchedule,
        updated_at: nowIso,
      }),
    ];
    if (nextRoster) {
      upserts.push(
        supabase.from('ticketing_settings').upsert({
          key: SCHEDULE_ROSTER_SETTING_KEY,
          value: nextRoster,
          updated_at: nowIso,
        })
      );
    }

    const saveResults = await Promise.all(upserts);
    for (const r of saveResults) {
      if (r.error) {
        return NextResponse.json({ error: r.error.message }, { status: 500 });
      }
    }

    if (diff.summary) {
      await appendScheduleAuditLog(
        {
          actorUserId: profile.userId,
          actorName,
          category: 'schedule',
          summary: diff.summary,
          month,
          ...(diff.dates.length > 0 ? { dates: diff.dates } : {}),
          ...(diff.changes.length > 0 ? { changes: diff.changes } : {}),
        },
        supabase
      );
    }

    const [logs, invalidAttendances] = await Promise.all([
      getScheduleAuditLogs(supabase),
      getInvalidScheduleAttendances(month, supabase),
    ]);

    await wakeBotGate({ bumpSchedule: true, reason: 'schedule_save' }).catch(() => {});
    if (diff.summary) {
      await syncScheduleMonthsIfCalendarEnabled(
        [month],
        supabase,
        resolveOriginFromHeaders(request.headers, request.url),
        {
          onlyDates: diff.dates.length > 0 ? diff.dates : undefined,
          expectedUpdatedAt: nowIso,
        }
      );
    }

    return NextResponse.json({
      schedule: nextSchedule,
      roster: nextRoster,
      diffSummary: diff.summary,
      logs,
      invalidAttendances,
    });
  }

  if (body.action === 'save_legend') {
    const { data: timesRow } = await supabase
      .from('ticketing_settings')
      .select('value')
      .eq('key', SHIFT_TIMES_SETTING_KEY)
      .maybeSingle();

    const cleaned = parseShiftLegendSetting(body.shiftLegend, timesRow?.value);
    const nowIso = new Date().toISOString();
    const { error } = await supabase.from('ticketing_settings').upsert({
      key: SHIFT_LEGEND_SETTING_KEY,
      value: cleaned,
      updated_at: nowIso,
    });
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const notice = String(body.notice || '').trim() || 'Legenda warna kode shift diperbarui';
    await appendScheduleAuditLog(
      {
        actorUserId: profile.userId,
        actorName,
        category: 'schedule',
        summary: notice,
      },
      supabase
    );

    const monthParam = String(body.month || '').trim();
    const [logs, invalidAttendances] = await Promise.all([
      getScheduleAuditLogs(supabase),
      /^\d{4}-\d{2}$/.test(monthParam)
        ? getInvalidScheduleAttendances(monthParam, supabase)
        : Promise.resolve([]),
    ]);

    await wakeBotGate({ bumpSchedule: true, reason: 'schedule_legend' }).catch(() => {});

    return NextResponse.json({
      shiftLegend: cleaned,
      logs,
      invalidAttendances,
    });
  }

  if (body.action === 'log_change') {
    const summary = String(body.summary || '').trim().slice(0, 240);
    if (summary) {
      await appendScheduleAuditLog(
        {
          actorUserId: profile.userId,
          actorName,
          category: 'schedule',
          summary,
        },
        supabase
      );
    }
    const logs = await getScheduleAuditLogs(supabase);
    return NextResponse.json({ logs });
  }

  if (body.action === 'auto_link') {
    const month = String(body.month || '').trim();
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return NextResponse.json({ error: 'Format bulan tidak valid.' }, { status: 400 });
    }

    const schedKey = getScheduleSettingKey(month);
    const [{ data: settingsRows }, { data: profilesData }] = await Promise.all([
      supabase
        .from('ticketing_settings')
        .select('key, value')
        .in('key', [schedKey, SCHEDULE_ROSTER_SETTING_KEY, PIKET_WA_REMINDER_SETTING_KEY]),
      supabase.from('profiles').select('id, full_name, email, phone, is_approved'),
    ]);

    const settingsMap = new Map(
      ((settingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value])
    );
    const profiles = (profilesData ?? []) as ProfileLookupRow[];
    const waVal = settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY) as
      | { customPhones?: Record<string, string> }
      | undefined;
    const customPhones = waVal?.customPhones || {};

    const schedule = normalizeMonthlyScheduleRow(
      month,
      settingsMap.get(schedKey),
      settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY)
    );

    let linkedCount = 0;
    const linkList = (rows: ScheduleMember[]): ScheduleMember[] =>
      rows.map((m) => {
        if (m.userId && m.userEmail) return m;
        const match = matchScheduleMemberToProfile(m, profiles, customPhones);
        if (!match.matchedUserId) return m;
        const prof = profiles.find((p) => p.id === match.matchedUserId);
        if (!prof) return m;
        linkedCount += 1;
        return {
          ...m,
          userId: prof.id,
          userEmail: (prof.email || '').trim().toLowerCase() || m.userEmail,
        };
      });

    const nowIso = new Date().toISOString();
    const updatedSchedule = {
      ...schedule,
      magangRows: linkList(schedule.magangRows),
      freelanceRows: linkList(schedule.freelanceRows),
      updatedAt: nowIso,
      updatedBy: actorName,
    };

    const nextRoster = extractRosterFromSchedule(updatedSchedule);
    const [{ error: err1 }, { error: err2 }] = await Promise.all([
      supabase.from('ticketing_settings').upsert({
        key: schedKey,
        value: updatedSchedule,
        updated_at: nowIso,
      }),
      supabase.from('ticketing_settings').upsert({
        key: SCHEDULE_ROSTER_SETTING_KEY,
        value: nextRoster,
        updated_at: nowIso,
      }),
    ]);

    if (err1 || err2) {
      return NextResponse.json(
        { error: err1?.message || err2?.message || 'Gagal menyimpan hasil Auto-Link.' },
        { status: 500 }
      );
    }

    await appendScheduleAuditLog(
      {
        actorUserId: profile.userId,
        actorName,
        category: 'auto_link',
        month,
        summary: `Auto-Link profil email pada jadwal ${month}: ${linkedCount} anggota baru terhubung`,
      },
      supabase
    );

    const [logs, invalidAttendances] = await Promise.all([
      getScheduleAuditLogs(supabase),
      getInvalidScheduleAttendances(month, supabase),
    ]);
    await wakeBotGate({ bumpSchedule: true, reason: 'schedule_auto_link' }).catch(() => {});
    return NextResponse.json({
      linkedCount,
      schedule: updatedSchedule,
      logs,
      invalidAttendances,
    });
  }

  if (body.action === 'toggle_red_date') {
    const dateStr = String(body.dateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return NextResponse.json({ error: 'Tanggal tidak valid.' }, { status: 400 });
    }
    const month = dateStr.slice(0, 7);
    const schedKey = getScheduleSettingKey(month);

    const [{ data: settingsRows }, { data: existingHoliday }] = await Promise.all([
      supabase
        .from('ticketing_settings')
        .select('key, value')
        .in('key', [schedKey, SCHEDULE_ROSTER_SETTING_KEY]),
      supabase.from('holidays').select('id, name').eq('holiday_date', dateStr).maybeSingle(),
    ]);

    const settingsMap = new Map(
      ((settingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value])
    );
    const schedule = normalizeMonthlyScheduleRow(
      month,
      settingsMap.get(schedKey),
      settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY)
    );

    const makeRed =
      typeof body.makeRed === 'boolean' ? body.makeRed : !schedule.redDates.includes(dateStr);

    const nextRed = makeRed
      ? Array.from(new Set([...schedule.redDates, dateStr])).sort()
      : schedule.redDates.filter((d) => d !== dateStr);

    const nowIso = new Date().toISOString();
    const updatedSchedule = {
      ...schedule,
      redDates: nextRed,
      updatedAt: nowIso,
      updatedBy: actorName,
    };

    const { error: saveErr } = await supabase.from('ticketing_settings').upsert({
      key: schedKey,
      value: updatedSchedule,
      updated_at: nowIso,
    });

    if (saveErr) {
      return NextResponse.json({ error: saveErr.message }, { status: 500 });
    }

    // Sinkronkan juga ke tabel holidays agar Dashboard & Absen Piket mengenali 2 shift (Pagi + Malam)
    if (makeRed && !existingHoliday) {
      await supabase.from('holidays').insert({
        user_id: profile.userId,
        holiday_date: dateStr,
        name: 'Tanggal Merah (Jadwal Piket)',
      });
    } else if (!makeRed && existingHoliday && existingHoliday.name === 'Tanggal Merah (Jadwal Piket)') {
      await supabase.from('holidays').delete().eq('id', existingHoliday.id);
    }

    await appendScheduleAuditLog(
      {
        actorUserId: profile.userId,
        actorName,
        category: 'holiday',
        month,
        dates: [dateStr],
        changes: [
          {
            dateStr,
            memberName: 'Tanggal Merah',
            fromCode: schedule.redDates.includes(dateStr) ? 'Merah' : 'Normal',
            toCode: makeRed ? 'Merah' : 'Normal',
          },
        ],
        summary: makeRed
          ? `Menandai ${dateStr} sebagai tanggal merah (sinkron tabel Libur)`
          : `Menghapus status tanggal merah ${dateStr}`,
      },
      supabase
    );

    const [logs, invalidAttendances] = await Promise.all([
      getScheduleAuditLogs(supabase),
      getInvalidScheduleAttendances(month, supabase),
    ]);
    await wakeBotGate({ bumpSchedule: true, reason: 'schedule_red_date' }).catch(() => {});
    return NextResponse.json({
      schedule: updatedSchedule,
      logs,
      invalidAttendances,
    });
  }

  return NextResponse.json({ error: 'Aksi tidak dikenali.' }, { status: 400 });
}
