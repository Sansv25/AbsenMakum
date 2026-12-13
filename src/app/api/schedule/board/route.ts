import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import {
  SCHEDULE_ROSTER_SETTING_KEY,
  extractRosterFromSchedule,
  getScheduleSettingKey,
  type ScheduleMember,
} from '@/lib/schedule/types';
import {
  appendScheduleAuditLog,
  getScheduleAuditLogs,
  matchScheduleMemberToProfile,
  normalizeMonthlyScheduleRow,
  type ProfileLookupRow,
} from '@/lib/schedule/attendance-lock';

const PIKET_WA_REMINDER_SETTING_KEY = 'piket_wa_reminder_settings';

export async function GET() {
  const supabase = await createClient();
  const profile = await getCurrentUserProfile();
  if (!profile.userId || !profile.canAccessPiket) {
    return NextResponse.json({ error: 'Tidak memiliki akses.' }, { status: 403 });
  }

  const logs = await getScheduleAuditLogs(supabase);
  return NextResponse.json({ logs });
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
    action?: 'auto_link' | 'toggle_red_date' | 'log_change';
    month?: string;
    dateStr?: string;
    makeRed?: boolean;
    summary?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
  }

  const actorName = profile.fullName || profile.email || 'Admin';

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
        summary: `Auto-Link profil email pada jadwal ${month}: ${linkedCount} anggota baru terhubung`,
      },
      supabase
    );

    const logs = await getScheduleAuditLogs(supabase);
    return NextResponse.json({
      linkedCount,
      schedule: updatedSchedule,
      logs,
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
        summary: makeRed
          ? `Menandai ${dateStr} sebagai tanggal merah (sinkron tabel Libur)`
          : `Menghapus status tanggal merah ${dateStr}`,
      },
      supabase
    );

    const logs = await getScheduleAuditLogs(supabase);
    return NextResponse.json({
      schedule: updatedSchedule,
      logs,
    });
  }

  return NextResponse.json({ error: 'Aksi tidak dikenali.' }, { status: 400 });
}
