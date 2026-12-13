'use client';

import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Mail,
  Search,
  Unlink,
  UserCheck,
  AlertCircle,
} from 'lucide-react';
import type { ScheduleEligibleUser } from '@/lib/schedule/types';

interface MemberEmailDrawerProps {
  eligibleUsers: ScheduleEligibleUser[];
  selectedUserId?: string;
  selectedEmail?: string;
  currentMemberId?: string;
  currentMemberName?: string;
  assignedUsersById: Map<string, { memberId: string; memberName: string }>;
  defaultRoleFilter?: 'piket' | 'all';
  onSelectUser: (user: ScheduleEligibleUser | null) => void;
}

const ROLE_LABELS: Record<string, string> = {
  owner: 'Owner',
  admin: 'Admin',
  senior: 'Senior',
  piket: 'Piket',
  freelance: 'Freelance',
  magang: 'Magang',
  tiket: 'Tiket',
};

export function MemberEmailDrawer({
  eligibleUsers,
  selectedUserId,
  selectedEmail,
  currentMemberId,
  currentMemberName,
  assignedUsersById,
  defaultRoleFilter = 'piket',
  onSelectUser,
}: MemberEmailDrawerProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'piket' | 'all'>(defaultRoleFilter);

  const selectedUser = useMemo(() => {
    if (selectedUserId) {
      const byId = eligibleUsers.find((u) => u.id === selectedUserId);
      if (byId) return byId;
    }
    if (selectedEmail) {
      const clean = selectedEmail.trim().toLowerCase();
      return eligibleUsers.find((u) => u.email.toLowerCase() === clean) || null;
    }
    return null;
  }, [eligibleUsers, selectedUserId, selectedEmail]);

  const piketOnlyUsers = useMemo(
    () => eligibleUsers.filter((u) => u.roles.includes('piket')),
    [eligibleUsers]
  );

  // Saran akun otomatis yang mirip dengan nama baris saat belum dihubungkan
  const suggestedUser = useMemo(() => {
    if (selectedUserId || selectedEmail || !currentMemberName) return null;
    const clean = currentMemberName.trim().toLowerCase();
    if (clean.length < 3) return null;
    return (
      eligibleUsers.find((u) => {
        const fullLower = u.fullName.toLowerCase();
        const words = fullLower.split(/\s+/);
        return (
          fullLower === clean ||
          words.includes(clean) ||
          words.some((w) => w.startsWith(clean) || clean.startsWith(w)) ||
          u.email.toLowerCase().includes(clean)
        );
      }) || null
    );
  }, [eligibleUsers, selectedUserId, selectedEmail, currentMemberName]);

  const filteredUsers = useMemo(() => {
    const base = roleFilter === 'piket' ? piketOnlyUsers : eligibleUsers;
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (u) =>
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.roles.some((r) => r.toLowerCase().includes(q))
    );
  }, [roleFilter, piketOnlyUsers, eligibleUsers, search]);

  const displayEmail = selectedUser?.email || selectedEmail || '';
  const displayName = selectedUser?.fullName || '';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <Mail className="w-3.5 h-3.5 text-blue-500" />
          <span>Akun Email Terdaftar (Role Piket)</span>
        </label>
        {(selectedUserId || selectedEmail) && (
          <button
            type="button"
            onClick={() => {
              onSelectUser(null);
              setDrawerOpen(false);
            }}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
          >
            <Unlink className="w-3 h-3" />
            <span>Lepas Akun</span>
          </button>
        )}
      </div>

      {/* Tombol pemicu Drawer */}
      <button
        type="button"
        onClick={() => setDrawerOpen((prev) => !prev)}
        className={`w-full px-3 py-2.5 rounded-xl border text-left transition flex items-center justify-between gap-2 cursor-pointer ${
          displayEmail
            ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 text-slate-900 dark:text-white'
            : 'border-amber-300/80 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/20 text-slate-700 dark:text-slate-200 hover:bg-amber-50 dark:hover:bg-amber-950/30'
        }`}
      >
        <div className="min-w-0 flex-1">
          {displayEmail ? (
            <div className="flex items-center gap-2 min-w-0">
              <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {displayName || displayEmail}
                </p>
                <p className="text-[11px] text-emerald-700 dark:text-emerald-300 truncate">
                  {displayEmail}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                  Pilih Akun Email Terdaftar...
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  Wajib dihubungkan agar kunci Absen Piket akurat ke akun petugas
                </p>
              </div>
            </div>
          )}
        </div>

        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-600 dark:text-slate-300 shrink-0">
          <span>{drawerOpen ? 'Tutup' : 'Pilih'}</span>
          {drawerOpen ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </span>
      </button>

      {/* Saran cepat kalau belum terhubung */}
      {suggestedUser && !drawerOpen && (
        <button
          type="button"
          onClick={() => onSelectUser(suggestedUser)}
          className="w-full px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-left text-[11px] text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition flex items-center justify-between gap-2 cursor-pointer"
        >
          <span className="truncate">
            Cocok otomatis: <strong>{suggestedUser.fullName}</strong> ({suggestedUser.email})
          </span>
          <span className="font-extrabold shrink-0">Hubungkan</span>
        </button>
      )}

      {/* Drawer daftar email akun terdaftar */}
      {drawerOpen && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/80 p-2.5 space-y-2 shadow-inner">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRoleFilter('piket')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                roleFilter === 'piket'
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Role Piket ({piketOnlyUsers.length})
            </button>
            <button
              type="button"
              onClick={() => setRoleFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                roleFilter === 'all'
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Semua Akses Piket ({eligibleUsers.length})
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama atau email terdaftar..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
            {filteredUsers.length === 0 ? (
              <div className="py-4 text-center text-[11px] text-slate-500 dark:text-slate-400">
                {roleFilter === 'piket' && eligibleUsers.length > 0
                  ? 'Tidak ada akun dengan filter Role Piket. Coba klik tab "Semua Akses Piket".'
                  : 'Tidak ada akun terdaftar yang cocok.'}
              </div>
            ) : (
              filteredUsers.map((u) => {
                const isSelected =
                  selectedUserId === u.id ||
                  (selectedEmail && u.email.toLowerCase() === selectedEmail.toLowerCase());
                const assignedElsewhere = assignedUsersById.get(u.id);
                const usedByOtherRow =
                  assignedElsewhere && assignedElsewhere.memberId !== currentMemberId;

                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => {
                      onSelectUser(u);
                      setDrawerOpen(false);
                    }}
                    className={`w-full px-2.5 py-2 rounded-xl border text-left transition flex items-start justify-between gap-2 cursor-pointer ${
                      isSelected
                        ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-400 dark:border-blue-600'
                        : 'bg-white dark:bg-slate-900 border-slate-200/80 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {u.fullName}
                        </span>
                        {u.roles
                          .filter((r) => ['piket', 'freelance', 'owner', 'admin', 'senior'].includes(r))
                          .map((r) => (
                            <span
                              key={r}
                              className={`px-1.5 py-0.5 leading-none rounded text-[9px] font-extrabold uppercase ${
                                r === 'piket'
                                  ? 'bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300'
                                  : r === 'freelance'
                                  ? 'bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300'
                                  : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {ROLE_LABELS[r] || r}
                            </span>
                          ))}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {u.email}
                      </p>
                      {usedByOtherRow && (
                        <p className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 mt-0.5">
                          Sudah terpasang di baris: {assignedElsewhere.memberName}
                        </p>
                      )}
                    </div>

                    {isSelected && (
                      <Check className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
