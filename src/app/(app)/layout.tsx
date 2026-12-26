import { redirect } from 'next/navigation';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { getScheduleSwaps } from '@/lib/schedule/attendance-lock';
import { AppNavigation } from '@/components/ui/nav';
import { NavigationProgress } from '@/components/ui/navigation-progress';
import { AutoRecapWatcher } from '@/components/recap/auto-recap-watcher';
import { ProfileRetryCard } from '@/components/ui/profile-retry-card';

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await getCurrentUserProfile();

  if (profile.loadError) {
    return <ProfileRetryCard />;
  }

  if (!profile.userId) {
    redirect('/login');
  }

  if (!profile.phone || profile.phone.trim() === '') {
    redirect('/complete-profile');
  }

  if (!profile.canManageSettings && !profile.isApproved) {
    redirect('/pending-approval');
  }

  const {
    email,
    fullName,
    roles,
    canManageSettings,
    canCreateTicket,
    canAccessPiket,
    canAccessRekapHarian,
    isMagang,
    isSenior,
  } = profile;

  let pendingSwapCount = 0;
  if (canAccessPiket) {
    try {
      const swaps = await getScheduleSwaps();
      pendingSwapCount = canManageSettings
        ? swaps.filter((s) => s.status === 'pending' || s.status === 'open').length
        : swaps.filter(
            (s) =>
              s.status === 'open' ||
              (s.status === 'pending' && s.requesterUserId === profile.userId)
          ).length;
    } catch {
      pendingSwapCount = 0;
    }
  }

  return (
    <>
      <NavigationProgress />
      <AutoRecapWatcher enabled={canManageSettings} />
      <AppNavigation
        isMaster={canManageSettings}
        canAccessTicketing={canCreateTicket}
        canAccessPiket={canAccessPiket}
        canAccessRekapHarian={canAccessRekapHarian}
        isMagang={isMagang}
        isSenior={isSenior}
        userName={fullName || email || undefined}
        userEmail={email ?? undefined}
        roles={roles}
        pendingSwapCount={pendingSwapCount}
      >
        {children}
      </AppNavigation>
    </>
  );
}
