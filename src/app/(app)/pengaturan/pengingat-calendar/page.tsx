import { redirect } from 'next/navigation';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { todayWITA } from '@/lib/dates';
import {
  buildGoogleCalendarAppsScriptCode,
  buildMonthlyCalendarEventsPayload,
} from '@/lib/data/calendar-reminder';
import { SettingsTabs } from '../settings-tabs';
import { CalendarReminderClient } from './calendar-reminder-client';

export const dynamic = 'force-dynamic';

export default async function PengingatCalendarPage() {
  const { canManageSettings, isOwner, email } = await getCurrentUserProfile();

  if (!canManageSettings) {
    redirect('/');
  }

  const defaultMonth = todayWITA().slice(0, 7);
  const built = await buildMonthlyCalendarEventsPayload(defaultMonth);
  const initialAppsScriptCode = buildGoogleCalendarAppsScriptCode(
    built.settings.secretToken,
    built.settings.calendarName
  );

  return (
    <div className="max-w-4xl mx-auto p-4 md:p-6 pb-24 md:pb-8 space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-slate-100">
          Pengingat Jadwal via Google Calendar
        </h1>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
          Sinkronkan jadwal piket ke Google Calendar agar alarm &amp; link absensi muncul otomatis tepat waktu di HP petugas tanpa Fonnte dan tanpa harus membuka web.
        </p>
      </div>

      <SettingsTabs activeTab="pengingat-calendar" isOwner={isOwner} />

      <CalendarReminderClient
        initialSettings={built.settings}
        initialPreview={built.preview}
        initialAppsScriptCode={initialAppsScriptCode}
        defaultMonth={defaultMonth}
        currentUserEmail={email || ''}
      />
    </div>
  );
}
