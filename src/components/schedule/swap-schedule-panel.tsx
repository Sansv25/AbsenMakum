'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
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
import { doShiftsConflictOnSameDay, getShiftMeta } from '@/lib/schedule/types';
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

  const [swapMode, setSwapMode] = useState<'direct' | 'open'>('direct');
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

    const selfKey = matchedSelf
      ? `${matchedSelf.section}::${matchedSelf.member.id}`
      : allMembers[0]
      ? `${allMembers[0].section}::${allMembers[0].member.id}`
      : '';
    setRequesterKey(selfKey);

    let defaultTarget: MemberOption | undefined;
    if (initialSwapDate) {
      defaultTarget = allMembers.find((opt) => {
        if (`${opt.section}::${opt.member.id}` === selfKey) return false;
        const code = String(opt.member.cells?.[initialSwapDate] || '');
        return matchesShiftAndJob(code, initialSwapShift, initialSwapJob);
      });
    }
    if (!defaultTarget) {
      defaultTarget = allMembers.find(
        (opt) => `${opt.section}::${opt.member.id}` !== selfKey
      );
    }
    setTargetKey(
      defaultTarget ? `${defaultTarget.section}::${defaultTarget.member.id}` : ''
    );
  }, [modalOpen, defaultDate, matchedSelf, allMembers, initialSwapDate, initialSwapShift, initialSwapJob]);

  const findOpt = (key: string) =>
    allMembers.find((opt) => `${opt.section}::${opt.member.id}` === key) ?? null;

  const reqOpt = findOpt(requesterKey);
  const tgtOpt = findOpt(targetKey);
  const reqCode =
    String(reqOpt?.member.cells?.[requesterDate] || '').trim().toUpperCase() || 'L';
  const tgtCode =
    String(tgtOpt?.member.cells?.[targetDate] || '').trim().toUpperCase() || 'L';

  // Cek potensi konflik shift jika disetujui di hari yang sama (untuk info saja)
  const potentialConflictWarning = useMemo(() => {
    if (!reqOpt || !tgtOpt) return null;
    const issues: string[] = [];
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
  }, [reqOpt, tgtOpt, reqCode, tgtCode, requesterDate, targetDate, allMembers, shiftLegend]);

  const handleSubmitSwap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqOpt || (swapMode === 'direct' && !tgtOpt)) {
      setSubmitError(
        swapMode === 'open'
          ? 'Pilih jadwal Anda yang akan dilepas terlebih dahulu.'
          : 'Pilih petugas asal dan petugas tujuan terlebih dahulu.'
      );
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch('/api/schedule/swaps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          swapMode === 'open'
            ? {
                mode: 'open',
                requesterSection: reqOpt.section,
                requesterMemberId: reqOpt.member.id,
                requesterMemberName: reqOpt.member.name,
                requesterDate,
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
              }
        ),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitError(json.error || 'Gagal mengajukan tukar jadwal.');
        return;
      }

      onSwapsUpdated(json.swaps || swaps);
      setReason('');
      onCloseModal();
      showToast(
        swapMode === 'open'
          ? 'Shift terbuka dipublikasikan! Rekan piket lain kini dapat mengambil shift ini.'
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
    if (action === 'approve') {
      const ok = await showConfirm(
        'Setujui Tukar Jadwal?',
        `Jadwal ${swap.requesterMemberName} (${swap.requesterCode} pd ${swap.requesterDate}) akan ditukar otomatis dengan ${swap.targetMemberName} (${swap.targetCode} pd ${swap.targetDate}).`,
        'Ya, Setujui & Tukar'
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
    const meta = getShiftMeta(clean, shiftLegend);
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
                return (
                  <div
                    key={swap.id}
                    className={`rounded-2xl border p-3.5 space-y-2.5 ${
                      isOpenShift
                        ? 'border-sky-200/80 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20'
                        : 'border-amber-200/80 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-extrabold text-slate-900 dark:text-white">
                          Pemohon: {swap.requesterName}
                        </p>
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
                        </p>
                        <div className="mt-1">{renderCodeBadge(swap.requesterCode)}</div>
                      </div>

                      <ArrowLeftRight className="w-4 h-4 text-amber-500 shrink-0" />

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
                              {renderCodeBadge(swap.targetCode)}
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
                            <span>Setujui &amp; Tukar</span>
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
                      <ArrowLeftRight className="w-3 h-3 text-slate-400" />
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        {swap.targetMemberName}
                      </span>
                      <span className="text-slate-500">({swap.targetDate})</span>
                      {renderCodeBadge(swap.targetCode)}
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
                    Ajukan Tukar Jadwal Piket
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Bisa tukar shift di hari yang sama maupun beda tanggal. Menunggu persetujuan Admin.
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

              {/* Pilihan Mode: Tukar Langsung vs Lepas Shift Terbuka */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => setSwapMode('direct')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold transition cursor-pointer ${
                    swapMode === 'direct'
                      ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Tukar Langsung (1-on-1)
                </button>
                <button
                  type="button"
                  onClick={() => setSwapMode('open')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold transition cursor-pointer ${
                    swapMode === 'open'
                      ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Lepas Shift (Cari Pengganti)
                </button>
              </div>

              {/* Sisi Asal / Pemohon */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                    1. Jadwal Anda (Asal)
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
                      disabled={!canEdit && Boolean(matchedSelf)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-75"
                    >
                      {allMembers.map((opt) => {
                        const k = `${opt.section}::${opt.member.id}`;
                        return (
                          <option key={k} value={k}>
                            {opt.member.name} ({opt.section === 'magang' ? 'Magang' : 'Freelance'})
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      Tanggal Asal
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

              {/* Sisi Tujuan / Rekan (Hanya saat Tukar Langsung) */}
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
                  Alasan Tukar Jadwal (Opsional)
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
