import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { todayWITA, toYearMonth } from '@/lib/dates';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { ScheduleBoard } from '@/components/schedule/schedule-board';
import type { ScheduleEligibleUser } from '@/lib/schedule/types';

export const dynamic = 'force-dynamic';

interface SchedulePageProps {
  searchParams: Promise<{
    swapDate?: string;
    swapShift?: string;
    swapJob?: string;
    mode?: string;
  }>;
}

export default async function SchedulePage({ searchParams }: SchedulePageProps) {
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
  const params = await searchParams;
  const swapDate =
    params.swapDate && /^\d{4}-\d{2}-\d{2}$/.test(params.swapDate) ? params.swapDate : undefined;
  const initialMonth = swapDate ? toYearMonth(swapDate) : toYearMonth(today);
  const canEdit = profile.isOwner || profile.isAdmin;

  let eligibleUsers: ScheduleEligibleUser[] = [];
  if (canEdit) {
    const supabase = await createClient();
    const { data: profilesData } = await supabase
      .from('profiles')
      .select('id, full_name, email, role, roles, is_approved');

    const rows = (profilesData ?? []) as Array<{
      id: string;
      full_name: string | null;
      email: string | null;
      role: string | null;
      roles: string[] | null;
      is_approved: boolean | null;
    }>;

    eligibleUsers = rows
      .map((row) => {
        const rawRoles =
          Array.isArray(row.roles) && row.roles.length > 0
            ? row.roles
            : row.role === 'master'
            ? ['admin']
            : ['magang'];
        const roles = Array.from(new Set(rawRoles.map((r) => String(r).toLowerCase())));
        return {
          id: row.id,
          fullName: (row.full_name || '').trim() || (row.email || '').split('@')[0] || 'Petugas',
          email: (row.email || '').trim().toLowerCase(),
          roles,
          isApproved: Boolean(row.is_approved) || roles.includes('owner') || roles.includes('admin'),
        };
      })
      .filter(
        (u) =>
          Boolean(u.email) &&
          (u.roles.includes('piket') ||
            u.roles.includes('freelance') ||
            u.roles.includes('owner') ||
            u.roles.includes('admin') ||
            u.roles.includes('senior'))
      )
      .sort((a, b) => {
        const score = (u: ScheduleEligibleUser) =>
          u.roles.includes('piket') ? 0 : u.roles.includes('freelance') ? 1 : 2;
        const diff = score(a) - score(b);
        if (diff !== 0) return diff;
        return a.fullName.localeCompare(b.fullName, 'id');
      });
  }

  return (
    <div className="max-w-[1600px] mx-auto p-3 sm:p-5 md:p-6 pb-24 md:pb-6">
      <ScheduleBoard
        initialMonth={initialMonth}
        todayStr={today}
        canEdit={canEdit}
        currentUserId={profile.userId || ''}
        userName={profile.fullName || profile.email || 'Petugas'}
        eligibleUsers={eligibleUsers}
        initialSwapDate={swapDate}
        initialSwapJob={params.swapJob}
        initialSwapShift={params.swapShift}
        initialSwapMode={
          params.mode === 'replace' ? 'replace' : params.mode === 'open' ? 'open' : undefined
        }
      />
    </div>
  );
}
