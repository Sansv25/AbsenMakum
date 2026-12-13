import { getCurrentUserProfile } from '@/lib/data/profile';
import { getNeonAuth } from '@/lib/auth/server';
import { getPiketWaReminderSettings } from '@/lib/data/piket-reminder';
import { toWhatsAppNumber } from '@/lib/phone';
import { WaActivationCard } from '@/components/wa-activation-card';
import { ProfileForm } from './profile-form';

export const dynamic = 'force-dynamic';

export default async function ProfilPage() {
  const [profile, waSettings, accountsRes] = await Promise.all([
    getCurrentUserProfile(),
    getPiketWaReminderSettings(),
    getNeonAuth()
      .listAccounts()
      .catch(() => ({ data: [] as Array<{ providerId?: string }> })),
  ]);
  const accountsList = Array.isArray(accountsRes?.data)
    ? (accountsRes.data as Array<{ providerId?: string }>)
    : [];
  const hasPasswordAccount = accountsList.some((acc) => acc.providerId === 'credential');
  const myWa = toWhatsAppNumber(profile.phone);
  const isWaActivated = Boolean(myWa && waSettings.waActivatedPhones[myWa]);

  return (
    <div className="max-w-2xl mx-auto p-4 md:p-6 space-y-4">
      <div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-slate-100">Profil Saya</h1>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
          Pengaturan akun, preferensi tema gelap (Dark Mode), dan rekening bank atau e-wallet pencairan.
        </p>
      </div>

      <WaActivationCard
        senderPhone={waSettings.senderPhone}
        userName={profile.fullName}
        userPhone={profile.phone}
        isActivated={isWaActivated}
        dismissible={false}
        compact
      />

      <ProfileForm
        initialData={{
          email: profile.email,
          fullName: profile.fullName,
          phone: profile.phone,
          description: profile.description,
          walletType: profile.walletType,
          walletProvider: profile.walletProvider,
          walletNumber: profile.walletNumber,
          isMaster: profile.isMaster,
          role: profile.role,
          roles: profile.roles,
          isApproved: profile.isApproved,
          hasPasswordAccount,
        }}
      />
    </div>
  );
}

