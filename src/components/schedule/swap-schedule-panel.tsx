'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  X,
  Clock,
  ChevronDown,
  ChevronUp,
  Loader2,
  AlertTriangle,
  History,
  UserCheck,
} from 'lucide-react';
import type { MonthlyScheduleData, ScheduleMember, ShiftCodeMeta } from '@/lib/schedule/types';
import {
  doShiftsConflictOnSameDay,
  getShiftMeta,
  getSplitShiftMetas,
} from '@/lib/schedule/types';
import type { ScheduleSwapRequest } from '@/lib/schedule/attendance-lock';
import { showConfirm, showToast } from '@/lib/swal';

interface MemberOption {
  section: 'magang' | 'freelance';
  member: ScheduleMember;
}

interface SwapSchedulePanelProps {
  selectedMonth: string;
  todayStr: string;
  data: MonthlyScheduleData;
  shiftLegend: ShiftCodeMeta[];
  canEdit: boolean;
  currentUserId: string;
  userName: string;
  swaps: ScheduleSwapRequest[];
  swapsLoading: boolean;
  panelOpen: boolean;
  onTogglePanel: () => void;
  modalOpen: boolean;
  onCloseModal: () => void;
  initialSwapDate?: string;
  initialSwapShift?: string;
  initialSwapJob?: string;
  initialSwapMode?: 'direct' | 'replace' | 'open';
  onSwapsUpdated: (
    nextSwaps: ScheduleSwapRequest[],
    updatedSchedules?: MonthlyScheduleData[]
  ) => void;
}

function formatShortDateID(dateStr: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

function matchMemberForUser(
  members: MemberOption[],
  currentUserId: string,
  userName: string
): MemberOption | null {
  if (currentUserId) {
    const byId = members.find((opt) => opt.member.userId === currentUserId);
    if (byId) return byId;
  }

  const fullLower = userName.trim().toLowerCase();
  if (!fullLower) return null;
  const words = fullLower.split(/\s+/);

  let best: { score: number; opt: MemberOption } | null = null;
  for (const opt of members) {
    const clean = opt.member.name.trim().toLowerCase();
    if (!clean) continue;
    let score = 0;
    if (fullLower === clean) score = 100;
    else if (words.includes(clean)) score = 85;
    else if (clean.length >= 3 && words.some((w) => w.startsWith(clean) || clean.startsWith(w))) {
      score = 70;
    } else if (clean.length >= 4 && fullLower.includes(clean)) {
      score = 50;
    }
    if (score > (best?.score ?? 0)) {
      best = { score, opt };
    }
  }
  return best?.opt ?? null;
}

function matchesShiftAndJob(code: string, swapShift?: string, swapJob?: string): boolean {
  const upper = code.trim().toUpperCase();
  if (!upper || upper === 'L') return false;

  if (swapJob === 'marketer' && !upper.startsWith('M')) return false;
  if (swapJob === 'qontak' && !upper.startsWith('Q')) return false;
  if (swapJob === 'tiket' && !upper.startsWith('T')) return false;

  if (swapShift === 'pagi') {
    return upper.endsWith('1') || upper.includes('1-2') || upper.includes('1&2');
  }
  if (swapShift === 'malam') {
    return upper.endsWith('2') || upper.includes('1-2') || upper.includes('1&2');
  }
  return true;
}

export function SwapSchedulePanel({
  selectedMonth,
  todayStr,
  data,
  shiftLegend,
  canEdit,
  currentUserId,
  userName,
  swaps,
  swapsLoading,
  panelOpen,
  onTogglePanel,
  modalOpen,
  onCloseModal,
  initialSwapDate,
  initialSwapShift,
  initialSwapJob,
  initialSwapMode,
  onSwapsUpdated,
}: SwapSchedulePanelProps) {
  const allMembers: MemberOption[] = useMemo(
    () => [
      ...data.magangRows.map((member) => ({ section: 'magang' as const, member })),
      ...data.freelanceRows.map((member) => ({ section: 'freelance' as const, member })),
    ],
    [data.magangRows, data.freelanceRows]
  );

  const matchedSelf = useMemo(
    () => matchMemberForUser(allMembers, currentUserId, userName),
    [allMembers, currentUserId, userName]
  );

  const defaultDate = useMemo(() => {
    if (initialSwapDate && /^\d{4}-\d{2}-\d{2}$/.test(initialSwapDate)) {
      return initialSwapDate;
    }
    if (todayStr.startsWith(selectedMonth)) return todayStr;
    return `${selectedMonth}-01`;
  }, [initialSwapDate, todayStr, selectedMonth]);

  const [swapMode, setSwapMode] = useState<'direct' | 'replace' | 'open'>(
    initialSwapMode || 'direct'
  );
  const [replaceDirection, setReplaceDirection] = useState<'take_over' | 'give_away'>(
    'take_over'
  );
  const [requesterKey, setRequesterKey] = useState('');
  const [requesterDate, setRequesterDate] = useState(defaultDate);
  const [targetKey, setTargetKey] = useState('');
  const [targetDate, setTargetDate] = useState(defaultDate);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  // Sinkronkan pilihan default saat modal dibuka
  useEffect(() => {
    if (!modalOpen) return;
    setSubmitError(null);
    setRequesterDate(defaultDate);
    setTargetDate(defaultDate);

    const nextMode: 'direct' | 'replace' | 'open' = initialSwapMode || 'direct';
    setSwapMode(nextMode);

    const selfKey = matchedSelf
      ? `${matchedSelf.section}::${matchedSelf.member.id}`
      : allMembers[0]
      ? `${allMembers[0].section}::${allMembers[0].member.id}`
      : '';

    let matchedSlotOwner: MemberOption | undefined;
    if (initialSwapDate) {
      matchedSlotOwner = allMembers.find((opt) => {
        if (`${opt.section}::${opt.member.id}` === selfKey) return false;
        const code = String(opt.member.cells?.[initialSwapDate] || '');
        return matchesShiftAndJob(code, initialSwapShift, initialSwapJob);
      });
    }
    const fallbackOther = allMembers.find(
      (opt) => `${opt.section}::${opt.member.id}` !== selfKey
    );
    const otherKey = matchedSlotOwner
      ? `${matchedSlotOwner.section}::${matchedSlotOwner.member.id}`
      : fallbackOther
      ? `${fallbackOther.section}::${fallbackOther.member.id}`
      : '';

    if (nextMode === 'replace') {
      const selfHasShiftOnDate = Boolean(
        matchedSelf &&
          String(matchedSelf.member.cells?.[defaultDate] || 'L')
            .trim()
            .toUpperCase() !== 'L'
      );
      const shouldTakeOver = Boolean(matchedSlotOwner) || !selfHasShiftOnDate;
      if (shouldTakeOver && otherKey) {
        setReplaceDirection('take_over');
        setRequesterKey(otherKey);
        setTargetKey(selfKey);
      } else {
        setReplaceDirection('give_away');
        setRequesterKey(selfKey);
        setTargetKey(otherKey);
      }
      return;
    }

    setReplaceDirection('take_over');
    setRequesterKey(selfKey);
    setTargetKey(otherKey);
  }, [
    modalOpen,
    defaultDate,
    matchedSelf,
    allMembers,
    initialSwapDate,
    initialSwapShift,
    initialSwapJob,
    initialSwapMode,
  ]);

  const handleSelectSwapMode = (nextMode: 'direct' | 'replace' | 'open') => {
    setSubmitError(null);
    setSwapMode(nextMode);
    if (!matchedSelf) return;

    const selfKey = `${matchedSelf.section}::${matchedSelf.member.id}`;
    const otherScheduled =
      allMembers.find((opt) => {
        const k = `${opt.section}::${opt.member.id}`;
        if (k === selfKey) return false;
        const c = String(opt.member.cells?.[requesterDate] || '').trim().toUpperCase();
        return Boolean(c) && c !== 'L';
      }) || allMembers.find((opt) => `${opt.section}::${opt.member.id}` !== selfKey);
    const otherKey = otherScheduled
      ? `${otherScheduled.section}::${otherScheduled.member.id}`
      : '';

    if (nextMode === 'replace') {
      if (replaceDirection === 'take_over') {
        if (requesterKey === selfKey && otherKey) setRequesterKey(otherKey);
        setTargetKey(selfKey);
      } else {
        setRequesterKey(selfKey);
        if (targetKey === selfKey && otherKey) setTargetKey(otherKey);
      }
      return;
    }

    if (!canEdit) {
      setRequesterKey(selfKey);
      if (targetKey === selfKey && otherKey) setTargetKey(otherKey);
    }
  };

  const handleSelectReplaceDirection = (dir: 'take_over' | 'give_away') => {
    setReplaceDirection(dir);
    if (!matchedSelf) {
      const prevReq = requesterKey;
      setRequesterKey(targetKey);
      setTargetKey(prevReq);
      return;
    }
    const selfKey = `${matchedSelf.section}::${matchedSelf.member.id}`;
    const fallbackOther =
      allMembers.find((opt) => {
        const k = `${opt.section}::${opt.member.id}`;
        if (k === selfKey) return false;
        if (dir === 'take_over') {
          const c = String(opt.member.cells?.[requesterDate] || '').trim().toUpperCase();
          return Boolean(c) && c !== 'L';
        }
        return true;
      }) || allMembers.find((opt) => `${opt.section}::${opt.member.id}` !== selfKey);
    const otherKey = fallbackOther
      ? `${fallbackOther.section}::${fallbackOther.member.id}`
      : '';

    if (dir === 'take_over') {
      const currentOther =
        requesterKey && requesterKey !== selfKey
          ? requesterKey
          : targetKey && targetKey !== selfKey
          ? targetKey
          : otherKey;
      setRequesterKey(currentOther);
      setTargetKey(selfKey);
    } else {
      const currentOther =
        targetKey && targetKey !== selfKey
          ? targetKey
          : requesterKey && requesterKey !== selfKey
          ? requesterKey
          : otherKey;
      setRequesterKey(selfKey);
      setTargetKey(currentOther);
    }
  };

  const findOpt = (key: string) =>
    allMembers.find((opt) => `${opt.section}::${opt.member.id}` === key) ?? null;

  const reqOpt = findOpt(requesterKey);
  const tgtOpt = findOpt(targetKey);
  const reqCode =
    String(reqOpt?.member.cells?.[requesterDate] || '').trim().toUpperCase() || 'L';
  const tgtDateEffective = swapMode === 'replace' ? requesterDate : targetDate;
  const tgtCode =
    String(tgtOpt?.member.cells?.[tgtDateEffective] || '').trim().toUpperCase() || 'L';

  // Cek potensi konflik shift jika disetujui (untuk info saja)
  const potentialConflictWarning = useMemo(() => {
    if (swapMode === 'open' || !reqOpt || !tgtOpt) return null;
    const issues: string[] = [];

    if (swapMode === 'replace') {
      if (tgtCode !== 'L') {
        issues.push(
          `${tgtOpt.member.name} saat ini tercatat "${tgtCode}" di ${requesterDate}`
        );
      }
      if (reqCode !== 'L') {
        const clash = allMembers.find(
          (m) =>
            m.member.id !== tgtOpt.member.id &&
            m.member.id !== reqOpt.member.id &&
            doShiftsConflictOnSameDay(
              String(m.member.cells?.[requesterDate] || ''),
              reqCode,
              shiftLegend
            )
        );
        if (clash) {
          issues.push(
            `${tgtOpt.member.name} akan mengambil "${reqCode}" di ${requesterDate} (sama dengan ${clash.member.name})`
          );
        }
      }
      return issues.length > 0 ? issues.join(' • ') : null;
    }

    if (tgtCode !== 'L') {
      const clash = allMembers.find(
        (m) =>
          m.member.id !== reqOpt.member.id &&
          !(m.member.id === tgtOpt.member.id && targetDate === requesterDate) &&
          doShiftsConflictOnSameDay(
            String(m.member.cells?.[requesterDate] || ''),
            tgtCode,
            shiftLegend
          )
      );
      if (clash) {
        issues.push(
          `${reqOpt.member.name} akan mengambil "${tgtCode}" di ${requesterDate} (sama dengan ${clash.member.name})`
        );
      }
    }
    if (reqCode !== 'L') {
      const clash = allMembers.find(
        (m) =>
          m.member.id !== tgtOpt.member.id &&
          !(m.member.id === reqOpt.member.id && requesterDate === targetDate) &&
          doShiftsConflictOnSameDay(
            String(m.member.cells?.[targetDate] || ''),
            reqCode,
            shiftLegend
          )
      );
      if (clash) {
        issues.push(
          `${tgtOpt.member.name} akan mengambil "${reqCode}" di ${targetDate} (sama dengan ${clash.member.name})`
        );
      }
    }
    return issues.length > 0 ? issues.join(' • ') : null;
  }, [
    swapMode,
    reqOpt,
    tgtOpt,
    reqCode,
    tgtCode,
    requesterDate,
    targetDate,
    allMembers,
    shiftLegend,
  ]);

  const handleSubmitSwap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqOpt || (swapMode !== 'open' && !tgtOpt)) {
      setSubmitError(
        swapMode === 'open'
          ? 'Pilih jadwal Anda yang akan dilepas terlebih dahulu.'
          : swapMode === 'replace'
          ? 'Pilih petugas yang digantikan dan petugas pengganti terlebih dahulu.'
          : 'Pilih petugas asal dan petugas tujuan terlebih dahulu.'
      );
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const payload =
        swapMode === 'open'
          ? {
              mode: 'open',
              requesterSection: reqOpt.section,
              requesterMemberId: reqOpt.member.id,
              requesterMemberName: reqOpt.member.name,
              requesterDate,
              reason,
            }
          : swapMode === 'replace'
          ? {
              mode: 'replace',
              requesterSection: reqOpt.section,
              requesterMemberId: reqOpt.member.id,
              requesterMemberName: reqOpt.member.name,
              requesterDate,
              targetSection: tgtOpt!.section,
              targetMemberId: tgtOpt!.member.id,
              targetMemberName: tgtOpt!.member.name,
              targetDate: requesterDate,
              reason,
            }
          : {
              mode: 'direct',
              requesterSection: reqOpt.section,
              requesterMemberId: reqOpt.member.id,
              requesterMemberName: reqOpt.member.name,
              requesterDate,
              targetSection: tgtOpt!.section,
              targetMemberId: tgtOpt!.member.id,
              targetMemberName: tgtOpt!.member.name,
              targetDate,
              reason,
            };

      const res = await fetch('/api/schedule/swaps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitError(json.error || 'Gagal mengajukan perubahan jadwal.');
        return;
      }

      onSwapsUpdated(json.swaps || swaps);
      setReason('');
      onCloseModal();
      showToast(
        swapMode === 'open'
          ? 'Shift terbuka dipublikasikan! Rekan piket lain kini dapat mengambil shift ini.'
          : swapMode === 'replace'
          ? 'Pengajuan ganti petugas terkirim & menunggu persetujuan Admin.'
          : 'Pengajuan tukar jadwal terkirim & menunggu persetujuan Admin.',
        'success'
      );
    } catch {
      setSubmitError('Gagal terhubung ke server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReviewSwap = async (
    swap: ScheduleSwapRequest,
    action: 'approve' | 'reject' | 'cancel' | 'claim_open'
  ) => {
    const isOneWayReplace = swap.mode === 'replace' || swap.mode === 'open';
    if (action === 'approve') {
      const ok = await showConfirm(
        isOneWayReplace ? 'Setujui Ganti Petugas?' : 'Setujui Tukar Jadwal?',
        isOneWayReplace
          ? `Shift ${swap.requesterMemberName} (${swap.requesterCode} pd ${swap.requesterDate}) akan dipindahkan ke ${swap.targetMemberName}, dan ${swap.requesterMemberName} otomatis menjadi L (Libur).`
          : `Jadwal ${swap.requesterMemberName} (${swap.requesterCode} pd ${swap.requesterDate}) akan ditukar otomatis dengan ${swap.targetMemberName} (${swap.targetCode} pd ${swap.targetDate}).`,
        isOneWayReplace ? 'Ya, Setujui & Gantikan' : 'Ya, Setujui & Tukar'
      );
      if (!ok) return;
    } else if (action === 'claim_open') {
      const ok = await showConfirm(
        'Bersedia Menggantikan Shift Ini?',
        `Anda akan tercatat sebagai pengganti ${swap.requesterMemberName} (${swap.requesterCode} pd ${swap.requesterDate}) dan menunggu persetujuan Admin.`,
        'Ya, Ambil Shift'
      );
      if (!ok) return;
    } else if (action === 'reject') {
      const ok = await showConfirm(
        'Tolak Pengajuan Tukar Jadwal?',
        `Pengajuan dari ${swap.requesterMemberName} akan ditolak.`,
        'Ya, Tolak'
      );
      if (!ok) return;
    } else {
      const ok = await showConfirm(
        'Batalkan Pengajuan?',
        'Pengajuan tukar jadwal ini akan dibatalkan.',
        'Ya, Batalkan'
      );
      if (!ok) return;
    }

    setProcessingId(swap.id);
    try {
      const res = await fetch('/api/schedule/swaps', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: swap.id, action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(json.error || 'Gagal memproses pengajuan.', 'error');
        return;
      }

      onSwapsUpdated(json.swaps || swaps, json.updatedSchedules || []);
      showToast(
        action === 'approve'
          ? 'Tukar jadwal disetujui! Jadwal & kunci Absen Piket langsung diperbarui.'
          : action === 'claim_open'
          ? 'Berhasil mengambil shift terbuka! Menunggu persetujuan Admin.'
          : action === 'reject'
          ? 'Pengajuan tukar jadwal ditolak.'
          : 'Pengajuan tukar jadwal dibatalkan.',
        'success'
      );
    } catch {
      showToast('Gagal memproses pengajuan.', 'error');
    } finally {
      setProcessingId(null);
    }
  };

  const activeSwaps = swaps.filter((s) => s.status === 'open' || s.status === 'pending');
  const pendingSwaps = swaps.filter((s) => s.status === 'pending');
  const openSwaps = swaps.filter((s) => s.status === 'open');
  const historySwaps = swaps.filter((s) => s.status !== 'pending' && s.status !== 'open');

  const renderCodeBadge = (code: string) => {
    const clean = code.trim().toUpperCase() || 'L';
    const metas = getSplitShiftMetas(clean, shiftLegend);
    if (metas.length >= 2) {
      const [m1, m2] = metas;
      return (
        <span
          className="relative inline-flex items-center justify-center w-12 h-7 rounded-md shadow-2xs overflow-hidden shrink-0"
          style={{
            backgroundImage: `linear-gradient(to bottom right, ${m1.bgColor} 48.5%, rgba(255,255,255,0.65) 49.3%, rgba(255,255,255,0.65) 50.7%, ${m2.bgColor} 51.5%)`,
          }}
          title={`${m1.code} + ${m2.code}`}
        >
          <span
            style={{ color: m1.textColor }}
            className="absolute top-[2px] left-[3px] text-[9px] font-extrabold leading-none"
          >
            {m1.code}
          </span>
          <span
            style={{ color: m2.textColor }}
            className="absolute bottom-[2px] right-[3px] text-[9px] font-extrabold leading-none"
          >
            {m2.code}
          </span>
        </span>
      );
    }
    const meta = metas[0] || getShiftMeta(clean, shiftLegend);
    return (
      <span
        className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-extrabold shadow-2xs"
        style={{
          backgroundColor: meta?.bgColor || '#475569',
          color: meta?.textColor || '#FFFFFF',
        }}
      >
        {clean}
      </span>
    );
  };

  const statusBadge = (status: ScheduleSwapRequest['status']) => {
    if (status === 'open') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800">
          <Clock className="w-3 h-3" /> Mencari Pengganti
        </span>
      );
    }
    if (status === 'pending') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
          <Clock className="w-3 h-3" /> Menunggu Admin
        </span>
      );
    }
    if (status === 'approved') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
          <Check className="w-3 h-3" /> Disetujui
        </span>
      );
    }
    if (status === 'rejected') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
          <X className="w-3 h-3" /> Ditolak
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
        Dibatalkan
      </span>
    );
  };

  return (
    <>
      {/* Panel Pengajuan & Persetujuan Tukar Jadwal */}
      {panelOpen && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-800">
                <ArrowLeftRight className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <span>Pengajuan Tukar &amp; Lepas Jadwal</span>
                  {openSwaps.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-600 text-white">
                      {openSwaps.length} Terbuka
                    </span>
                  )}
                  {pendingSwaps.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500 text-white">
                      {pendingSwaps.length} Menunggu Admin
                    </span>
                  )}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {canEdit
                    ? 'Setujui atau tolak pengajuan tukar jadwal. Jadwal & kunci Absen Piket otomatis berubah saat disetujui.'
                    : 'Pantau status pengajuan tukar jadwal Anda. Perubahan aktif setelah disetujui Admin/Owner.'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {historySwaps.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHistory((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition cursor-pointer"
                >
                  <History className="w-3.5 h-3.5" />
                  <span>Riwayat ({historySwaps.length})</span>
                  {showHistory ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={onTogglePanel}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                title="Tutup panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {swapsLoading ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Memuat pengajuan tukar jadwal...</span>
            </div>
          ) : activeSwaps.length === 0 ? (
            <div className="py-5 text-center text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
              Belum ada shift terbuka maupun pengajuan tukar jadwal yang menunggu persetujuan.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {activeSwaps.map((swap) => {
                const isBusy = processingId === swap.id;
                const isRequester =
                  swap.requesterUserId === currentUserId ||
                  (matchedSelf && matchedSelf.member.id === swap.requesterMemberId);
                const canCancel = isRequester || canEdit;
                const isOpenShift = swap.status === 'open';
                const isReplaceSwap = swap.mode === 'replace' || swap.mode === 'open';
                return (
                  <div
                    key={swap.id}
                    className={`rounded-2xl border p-3.5 space-y-2.5 ${
                      isOpenShift
                        ? 'border-sky-200/80 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20'
                        : isReplaceSwap
                        ? 'border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/30 dark:bg-emerald-950/20'
                        : 'border-amber-200/80 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-xs font-extrabold text-slate-900 dark:text-white">
                            Pemohon: {swap.requesterName}
                          </p>
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                              swap.mode === 'replace'
                                ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300'
                                : swap.mode === 'open'
                                ? 'bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300'
                                : 'bg-blue-100 dark:bg-blue-900/60 text-blue-700 dark:text-blue-300'
                            }`}
                          >
                            {swap.mode === 'replace'
                              ? 'Ganti Petugas'
                              : swap.mode === 'open'
                              ? 'Lepas Shift'
                              : 'Tukar Jadwal'}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          Diajukan {new Date(swap.createdAt).toLocaleString('id-ID')}
                        </p>
                      </div>
                      {statusBadge(swap.status)}
                    </div>

                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 bg-white dark:bg-slate-900 rounded-xl p-2.5 border border-slate-200/80 dark:border-slate-800 text-xs">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 dark:text-white truncate">
                          {swap.requesterMemberName}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                          {formatShortDateID(swap.requesterDate)}
                          {isReplaceSwap ? ' → L (Libur)' : ''}
                        </p>
                        <div className="mt-1">{renderCodeBadge(swap.requesterCode)}</div>
                      </div>

                      {isReplaceSwap ? (
                        <ArrowRight className="w-4 h-4 text-emerald-500 shrink-0" />
                      ) : (
                        <ArrowLeftRight className="w-4 h-4 text-amber-500 shrink-0" />
                      )}

                      <div className="min-w-0 text-right">
                        {isOpenShift ? (
                          <>
                            <p className="font-bold text-sky-700 dark:text-sky-300 truncate">
                              Terbuka untuk Rekan
                            </p>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {formatShortDateID(swap.requesterDate)}
                            </p>
                            <div className="mt-1 flex justify-end">
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300">
                                Belum Ada Pengganti
                              </span>
                            </div>
                          </>
                        ) : (
                          <>
                            <p className="font-bold text-slate-900 dark:text-white truncate">
                              {swap.targetMemberName}
                            </p>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {formatShortDateID(swap.targetDate)}
                            </p>
                            <div className="mt-1 flex justify-end">
                              {isReplaceSwap ? (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300">
                                  Pengganti ({swap.requesterCode})
                                </span>
                              ) : (
                                renderCodeBadge(swap.targetCode)
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {swap.reason && (
                      <p className="text-[11px] text-slate-700 dark:text-slate-300 bg-white/80 dark:bg-slate-900/60 rounded-lg px-2.5 py-1.5 border border-slate-200/60 dark:border-slate-800">
                        <strong>Alasan:</strong> {swap.reason}
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
                      {isOpenShift && !isRequester && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleReviewSwap(swap, 'claim_open')}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-[11px] font-bold text-white bg-sky-600 hover:bg-sky-700 shadow-2xs disabled:opacity-50 cursor-pointer"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <UserCheck className="w-3.5 h-3.5" />
                          )}
                          <span>Saya Bersedia Gantikan</span>
                        </button>
                      )}
                      {canCancel && (isOpenShift || !canEdit) && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleReviewSwap(swap, 'cancel')}
                          className="px-3 py-1.5 rounded-xl text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                        >
                          Batalkan
                        </button>
                      )}
                      {canEdit && !isOpenShift && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleReviewSwap(swap, 'reject')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-bold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50 disabled:opacity-50 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Tolak</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleReviewSwap(swap, 'approve')}
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 shadow-2xs disabled:opacity-50 cursor-pointer"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {isReplaceSwap ? 'Setujui & Gantikan' : 'Setujui & Tukar'}
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {showHistory && historySwaps.length > 0 && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Riwayat Persetujuan Terbaru
              </p>
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {historySwaps.slice(0, 12).map((swap) => (
                  <div
                    key={swap.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800 px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      {statusBadge(swap.status)}
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        {swap.requesterMemberName}
                      </span>
                      <span className="text-slate-500">({swap.requesterDate})</span>
                      {renderCodeBadge(swap.requesterCode)}
                      {swap.mode === 'replace' || swap.mode === 'open' ? (
                        <ArrowRight className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <ArrowLeftRight className="w-3 h-3 text-slate-400" />
                      )}
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        {swap.targetMemberName}
                      </span>
                      <span className="text-slate-500">({swap.targetDate})</span>
                      {swap.mode === 'replace' || swap.mode === 'open' ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300">
                          Pengganti
                        </span>
                      ) : (
                        renderCodeBadge(swap.targetCode)
                      )}
                    </div>
                    {swap.reviewedByName && (
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                        <UserCheck className="w-3 h-3" />
                        {swap.reviewedByName}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal Ajukan Tukar Jadwal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4"
          onClick={onCloseModal}
        >
          <form
            onSubmit={handleSubmitSwap}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400">
                  <ArrowLeftRight className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Ajukan Tukar / Ganti Jadwal Piket
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Pilih Ganti Petugas (ambil alih shift), Tukar Jadwal, atau Lepas Shift. Menunggu persetujuan Admin.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onCloseModal}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              {submitError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              {/* Pilihan Mode: Ganti Petugas vs Tukar Jadwal vs Lepas Shift */}
              <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => handleSelectSwapMode('replace')}
                  className={`py-2 px-2 rounded-xl text-[11px] sm:text-xs font-bold transition cursor-pointer ${
                    swapMode === 'replace'
                      ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Ganti Petugas
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectSwapMode('direct')}
                  className={`py-2 px-2 rounded-xl text-[11px] sm:text-xs font-bold transition cursor-pointer ${
                    swapMode === 'direct'
                      ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Tukar Jadwal
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectSwapMode('open')}
                  className={`py-2 px-2 rounded-xl text-[11px] sm:text-xs font-bold transition cursor-pointer ${
                    swapMode === 'open'
                      ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Lepas Shift
                </button>
              </div>

              {swapMode === 'replace' && (
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/70">
                  <button
                    type="button"
                    onClick={() => handleSelectReplaceDirection('take_over')}
                    className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                      replaceDirection === 'take_over'
                        ? 'bg-emerald-600 text-white shadow-2xs'
                        : 'text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40'
                    }`}
                  >
                    Saya Gantikan Rekan
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectReplaceDirection('give_away')}
                    className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                      replaceDirection === 'give_away'
                        ? 'bg-emerald-600 text-white shadow-2xs'
                        : 'text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40'
                    }`}
                  >
                    Minta Digantikan
                  </button>
                </div>
              )}

              {/* Sisi Asal / Pemohon atau Petugas yang Digantikan */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                    {swapMode === 'replace'
                      ? '1. Petugas yang Digantikan (Jadi L)'
                      : '1. Jadwal Anda (Asal)'}
                  </span>
                  {renderCodeBadge(reqCode)}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Nama di Jadwal
                    </label>
                    <select
                      value={requesterKey}
                      onChange={(e) => setRequesterKey(e.target.value)}
                      disabled={
                        !canEdit &&
                        Boolean(matchedSelf) &&
                        (swapMode !== 'replace' || replaceDirection === 'give_away')
                      }
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-75"
                    >
                      {allMembers.map((opt) => {
                        const k = `${opt.section}::${opt.member.id}`;
                        const codeAtDate =
                          String(opt.member.cells?.[requesterDate] || '').trim().toUpperCase() ||
                          'L';
                        return (
                          <option key={k} value={k}>
                            {opt.member.name}
                            {swapMode === 'replace' ? ` [${codeAtDate}]` : ''} (
                            {opt.section === 'magang' ? 'Magang' : 'Freelance'})
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      {swapMode === 'replace' ? 'Tanggal Shift' : 'Tanggal Asal'}
                    </label>
                    <input
                      type="date"
                      value={requesterDate}
                      onChange={(e) => setRequesterDate(e.target.value)}
                      required
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              </div>

              {/* Sisi Tujuan / Pengganti */}
              {swapMode === 'direct' ? (
                <>
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                        2. Ditukar Dengan (Tujuan)
                      </span>
                      {renderCodeBadge(tgtCode)}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          Rekan Piket Tujuan
                        </label>
                        <select
                          value={targetKey}
                          onChange={(e) => setTargetKey(e.target.value)}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white"
                        >
                          {allMembers.map((opt) => {
                            const k = `${opt.section}::${opt.member.id}`;
                            const codeAtDate =
                              String(opt.member.cells?.[targetDate] || '').trim().toUpperCase() ||
                              'L';
                            return (
                              <option key={k} value={k}>
                                {opt.member.name} [{codeAtDate}] (
                                {opt.section === 'magang' ? 'Magang' : 'Freelance'})
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          Tanggal Tujuan
                        </label>
                        <input
                          type="date"
                          value={targetDate}
                          onChange={(e) => setTargetDate(e.target.value)}
                          required
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                  </div>

                  {potentialConflictWarning && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
                      <span>
                        <strong>Catatan Bentrok:</strong> {potentialConflictWarning}
                      </span>
                    </div>
                  )}
                </>
              ) : swapMode === 'replace' ? (
                <>
                  <div className="rounded-2xl border border-emerald-200/80 dark:border-emerald-800/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                        2. Petugas Pengganti (Masuk Shift)
                      </span>
                      {renderCodeBadge(tgtCode)}
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Nama Petugas Pengganti
                      </label>
                      <select
                        value={targetKey}
                        onChange={(e) => setTargetKey(e.target.value)}
                        disabled={
                          !canEdit &&
                          Boolean(matchedSelf) &&
                          replaceDirection === 'take_over'
                        }
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-75"
                      >
                        {allMembers.map((opt) => {
                          const k = `${opt.section}::${opt.member.id}`;
                          const codeAtDate =
                            String(opt.member.cells?.[requesterDate] || '').trim().toUpperCase() ||
                            'L';
                          return (
                            <option key={k} value={k}>
                              {opt.member.name} [{codeAtDate}] (
                              {opt.section === 'magang' ? 'Magang' : 'Freelance'})
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <p className="text-[11px] text-emerald-800 dark:text-emerald-300 leading-relaxed">
                      Jika disetujui Admin, shift <strong>{reqCode}</strong> tgl{' '}
                      <strong>{formatShortDateID(requesterDate)}</strong> berpindah ke{' '}
                      <strong>{tgtOpt?.member.name || 'pengganti'}</strong>, dan{' '}
                      <strong>{reqOpt?.member.name || 'petugas asal'}</strong> otomatis{' '}
                      <strong>L (Libur)</strong> tanpa tukar hari lain.
                    </p>
                  </div>

                  {potentialConflictWarning && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
                      <span>
                        <strong>Catatan Bentrok:</strong> {potentialConflictWarning}
                      </span>
                    </div>
                  )}
                </>
              ) : (
                <div className="p-3.5 rounded-2xl border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30 text-xs text-sky-900 dark:text-sky-200 space-y-1">
                  <p className="font-bold">Mode Lepas Shift Terbuka</p>
                  <p className="text-[11px] text-sky-800 dark:text-sky-300 leading-relaxed">
                    Shift Anda pada tanggal <strong>{formatShortDateID(requesterDate)}</strong> ({reqCode}) akan muncul di papan <strong>Cari Pengganti</strong> agar rekan lain bisa mengambilnya secara sukarela sebelum disetujui Admin.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Alasan Perubahan Jadwal (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Contoh: Ada kegiatan kampus / izin keluarga, sudah koordinasi dengan rekan."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 bg-slate-50/70 dark:bg-slate-900/70">
              <button
                type="button"
                onClick={onCloseModal}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Kirim Pengajuan</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
