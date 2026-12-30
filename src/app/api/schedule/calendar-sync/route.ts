import { NextResponse } from 'next/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { createClient } from '@/lib/supabase/server';
import { resolveOriginFromHeaders } from '@/lib/url';
import { todayWITA } from '@/lib/dates';
import {
  buildGoogleCalendarAppsScriptCode,
  buildMonthlyCalendarEventsPayload,
  clearScheduleMonthFromGoogleCalendar,
  createGoogleCalendarTestEvent,
  deleteGoogleCalendarTestEvents,
  getGoogleCalendarReminderSettings,
  saveGoogleCalendarReminderSettings,
  syncScheduleMonthChunkToGoogleCalendar,
  syncScheduleMonthToGoogleCalendar,
  testGoogleCalendarConnection,
  type GoogleCalendarReminderSettings,
} from '@/lib/data/calendar-reminder';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const profile = await getCurrentUserProfile();
  if (!profile.canManageSettings) {
    return NextResponse.json(
      { error: 'Hanya Admin/Owner yang dapat mengelola Google Calendar.' },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(request.url);
  const rawMonth = String(searchParams.get('month') || '').trim();
  const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : todayWITA().slice(0, 7);
  const includePastDays = searchParams.get('includePast') === '1';

  const supabase = await createClient();
  const baseUrl = resolveOriginFromHeaders(request.headers, request.url);
  const built = await buildMonthlyCalendarEventsPayload(month, undefined, supabase, {
    baseUrl,
    includePastDays,
  });

  return NextResponse.json({
    settings: built.settings,
    preview: built.preview,
    appsScriptCode: buildGoogleCalendarAppsScriptCode(
      built.settings.secretToken,
      built.settings.calendarName
    ),
  });
}

export async function POST(request: Request) {
  const profile = await getCurrentUserProfile();
  if (!profile.canManageSettings) {
    return NextResponse.json(
      { error: 'Hanya Admin/Owner yang dapat mengelola Google Calendar.' },
      { status: 403 }
    );
  }

  let body: {
    action?:
      | 'save_settings'
      | 'test_connection'
      | 'test_event'
      | 'delete_test_events'
      | 'clear_month'
      | 'sync_chunk'
      | 'sync_month';
    month?: string;
    includePastDays?: boolean;
    chunkIndex?: number;
    chunkSize?: number;
    accumulated?: { created: number; updated: number; skipped: number; deleted: number };
    testEmail?: string;
    settings?: Partial<GoogleCalendarReminderSettings>;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const supabase = await createClient();
  const baseUrl = resolveOriginFromHeaders(request.headers, request.url);
  const month = /^\d{4}-\d{2}$/.test(String(body.month || '').trim())
    ? String(body.month).trim()
    : todayWITA().slice(0, 7);

  if (body.action === 'save_settings') {
    const res = await saveGoogleCalendarReminderSettings(body.settings || {}, supabase);
    if (!res.success) {
      return NextResponse.json({ error: res.error || 'Gagal menyimpan pengaturan.' }, { status: 500 });
    }
    const built = await buildMonthlyCalendarEventsPayload(month, res.settings, supabase, {
      baseUrl,
      includePastDays: Boolean(body.includePastDays),
    });
    return NextResponse.json({
      success: true,
      settings: res.settings,
      preview: built.preview,
      appsScriptCode: buildGoogleCalendarAppsScriptCode(
        res.settings.secretToken,
        res.settings.calendarName
      ),
    });
  }

  if (body.action === 'test_connection') {
    const res = await testGoogleCalendarConnection(body.settings, supabase);
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'Koneksi gagal.' }, { status: 400 });
    }
    return NextResponse.json(res);
  }

  if (body.action === 'test_event') {
    const targetEmail = String(body.testEmail || profile.email || '').trim();
    const res = await createGoogleCalendarTestEvent(targetEmail, body.settings, supabase, baseUrl);
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'Gagal membuat event tes.' }, { status: 400 });
    }
    const updatedSettings = await getGoogleCalendarReminderSettings(supabase);
    return NextResponse.json({ ...res, settings: updatedSettings });
  }

  if (body.action === 'delete_test_events') {
    const res = await deleteGoogleCalendarTestEvents(body.settings, supabase);
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'Gagal menghapus event tes.' }, { status: 400 });
    }
    const updatedSettings = await getGoogleCalendarReminderSettings(supabase);
    return NextResponse.json({ ...res, settings: updatedSettings });
  }

  if (body.action === 'clear_month') {
    const clearRes = await clearScheduleMonthFromGoogleCalendar(
      month,
      { overrideSettings: body.settings },
      supabase
    );
    const updatedSettings = await getGoogleCalendarReminderSettings(supabase);
    if (!clearRes.ok) {
      return NextResponse.json(
        {
          error: clearRes.error || 'Gagal menghapus event Google Calendar bulan ini.',
          settings: updatedSettings,
        },
        { status: 400 }
      );
    }
    return NextResponse.json({ ...clearRes, settings: updatedSettings });
  }

  if (body.action === 'sync_chunk') {
    const chunkIndex = Number(body.chunkIndex || 0);
    if (chunkIndex === 0 && body.settings) {
      await saveGoogleCalendarReminderSettings(body.settings, supabase);
    }
    const chunkRes = await syncScheduleMonthChunkToGoogleCalendar(
      month,
      {
        chunkIndex,
        chunkSize: body.chunkSize || 10,
        overrideSettings: body.settings,
        baseUrl,
        includePastDays: Boolean(body.includePastDays),
        accumulated: body.accumulated,
      },
      supabase
    );
    const updatedSettings = await getGoogleCalendarReminderSettings(supabase);
    if (!chunkRes.ok) {
      return NextResponse.json(
        {
          error: chunkRes.error || 'Sinkronisasi batch Google Calendar gagal.',
          settings: updatedSettings,
          chunkIndex: chunkRes.chunkIndex,
          totalChunks: chunkRes.totalChunks,
        },
        { status: 400 }
      );
    }
    return NextResponse.json({
      ...chunkRes,
      settings: updatedSettings,
    });
  }

  if (body.action === 'sync_month') {
    if (body.settings) {
      await saveGoogleCalendarReminderSettings(body.settings, supabase);
    }
    const syncRes = await syncScheduleMonthToGoogleCalendar(
      month,
      {
        overrideSettings: body.settings,
        baseUrl,
        includePastDays: Boolean(body.includePastDays),
      },
      supabase
    );
    const updatedSettings = await getGoogleCalendarReminderSettings(supabase);
    const built = await buildMonthlyCalendarEventsPayload(month, updatedSettings, supabase, {
      baseUrl,
      includePastDays: Boolean(body.includePastDays),
    });

    if (!syncRes.ok) {
      return NextResponse.json(
        {
          error: syncRes.error || 'Sinkronisasi Google Calendar gagal.',
          settings: updatedSettings,
          preview: built.preview,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ...syncRes,
      settings: updatedSettings,
      preview: built.preview,
    });
  }

  return NextResponse.json({ error: 'Aksi tidak dikenal.' }, { status: 400 });
}
