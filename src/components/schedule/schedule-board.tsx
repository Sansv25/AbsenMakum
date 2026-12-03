'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  Upload,
  Plus,
  Trash2,
  Search,
  Lock,
  Unlock,
  Check,
  X,
  RotateCcw,
  Users,
  Briefcase,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import {
  MonthlyScheduleData,
  ScheduleMember,
  SHIFT_OPTIONS,
  buildScheduleColumns,
  formatMonthTitleID,
  getNextYearMonth,
  getPrevYearMonth,
  getScheduleSettingKey,
  getShiftMeta,
} from '@/lib/schedule/types';
import { createDefaultScheduleForMonth } from '@/lib/schedule/defaults';
import { showConfirm } from '@/lib/swal';

interface ScheduleBoardProps {
  initialMonth: string;
  todayStr: string;
  canEdit: boolean;
  userName: string;
}

interface ActiveCellTarget {
  section: 'magang' | 'freelance';
  memberId: string;
  memberName: string;
  dateStr: string;
  currentCode: string;
}

export function ScheduleBoard({
  initialMonth,
  todayStr,
  canEdit,
  userName,
}: ScheduleBoardProps) {
  const [selectedMonth, setSelectedMonth] = useState(initialMonth);
  const [data, setData] = useState<MonthlyScheduleData>(() =>
    createDefaultScheduleForMonth(initialMonth)
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & view controls
  const [editUnlocked, setEditUnlocked] = useState(canEdit);
  const [sectionFilter, setSectionFilter] = useState<'all' | 'magang' | 'freelance'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showPrevOverflow, setShowPrevOverflow] = useState(true);

  // Interactive cell picker modal
  const [activeCell, setActiveCell] = useState<ActiveCellTarget | null>(null);
  const [customCode, setCustomCode] = useState('');

  // Add member modal
  const [addTargetSection, setAddTargetSection] = useState<'magang' | 'freelance' | null>(null);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberRole, setNewMemberRole] = useState('');

  // Excel import/export state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importingExcel, setImportingExcel] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  const loadMonthSchedule = useCallback(async (ym: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const supabase = createClient();
      const key = getScheduleSettingKey(ym);
      const { data: row, error } = await supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', key)
        .maybeSingle();

      if (error) throw new Error(error.message);

      if (row?.value && typeof row.value === 'object') {
        const parsed = row.value as Partial<MonthlyScheduleData>;
        const fallback = createDefaultScheduleForMonth(ym);
        setData({
          month: ym,
          redDates: Array.isArray(parsed.redDates) ? parsed.redDates : fallback.redDates,
          magangRows: Array.isArray(parsed.magangRows) ? parsed.magangRows : fallback.magangRows,
          freelanceRows: Array.isArray(parsed.freelanceRows) ? parsed.freelanceRows : fallback.freelanceRows,
          updatedAt: parsed.updatedAt,
          updatedBy: parsed.updatedBy,
        });
      } else {
        setData(createDefaultScheduleForMonth(ym));
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat jadwal bulan ini');
      setData(createDefaultScheduleForMonth(ym));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMonthSchedule(selectedMonth);
  }, [selectedMonth, loadMonthSchedule]);

  // Realtime sync antar admin/petugas untuk bulan yang sedang dibuka
  useEffect(() => {
    const supabase = createClient();
    const key = getScheduleSettingKey(selectedMonth);
    const channel = supabase
      .channel(`schedule-sync-${selectedMonth}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'ticketing_settings', filter: `key=eq.${key}` },
        (payload) => {
          const val = (payload.new as { value?: MonthlyScheduleData } | null)?.value;
          if (val && typeof val === 'object') {
            setData((prev) => {
              if (val.updatedAt && val.updatedAt === prev.updatedAt) return prev;
              return {
                month: selectedMonth,
                redDates: Array.isArray(val.redDates) ? val.redDates : prev.redDates,
                magangRows: Array.isArray(val.magangRows) ? val.magangRows : prev.magangRows,
                freelanceRows: Array.isArray(val.freelanceRows) ? val.freelanceRows : prev.freelanceRows,
                updatedAt: val.updatedAt,
                updatedBy: val.updatedBy,
              };
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [selectedMonth]);

  const persistSchedule = useCallback(
    async (nextData: MonthlyScheduleData, noticeText = 'Tersimpan') => {
      setSaving(true);
      setErrorMsg(null);
      const nowIso = new Date().toISOString();
      const payload: MonthlyScheduleData = {
        ...nextData,
        updatedAt: nowIso,
        updatedBy: userName,
      };
      setData(payload);

      try {
        const supabase = createClient();
        const { error } = await supabase.from('ticketing_settings').upsert({
          key: getScheduleSettingKey(payload.month),
          value: payload,
          updated_at: nowIso,
        });
        if (error) throw new Error(error.message);
        setSaveNotice(noticeText);
        setTimeout(() => setSaveNotice(null), 2500);
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan perubahan jadwal');
      } finally {
        setSaving(false);
      }
    },
    [userName]
  );

  const columns = buildScheduleColumns(selectedMonth, data.redDates, showPrevOverflow);

  const handleSelectCellCode = async (rawCode: string) => {
    if (!activeCell || !editUnlocked) return;
    const code = rawCode.trim().toUpperCase();
    const updateRows = (rows: ScheduleMember[]) =>
      rows.map((row) => {
        if (row.id !== activeCell.memberId) return row;
        const nextCells = { ...row.cells };
        if (code) nextCells[activeCell.dateStr] = code;
        else delete nextCells[activeCell.dateStr];
        return { ...row, cells: nextCells };
      });

    const nextData: MonthlyScheduleData = {
      ...data,
      magangRows: activeCell.section === 'magang' ? updateRows(data.magangRows) : data.magangRows,
      freelanceRows:
        activeCell.section === 'freelance' ? updateRows(data.freelanceRows) : data.freelanceRows,
    };

    setActiveCell(null);
    setCustomCode('');
    await persistSchedule(
      nextData,
      code ? `${activeCell.memberName} (${activeCell.dateStr.slice(-2)}) -> ${code}` : 'Sel dikosongkan'
    );
  };

  const handleToggleRedDate = async (dateStr: string) => {
    if (!editUnlocked) return;
    const exists = data.redDates.includes(dateStr);
    const nextRed = exists
      ? data.redDates.filter((d) => d !== dateStr)
      : [...data.redDates, dateStr].sort();
    await persistSchedule(
      { ...data, redDates: nextRed },
      exists ? `Tanggal merah ${dateStr} dihapus` : `Tanggal ${dateStr} ditandai merah`
    );
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addTargetSection || !editUnlocked) return;
    const cleanName = newMemberName.trim();
    if (!cleanName) return;

    const newMember: ScheduleMember = {
      id: `${addTargetSection}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      roleOrArea:
        newMemberRole.trim() || (addTargetSection === 'freelance' ? 'Freelance' : 'Collection'),
      cells: {},
    };

    const nextData: MonthlyScheduleData = {
      ...data,
      magangRows:
        addTargetSection === 'magang' ? [...data.magangRows, newMember] : data.magangRows,
      freelanceRows:
        addTargetSection === 'freelance' ? [...data.freelanceRows, newMember] : data.freelanceRows,
    };

    setAddTargetSection(null);
    setNewMemberName('');
    setNewMemberRole('');
    await persistSchedule(nextData, `${cleanName} ditambahkan`);
  };

  const handleDeleteMember = async (section: 'magang' | 'freelance', member: ScheduleMember) => {
    if (!editUnlocked) return;
    const ok = await showConfirm(
      `Hapus ${member.name}?`,
      `Baris jadwal atas nama ${member.name} pada bulan ${formatMonthTitleID(selectedMonth)} akan dihapus.`,
      'Ya, Hapus',
      true
    );
    if (!ok) return;

    const nextData: MonthlyScheduleData = {
      ...data,
      magangRows:
        section === 'magang'
          ? data.magangRows.filter((r) => r.id !== member.id)
          : data.magangRows,
      freelanceRows:
        section === 'freelance'
          ? data.freelanceRows.filter((r) => r.id !== member.id)
          : data.freelanceRows,
    };
    await persistSchedule(nextData, `${member.name} dihapus`);
  };

  const handleResetMonthDefault = async () => {
    if (!editUnlocked) return;
    const ok = await showConfirm(
      `Reset jadwal ${formatMonthTitleID(selectedMonth)}?`,
      'Semua isian sel di bulan ini akan dikembalikan ke template bawaan.',
      'Ya, Reset',
      true
    );
    if (!ok) return;
    const fresh = createDefaultScheduleForMonth(selectedMonth);
    await persistSchedule(fresh, 'Jadwal direset ke bawaan');
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editUnlocked) return;

    setImportingExcel(true);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('month', selectedMonth);

      const res = await fetch('/api/schedule/import', {
        method: 'POST',
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengimpor file Excel');

      const imported = json.data as MonthlyScheduleData;
      const merged: MonthlyScheduleData = {
        month: selectedMonth,
        redDates: imported.redDates?.length ? imported.redDates : data.redDates,
        magangRows: imported.magangRows?.length ? imported.magangRows : data.magangRows,
        freelanceRows: imported.freelanceRows?.length ? imported.freelanceRows : data.freelanceRows,
      };

      await persistSchedule(
        merged,
        `Impor Excel sukses (${json.counts?.magang || 0} Magang, ${json.counts?.freelance || 0} Freelance)`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal membaca file Excel');
    } finally {
      setImportingExcel(false);
    }
  };

  const handleExportExcel = async () => {
    setExportingExcel(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/schedule/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'Gagal export Excel');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Schedule_${selectedMonth}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal download file Excel');
    } finally {
      setExportingExcel(false);
    }
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filterMembers = (rows: ScheduleMember[]) => {
    if (!normalizedQuery) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(normalizedQuery) ||
        r.roleOrArea.toLowerCase().includes(normalizedQuery)
    );
  };

  const filteredMagang = filterMembers(data.magangRows);
  const filteredFreelance = filterMembers(data.freelanceRows);

  const renderMatrixTable = (
    section: 'magang' | 'freelance',
    title: string,
    subtitle: string,
    rows: ScheduleMember[]
  ) => {
    const prevColsCount = columns.filter((c) => c.isPrevMonthOverflow).length;
    const currColsCount = columns.length - prevColsCount;

    return (
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
        {/* Table Section Banner */}
        <div className="px-5 py-3.5 bg-slate-900 dark:bg-slate-950 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-800">
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold tracking-tight flex items-center gap-2">
              {section === 'magang' ? (
                <Users className="w-4 h-4 text-purple-400 shrink-0" />
              ) : (
                <Briefcase className="w-4 h-4 text-cyan-400 shrink-0" />
              )}
              <span>{title}</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/10 text-slate-200">
                {rows.length} orang
              </span>
            </h2>
            <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">{subtitle}</p>
          </div>

          {editUnlocked && (
            <button
              type="button"
              onClick={() => {
                setAddTargetSection(section);
                setNewMemberName('');
                setNewMemberRole(section === 'freelance' ? 'Freelance' : 'Collection');
              }}
              className="self-start sm:self-auto shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah {section === 'magang' ? 'Magang' : 'Freelance'}</span>
            </button>
          )}
        </div>

        {/* Scrollable Excel-style Matrix */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[11px] select-none">
            <thead>
              {/* Row 1: Group month headers */}
              <tr className="bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200">
                <th
                  rowSpan={3}
                  className="sticky left-0 z-20 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1.5 w-9 text-center font-bold"
                >
                  No
                </th>
                <th
                  rowSpan={3}
                  className="sticky left-9 z-20 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1.5 min-w-[120px] text-left font-bold"
                >
                  Nama
                </th>
                <th
                  rowSpan={3}
                  className="sticky left-[156px] z-20 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 min-w-[100px] text-left font-bold shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)]"
                >
                  Wilayah / Fungsi
                </th>

                {prevColsCount > 0 && (
                  <th
                    colSpan={prevColsCount}
                    className="border border-slate-200 dark:border-slate-700 px-2 py-1 text-center font-bold bg-slate-200/80 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200"
                  >
                    {columns[0]?.monthLabel}
                  </th>
                )}
                <th
                  colSpan={currColsCount}
                  className="border border-slate-200 dark:border-slate-700 px-2 py-1 text-center font-bold bg-blue-100 dark:bg-blue-950/70 text-blue-900 dark:text-blue-200"
                >
                  {formatMonthTitleID(selectedMonth).toUpperCase()}
                </th>

                {section === 'magang' ? (
                  <>
                    <th
                      rowSpan={3}
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[44px] text-center font-bold bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-200"
                    >
                      M2
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[44px] text-center font-bold bg-blue-50 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200"
                    >
                      Q2
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[48px] text-center font-bold bg-slate-200/70 dark:bg-slate-800"
                    >
                      Total
                    </th>
                  </>
                ) : (
                  <>
                    <th
                      rowSpan={3}
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[54px] text-center font-bold bg-slate-200/70 dark:bg-slate-800 leading-tight"
                    >
                      Total Hari
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[66px] text-center font-bold bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 leading-tight"
                    >
                      Akhir Pekan / Libur
                    </th>
                    <th
                      rowSpan={3}
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[54px] text-center font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 leading-tight"
                    >
                      Hari Kerja
                    </th>
                  </>
                )}
                {editUnlocked && (
                  <th
                    rowSpan={3}
                    className="border border-slate-200 dark:border-slate-700 px-2 py-1 w-10 text-center font-bold bg-slate-100 dark:bg-slate-800"
                  >
                    Aksi
                  </th>
                )}
              </tr>

              {/* Row 2: Short weekday labels */}
              <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300">
                {columns.map((col) => {
                  const isToday = col.dateStr === todayStr;
                  return (
                    <th
                      key={`day-${section}-${col.dateStr}`}
                      className={`border border-slate-200 dark:border-slate-700 px-1 py-0.5 text-center font-semibold min-w-[38px] ${
                        isToday
                          ? 'bg-pink-200 dark:bg-pink-900/70 text-pink-950 dark:text-pink-100'
                          : col.isRedDate
                          ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                          : ''
                      }`}
                    >
                      {col.shortDay}
                    </th>
                  );
                })}
              </tr>

              {/* Row 3: Date numbers (clickable to toggle red holiday) */}
              <tr>
                {columns.map((col) => {
                  const isToday = col.dateStr === todayStr;
                  return (
                    <th
                      key={`num-${section}-${col.dateStr}`}
                      onClick={() => handleToggleRedDate(col.dateStr)}
                      title={
                        editUnlocked
                          ? `Klik untuk ubah status tanggal merah (${col.dateStr})`
                          : col.dateStr
                      }
                      className={`border border-slate-200 dark:border-slate-700 px-1 py-1 text-center font-extrabold ${
                        editUnlocked ? 'cursor-pointer hover:opacity-85' : ''
                      } ${
                        isToday
                          ? 'bg-pink-300 dark:bg-pink-700 text-pink-950 dark:text-white ring-1 ring-inset ring-pink-500'
                          : col.isRedDate
                          ? 'bg-red-600 text-white'
                          : 'bg-yellow-300 dark:bg-amber-400/90 text-slate-900'
                      }`}
                    >
                      {col.dayNum}
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={3 + columns.length + 3 + (editUnlocked ? 1 : 0)}
                    className="p-6 text-center text-xs text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-800"
                  >
                    Tidak ada anggota yang cocok dengan pencarian.
                  </td>
                </tr>
              ) : (
                rows.map((member, idx) => {
                  let m2Count = 0;
                  let q2Count = 0;
                  let totalWorkDays = 0;
                  let weekendOrRedDays = 0;
                  let weekdayWorkDays = 0;

                  columns.forEach((col) => {
                    const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
                    if (col.dateStr.startsWith(`${selectedMonth}-`) && code) {
                      if (code === 'M2') m2Count++;
                      if (code === 'Q2') q2Count++;
                      if (code !== 'L') {
                        totalWorkDays++;
                        if (col.isRedDate) weekendOrRedDays++;
                        else weekdayWorkDays++;
                      }
                    }
                  });

                  return (
                    <tr
                      key={member.id}
                      className="hover:bg-blue-50/30 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="sticky left-0 z-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2 py-1.5 text-center font-semibold text-slate-500">
                        {idx + 1}
                      </td>
                      <td className="sticky left-9 z-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-3 py-1.5 font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {member.name}
                      </td>
                      <td className="sticky left-[156px] z-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-slate-600 dark:text-slate-300 whitespace-nowrap shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)]">
                        {member.roleOrArea}
                      </td>

                      {columns.map((col) => {
                        const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
                        const meta = getShiftMeta(code);
                        const isSelected =
                          activeCell?.memberId === member.id &&
                          activeCell?.dateStr === col.dateStr &&
                          activeCell?.section === section;

                        return (
                          <td
                            key={`${member.id}-${col.dateStr}`}
                            onClick={() => {
                              if (!editUnlocked) return;
                              setActiveCell({
                                section,
                                memberId: member.id,
                                memberName: member.name,
                                dateStr: col.dateStr,
                                currentCode: code,
                              });
                              setCustomCode(code);
                            }}
                            title={`${member.name} • ${col.dateStr}${meta ? ` • ${meta.code} (${meta.label})` : ' • Kosong (Klik untuk isi)'}`}
                            className={`border border-slate-200 dark:border-slate-800 p-0.5 text-center transition ${
                              editUnlocked
                                ? 'cursor-pointer hover:ring-2 hover:ring-inset hover:ring-blue-500'
                                : ''
                            } ${
                              col.isPrevMonthOverflow
                                ? 'bg-slate-50/60 dark:bg-slate-950/60'
                                : col.dateStr === todayStr
                                ? 'bg-pink-50/40 dark:bg-pink-950/20'
                                : ''
                            } ${isSelected ? 'ring-2 ring-inset ring-amber-400' : ''}`}
                          >
                            {meta ? (
                              <span
                                className={`inline-flex items-center justify-center w-full min-h-[24px] px-1 rounded-md font-extrabold text-[10px] tracking-tight border shadow-2xs ${meta.cellClass}`}
                              >
                                {meta.code}
                              </span>
                            ) : (
                              <span className="inline-flex items-center justify-center w-full min-h-[24px] text-slate-300 dark:text-slate-700 text-[10px]">
                                {editUnlocked ? '·' : ''}
                              </span>
                            )}
                          </td>
                        );
                      })}

                      {section === 'magang' ? (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-purple-50/60 dark:bg-purple-950/20 text-purple-800 dark:text-purple-200">
                            {m2Count}
                          </td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-blue-50/60 dark:bg-blue-950/20 text-blue-900 dark:text-blue-200">
                            {q2Count}
                          </td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-black bg-slate-50 dark:bg-slate-800/60 text-slate-900 dark:text-white">
                            {m2Count + q2Count}
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-black bg-slate-50 dark:bg-slate-800/60 text-slate-900 dark:text-white">
                            {totalWorkDays}
                          </td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-rose-50/50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300">
                            {weekendOrRedDays}
                          </td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300">
                            {weekdayWorkDays}
                          </td>
                        </>
                      )}

                      {editUnlocked && (
                        <td className="border border-slate-200 dark:border-slate-800 px-1.5 py-1 text-center">
                          <button
                            type="button"
                            onClick={() => handleDeleteMember(section, member)}
                            title={`Hapus ${member.name}`}
                            className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>

            {/* Daily Summary Rows (Matching Excel footer) */}
            <tfoot>
              {section === 'magang' ? (
                <>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 font-semibold text-slate-700 dark:text-slate-300">
                    <td
                      colSpan={3}
                      className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-right italic shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)]"
                    >
                      Jumlah M2 (Piket Marketer) per hari
                    </td>
                    {columns.map((col) => {
                      const count = data.magangRows.filter(
                        (r) => (r.cells[col.dateStr] || '').trim().toUpperCase() === 'M2'
                      ).length;
                      return (
                        <td
                          key={`sum-m2-${col.dateStr}`}
                          className="border border-slate-200 dark:border-slate-700 px-1 py-1 text-center font-bold text-purple-700 dark:text-purple-300"
                        >
                          {count > 0 ? count : ''}
                        </td>
                      );
                    })}
                    <td colSpan={3 + (editUnlocked ? 1 : 0)} className="border border-slate-200 dark:border-slate-700" />
                  </tr>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 font-semibold text-slate-700 dark:text-slate-300">
                    <td
                      colSpan={3}
                      className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-right italic shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)]"
                    >
                      Jumlah Q2 (Piket Qontak) per hari
                    </td>
                    {columns.map((col) => {
                      const count = data.magangRows.filter(
                        (r) => (r.cells[col.dateStr] || '').trim().toUpperCase() === 'Q2'
                      ).length;
                      return (
                        <td
                          key={`sum-q2-${col.dateStr}`}
                          className="border border-slate-200 dark:border-slate-700 px-1 py-1 text-center font-bold text-blue-800 dark:text-blue-300"
                        >
                          {count > 0 ? count : ''}
                        </td>
                      );
                    })}
                    <td colSpan={3 + (editUnlocked ? 1 : 0)} className="border border-slate-200 dark:border-slate-700" />
                  </tr>
                </>
              ) : (
                <>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 font-semibold text-slate-700 dark:text-slate-300">
                    <td
                      colSpan={3}
                      className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-right italic shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)]"
                    >
                      Jumlah Qontak (Q1/Q2/Q1-2) per hari
                    </td>
                    {columns.map((col) => {
                      const count = data.freelanceRows.filter((r) => {
                        const c = (r.cells[col.dateStr] || '').trim().toUpperCase();
                        return c === 'Q1' || c === 'Q2' || c === 'Q1-2';
                      }).length;
                      return (
                        <td
                          key={`sum-fq-${col.dateStr}`}
                          className="border border-slate-200 dark:border-slate-700 px-1 py-1 text-center font-bold text-sky-700 dark:text-sky-300"
                        >
                          {count > 0 ? count : ''}
                        </td>
                      );
                    })}
                    <td colSpan={3 + (editUnlocked ? 1 : 0)} className="border border-slate-200 dark:border-slate-700" />
                  </tr>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 font-semibold text-slate-700 dark:text-slate-300">
                    <td
                      colSpan={3}
                      className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-right italic shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)]"
                    >
                      Jumlah Ticket (T1-2/T2) per hari
                    </td>
                    {columns.map((col) => {
                      const count = data.freelanceRows.filter((r) => {
                        const c = (r.cells[col.dateStr] || '').trim().toUpperCase();
                        return c === 'T1' || c === 'T2' || c === 'T1-2';
                      }).length;
                      return (
                        <td
                          key={`sum-ft-${col.dateStr}`}
                          className="border border-slate-200 dark:border-slate-700 px-1 py-1 text-center font-bold text-emerald-700 dark:text-emerald-300"
                        >
                          {count > 0 ? count : ''}
                        </td>
                      );
                    })}
                    <td colSpan={3 + (editUnlocked ? 1 : 0)} className="border border-slate-200 dark:border-slate-700" />
                  </tr>
                </>
              )}
            </tfoot>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Top Toolbar */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
              <CalendarDays className="w-6 h-6 text-blue-600 dark:text-blue-400" />
              <span>Schedule Piket &amp; Freelance</span>
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Jadwal mandiri (terpisah dari absen &amp; tiket). Klik kotak tanggal manapun untuk memilih shift piket.
            </p>
          </div>

          {/* Month Switcher + Save Status */}
          <div className="flex items-center gap-2 flex-wrap">
            {saving && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50 px-2.5 py-1 rounded-full">
                <Loader2 className="w-3 h-3 animate-spin" />
                Menyimpan...
              </span>
            )}
            {!saving && saveNotice && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-1 rounded-full border border-emerald-200 dark:border-emerald-800">
                <Check className="w-3 h-3" />
                {saveNotice}
              </span>
            )}

            <div className="flex items-center bg-slate-100 dark:bg-slate-800 rounded-xl p-1 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setSelectedMonth((m) => getPrevYearMonth(m))}
                className="p-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition cursor-pointer"
                title="Bulan Sebelumnya"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-3 text-xs font-extrabold text-slate-900 dark:text-white min-w-[125px] text-center">
                {formatMonthTitleID(selectedMonth)}
              </span>
              <button
                type="button"
                onClick={() => setSelectedMonth((m) => getNextYearMonth(m))}
                className="p-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition cursor-pointer"
                title="Bulan Berikutnya"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Filter & Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700 text-xs font-semibold">
              {[
                { id: 'all', label: 'Semua' },
                { id: 'magang', label: 'Piket Magang' },
                { id: 'freelance', label: 'Freelance' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSectionFilter(tab.id as 'all' | 'magang' | 'freelance')}
                  className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                    sectionFilter === tab.id
                      ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-2xs font-bold'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nama / divisi..."
                className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 w-44"
              />
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer px-2 py-1">
              <input
                type="checkbox"
                checked={showPrevOverflow}
                onChange={(e) => setShowPrevOverflow(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>3 Hari Bulan Lalu</span>
            </label>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => setEditUnlocked((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                    editUnlocked
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {editUnlocked ? (
                    <>
                      <Unlock className="w-3.5 h-3.5" />
                      <span>Mode Edit Aktif</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      <span>Terkunci (Baca Saja)</span>
                    </>
                  )}
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx"
                  onChange={handleImportExcel}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={!editUnlocked || importingExcel}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition disabled:opacity-50 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-blue-500" />
                  <span>{importingExcel ? 'Mengimpor...' : 'Import Excel'}</span>
                </button>

                <button
                  type="button"
                  disabled={!editUnlocked}
                  onClick={handleResetMonthDefault}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition disabled:opacity-50 cursor-pointer"
                  title="Kembalikan ke template bawaan bulan ini"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              </>
            )}

            <button
              type="button"
              disabled={exportingExcel}
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingExcel ? 'Menyiapkan...' : 'Export Excel (.xlsx)'}</span>
            </button>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-12 flex flex-col items-center justify-center gap-3">
          <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-slate-500 font-medium">
            Memuat matriks jadwal {formatMonthTitleID(selectedMonth)}...
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {(sectionFilter === 'all' || sectionFilter === 'magang') &&
            renderMatrixTable(
              'magang',
              'D. PIKET SORE ANAK MAGANG',
              'M2 = Piket Marketer (hari kerja 2 orang; Sabtu/Minggu/libur 1 orang), Q2 = Piket Qontak (Sabtu/Minggu/libur 1 orang).',
              filteredMagang
            )}

          {(sectionFilter === 'all' || sectionFilter === 'freelance') &&
            renderMatrixTable(
              'freelance',
              'E. FREELANCE',
              'Kadek Dwi = Marketer (M1-2), Gusdika & Degus = Qontak (Q1 / Q2 / Q1-2), Yoga = Ticket (T1-2), Degus + T2 (Ticket shift sore) di hari kerja.',
              filteredFreelance
            )}
        </div>
      )}

      {/* Legenda Kode */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300">
            Legenda Kode Shift
          </h3>
          {editUnlocked && (
            <span className="text-[11px] text-slate-400">
              Tips: Klik kotak tanggal untuk memilih shift • Klik nomor tanggal di header untuk menandai Tanggal Merah.
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
          {SHIFT_OPTIONS.map((opt) => (
            <div
              key={opt.code}
              className="flex items-center gap-2 p-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40"
            >
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold border shrink-0 min-w-[38px] text-center ${opt.cellClass}`}
              >
                {opt.code}
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-bold text-slate-800 dark:text-slate-200 truncate">
                  {opt.label}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {opt.shortDesc}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Modal Pemilih Shift Saat Kotak Dipencet */}
      {activeCell && (
        <div
          onClick={() => setActiveCell(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Pilih Jadwal Piket
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  <strong className="text-slate-800 dark:text-slate-200">{activeCell.memberName}</strong> •{' '}
                  <span className="font-mono">{activeCell.dateStr}</span>
                  {activeCell.currentCode && (
                    <span className="ml-1.5 text-blue-600 dark:text-blue-400 font-bold">
                      (Saat ini: {activeCell.currentCode})
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveCell(null)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-2">
                {SHIFT_OPTIONS.map((opt) => {
                  const isCurrent = activeCell.currentCode === opt.code;
                  return (
                    <button
                      key={opt.code}
                      type="button"
                      onClick={() => handleSelectCellCode(opt.code)}
                      className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition cursor-pointer ${
                        isCurrent
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 ring-2 ring-blue-500/30'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span
                        className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border shrink-0 min-w-[40px] text-center ${opt.cellClass}`}
                      >
                        {opt.code}
                      </span>
                      <div className="min-w-0">
                        <span className="text-xs font-bold text-slate-900 dark:text-white block truncate">
                          {opt.label}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 block truncate">
                          {opt.shortDesc}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Input Kode Custom + Hapus Sel */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
                <input
                  type="text"
                  value={customCode}
                  onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
                  placeholder="Kode custom (misal: OB, FO, N)..."
                  maxLength={12}
                  className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold uppercase text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => handleSelectCellCode(customCode)}
                  disabled={!customCode.trim()}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition disabled:opacity-50 cursor-pointer"
                >
                  Pakai
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectCellCode('')}
                  className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-xs font-bold transition cursor-pointer"
                >
                  Kosongkan
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Tambah Anggota Baru */}
      {addTargetSection && (
        <div
          onClick={() => setAddTargetSection(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs"
        >
          <form
            onSubmit={handleAddMember}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Tambah Anggota {addTargetSection === 'magang' ? 'Piket Magang' : 'Freelance'}
              </h3>
              <button
                type="button"
                onClick={() => setAddTargetSection(null)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Nama Anggota
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                  placeholder="Contoh: Budi"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Wilayah / Fungsi
                </label>
                <input
                  type="text"
                  value={newMemberRole}
                  onChange={(e) => setNewMemberRole(e.target.value)}
                  placeholder={addTargetSection === 'freelance' ? 'Freelance' : 'Marketer / Ticket / Collection'}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 bg-slate-50/70 dark:bg-slate-900/70">
              <button
                type="button"
                onClick={() => setAddTargetSection(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
              >
                Tambahkan
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
