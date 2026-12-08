import { redirect } from 'next/navigation';
import { todayWITA, toYearMonth } from '@/lib/dates';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { ScheduleBoard } from '@/components/schedule/schedule-board';

export const dynamic = 'force-dynamic';

export default async function SchedulePage() {
  const profile = await getCurrentUserProfile();

  if (!profile.canAccessPiket) {
    if (profile.isMagang || profile.isSenior) {
      redirect('/absen-chat');
    }
    if (profile.canCreateTicket) {
      redirect('/ticketing');
    }
    redirect('/profil');
  }

  const today = todayWITA();
  const initialMonth = toYearMonth(today);
  const canEdit = profile.isOwner || profile.isAdmin;

  return (
    <div className="max-w-[1600px] mx-auto p-3 sm:p-5 md:p-6 pb-24 md:pb-6">
      <ScheduleBoard
        initialMonth={initialMonth}
        todayStr={today}
        canEdit={canEdit}
        userName={profile.fullName || profile.email || 'Admin'}
      />
    </div>
  );
}
