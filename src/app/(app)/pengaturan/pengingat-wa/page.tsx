import { redirect } from 'next/navigation';
import { getCurrentUserProfile } from '@/lib/data/profile';
import {
  evaluateTodayPiketReminders,
  getPiketWaReminderSettings,
} from '@/lib/data/piket-reminder';
import { SettingsTabs } from '../settings-tabs';
import { PiketReminderClient } from './piket-reminder-client';

export const dynamic = 'force-dynamic';

export default async function PengingatWaPage() {
  const { canManageSettings, isOwner } = await getCurrentUserProfile();

  if (!canManageSettings) {
    redirect('/');
  }

  const initialSettings = await getPiketWaReminderSettings();
  const initialEvaluation = await evaluateTodayPiketReminders(undefined, initialSettings);
  const hasEnvToken = Boolean((process.env.FONNTE_TOKEN || '').trim());

  return (
    <div className="max-w-4xl mx-auto p-4 md:p-6 pb-24 md:pb-8 space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-slate-100">
          Pengingat WhatsApp Jadwal Piket (Fonnte)
        </h1>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
          Hubungkan ke Fonnte agar petugas yang terjadwal di /schedule namun belum absen piket / tiket otomatis dikirimkan chat pengingat WhatsApp.
        </p>
      </div>

      <SettingsTabs activeTab="pengingat-wa" isOwner={isOwner} />

      <PiketReminderClient
        initialSettings={initialSettings}
        initialEvaluation={initialEvaluation}
        hasEnvToken={hasEnvToken}
      />
    </div>
  );
}
