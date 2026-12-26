'use client';

import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import Link from 'next/link';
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
  GripVertical,
  Palette,
  Pencil,
  Calendar,
  Columns3,
  Table2,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Target,
  MessageCircle,
  ArrowLeftRight,
  History,
  Sparkles,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { SwapSchedulePanel } from '@/components/schedule/swap-schedule-panel';
import { MemberEmailDrawer } from '@/components/schedule/member-email-drawer';
import type {
  InvalidScheduleAttendanceItem,
  ScheduleAuditChangeItem,
  ScheduleAuditLogEntry,
  ScheduleSwapRequest,
} from '@/lib/schedule/attendance-lock';
import {
  MonthlyScheduleData,
  ScheduleEligibleUser,
  ScheduleMember,
  ScheduleRosterSetting,
  SCHEDULE_ROSTER_SETTING_KEY,
  ShiftCodeMeta,
  SHIFT_OPTIONS,
  SHIFT_LEGEND_SETTING_KEY,
  SHIFT_TIMES_SETTING_KEY,
  buildScheduleColumns,
  doShiftsConflictOnSameDay,
  extractRosterFromSchedule,
  formatMonthTitleID,
  getNextYearMonth,
  getPrevYearMonth,
  getScheduleSettingKey,
  getShiftCategory,
  getShiftCategoryLabel,
  getShiftMeta,
  getShiftScoreWeight,
  getSplitShiftMetas,
  isAllowedShiftCode,
  mergeScheduleWithRoster,
  parseRosterSetting,
  parseShiftLegendSetting,
  splitScheduleCellCodes,
} from '@/lib/schedule/types';
import { createDefaultScheduleForMonth } from '@/lib/schedule/defaults';
import { showConfirm } from '@/lib/swal';

const SCHEDULE_BROADCAST_CHANNEL = 'schedule-live-broadcast';

interface ScheduleBoardProps {
  initialMonth: string;
  todayStr: string;
  canEdit: boolean;
  currentUserId?: string;
  userName: string;
  eligibleUsers?: ScheduleEligibleUser[];
  initialSwapDate?: string;
  initialSwapShift?: string;
  initialSwapJob?: string;
  initialSwapMode?: 'direct' | 'replace' | 'open';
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
  currentUserId = '',
  userName,
  eligibleUsers = [],
  initialSwapDate,
  initialSwapShift,
  initialSwapJob,
  initialSwapMode,
}: ScheduleBoardProps) {
  const [selectedMonth, setSelectedMonth] = useState(initialMonth);
  const [data, setData] = useState<MonthlyScheduleData>(() =>
    createDefaultScheduleForMonth(initialMonth)
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [invalidAttendances, setInvalidAttendances] = useState<InvalidScheduleAttendanceItem[]>([]);
  const [invalidLoading, setInvalidLoading] = useState(false);
  const [hoveredDateTooltip, setHoveredDateTooltip] = useState<{
    dateStr: string;
    shortDay: string;
    dayNum: number;
    isRedDate: boolean;
    left: number;
    top: number;
  } | null>(null);
  const hideDateTooltipTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Filters & view controls (edit hanya diizinkan untuk Admin & Owner)
  const [editUnlockedState, setEditUnlockedState] = useState(canEdit);
  const editUnlocked = canEdit && editUnlockedState;
  const editUnlockedRef = useRef(editUnlocked);
  editUnlockedRef.current = editUnlocked;
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [sectionFilter, setSectionFilter] = useState<'all' | 'magang' | 'freelance'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Responsive viewport & mobile/tablet view modes
  const [viewportWidth, setViewportWidth] = useState<number>(1280);
  const [viewMode, setViewMode] = useState<'daily' | 'weekly' | 'matrix'>('matrix');
  const didAutoSelectViewRef = useRef(false);
  const didAutoScrollTodayRef = useRef(false);
  const [selectedDayStr, setSelectedDayStr] = useState<string>(() =>
    todayStr.startsWith(`${initialMonth}-`) ? todayStr : `${initialMonth}-01`
  );
  const [selectedWeekIdx, setSelectedWeekIdx] = useState<number>(0);
  const [showMobileTools, setShowMobileTools] = useState(false);
  const [showMobileLegend, setShowMobileLegend] = useState(false);

  const isMobileViewport = viewportWidth < 640;
  const isTabletViewport = viewportWidth >= 640 && viewportWidth < 1024;

  useEffect(() => {
    const syncViewport = () => {
      const w = window.innerWidth;
      setViewportWidth(w);
      if (!didAutoSelectViewRef.current) {
        didAutoSelectViewRef.current = true;
        if (w < 640) {
          setViewMode('daily');
        }
      }
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  // Single & multi-cell selection + drag select state
  const [pickerTargets, setPickerTargets] = useState<ActiveCellTarget[]>([]);
  const [pickerSplitMode, setPickerSplitMode] = useState(false);
  const [splitSlots, setSplitSlots] = useState<[string, string]>(['', '']);
  const [activeSplitSlot, setActiveSplitSlot] = useState<0 | 1>(0);
  const [selectedCells, setSelectedCells] = useState<Record<string, ActiveCellTarget>>({});
  const [selectionAnchor, setSelectionAnchor] = useState<{
    section: 'magang' | 'freelance';
    rowIdx: number;
    colIdx: number;
  } | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    section: 'magang' | 'freelance';
    startRowIdx: number;
    startColIdx: number;
    rows: ScheduleMember[];
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const shiftTimesRef = useRef<unknown>(null);

  // Row drag-and-drop reorder state (via grip handle)
  const [dragRowInfo, setDragRowInfo] = useState<{
    section: 'magang' | 'freelance';
    id: string;
  } | null>(null);
  const [dragOverRowInfo, setDragOverRowInfo] = useState<{
    section: 'magang' | 'freelance';
    id: string;
  } | null>(null);
  const [hoveredCell, setHoveredCell] = useState<{
    section: 'magang' | 'freelance';
    rowIdx: number;
    dateStr: string;
  } | null>(null);

  // Custom shift legend state
  const [shiftLegend, setShiftLegend] = useState<ShiftCodeMeta[]>(SHIFT_OPTIONS);
  const [legendEditor, setLegendEditor] = useState<{
    index: number | null;
    item: ShiftCodeMeta;
  } | null>(null);

  // Add / edit member modal (akun email + nama + warna kelompok)
  const [addTargetSection, setAddTargetSection] = useState<'magang' | 'freelance' | null>(null);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberUserId, setNewMemberUserId] = useState('');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [memberEditor, setMemberEditor] = useState<{
    section: 'magang' | 'freelance';
    id: string;
    name: string;
    userId: string;
    userEmail: string;
    nameBgColor: string;
    nameTextColor: string;
  } | null>(null);

  // Excel import/export & realtime/scroll refs
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rosterRef = useRef<ScheduleRosterSetting | null>(null);
  const selectedMonthRef = useRef(selectedMonth);
  selectedMonthRef.current = selectedMonth;
  const broadcastChannelRef = useRef<ReturnType<ReturnType<typeof createClient>['channel']> | null>(null);
  const scrollContainersRef = useRef<{ magang: HTMLDivElement | null; freelance: HTMLDivElement | null }>({
    magang: null,
    freelance: null,
  });
  const syncingScrollRef = useRef(false);
  const lastSilentSyncRef = useRef(0);
  const knownScheduleVersionRef = useRef<number | null>(null);
  const [liveConnected, setLiveConnected] = useState(false);
  const [importingExcel, setImportingExcel] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  // State Tukar Jadwal Piket, Auto-Link & Log Aktivitas
  const [swaps, setSwaps] = useState<ScheduleSwapRequest[]>([]);
  const [swapsLoading, setSwapsLoading] = useState(true);
  const [swapPanelOpen, setSwapPanelOpen] = useState(false);
  const [swapModalOpen, setSwapModalOpen] = useState(Boolean(initialSwapDate));
  const [autoLinking, setAutoLinking] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditLogs, setAuditLogs] = useState<ScheduleAuditLogEntry[]>([]);

  const loadScheduleSwaps = useCallback(async () => {
    try {
      const res = await fetch('/api/schedule/swaps', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as { swaps?: ScheduleSwapRequest[] };
      const list = Array.isArray(json.swaps) ? json.swaps : [];
      setSwaps(list);
      if (list.some((s) => s.status === 'pending' || s.status === 'open')) {
        setSwapPanelOpen(true);
      }
    } catch {
      // Abaikan jika gagal memuat sementara
    } finally {
      setSwapsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadScheduleSwaps();
  }, [loadScheduleSwaps]);

  const loadAuditLogs = useCallback(
    async (targetMonth?: string, options?: { silent?: boolean }) => {
      const ym = targetMonth || selectedMonthRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setAuditLoading(true);
        setInvalidLoading(true);
      }
      try {
        const query = ym && /^\d{4}-\d{2}$/.test(ym) ? `?month=${encodeURIComponent(ym)}` : '';
        const res = await fetch(`/api/schedule/board${query}`, { cache: 'no-store' });
        if (!res.ok) return;
        const json = (await res.json()) as {
          logs?: ScheduleAuditLogEntry[];
          invalidAttendances?: InvalidScheduleAttendanceItem[];
        };
        setAuditLogs(Array.isArray(json.logs) ? json.logs : []);
        if (Array.isArray(json.invalidAttendances)) {
          setInvalidAttendances(json.invalidAttendances);
        }
      } catch {
        // Abaikan
      } finally {
        if (!silent) {
          setAuditLoading(false);
          setInvalidLoading(false);
        }
      }
    },
    []
  );

  const handleSwapsUpdated = useCallback(
    (nextSwaps: ScheduleSwapRequest[], updatedSchedules?: MonthlyScheduleData[]) => {
      setSwaps(nextSwaps);
      if (updatedSchedules && updatedSchedules.length > 0) {
        const matched = updatedSchedules.find((s) => s.month === selectedMonthRef.current);
        if (matched) {
          setData(mergeScheduleWithRoster(matched, rosterRef.current));
          broadcastChannelRef.current?.send({
            type: 'broadcast',
            event: 'schedule_updated',
            payload: { type: 'schedule', month: matched.month, schedule: matched },
          });
        }
      }
      void loadAuditLogs(selectedMonthRef.current, { silent: true });
    },
    [loadAuditLogs]
  );

  const handleAutoLinkProfiles = async () => {
    if (!canEdit || autoLinking) return;
    setAutoLinking(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/schedule/board', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auto_link', month: selectedMonth }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || 'Gagal menjalankan Auto-Link profil');
      }
      if (json.schedule) {
        rosterRef.current = extractRosterFromSchedule(json.schedule);
        setData(mergeScheduleWithRoster(json.schedule, rosterRef.current));
      }
      if (Array.isArray(json.logs)) {
        setAuditLogs(json.logs);
      }
      if (Array.isArray(json.invalidAttendances)) {
        setInvalidAttendances(json.invalidAttendances);
      }
      const linkedCount = Number(json.linkedCount || 0);
      setSaveNotice(
        linkedCount > 0
          ? `${linkedCount} akun email terhubung otomatis`
          : 'Semua anggota yang cocok sudah terhubung'
      );
      setTimeout(() => setSaveNotice(null), 3500);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal Auto-Link profil');
    } finally {
      setAutoLinking(false);
    }
  };

  const pendingSwapsCount = swaps.filter(
    (s) => s.status === 'pending' || s.status === 'open'
  ).length;

  const handleSyncTableScroll = useCallback(
    (sourceSection: 'magang' | 'freelance', scrollLeft: number) => {
      if (syncingScrollRef.current) return;
      const otherSection = sourceSection === 'magang' ? 'freelance' : 'magang';
      const otherEl = scrollContainersRef.current[otherSection];
      if (!otherEl || Math.abs(otherEl.scrollLeft - scrollLeft) < 1) return;
      syncingScrollRef.current = true;
      otherEl.scrollLeft = scrollLeft;
      requestAnimationFrame(() => {
        syncingScrollRef.current = false;
      });
    },
    []
  );

  const syncKnownScheduleVersion = useCallback(async () => {
    try {
      const res = await fetch('/api/schedule/version', { cache: 'no-store' });
      if (!res.ok) return null;
      const json = (await res.json()) as { scheduleVersion?: number | null; fallback?: boolean };
      if (typeof json.scheduleVersion === 'number') {
        knownScheduleVersionRef.current = json.scheduleVersion;
      }
      return json;
    } catch {
      return null;
    }
  }, []);

  const loadMonthSchedule = useCallback(
    async (ym: string, options?: { silent?: boolean; includeAudit?: boolean }) => {
      const silent = Boolean(options?.silent);
      const includeAudit = Boolean(options?.includeAudit);
      if (!silent) {
        setLoading(true);
        setErrorMsg(null);
        void syncKnownScheduleVersion();
      }
      if (!silent || includeAudit) {
        void loadAuditLogs(ym, { silent });
      }
      try {
      const supabase = createClient();
      const key = getScheduleSettingKey(ym);
      const [{ data: settingsRows, error }, { data: holidaysRows }] = await Promise.all([
        supabase
          .from('ticketing_settings')
          .select('key, value')
          .in('key', [
            key,
            SCHEDULE_ROSTER_SETTING_KEY,
            SHIFT_LEGEND_SETTING_KEY,
            SHIFT_TIMES_SETTING_KEY,
          ]),
        supabase
          .from('holidays')
          .select('holiday_date')
          .gte('holiday_date', `${ym}-01`)
          .lte('holiday_date', `${ym}-31`),
      ]);

      if (error) throw new Error(error.message);

      const monthRow = settingsRows?.find((r) => r.key === key);
      const rosterRow = settingsRows?.find((r) => r.key === SCHEDULE_ROSTER_SETTING_KEY);
      const legendRow = settingsRows?.find((r) => r.key === SHIFT_LEGEND_SETTING_KEY);
      const shiftTimesRow = settingsRows?.find((r) => r.key === SHIFT_TIMES_SETTING_KEY);
      const dbHolidayDates = ((holidaysRows ?? []) as Array<{ holiday_date: string }>).map(
        (h) => h.holiday_date
      );

      if (shiftTimesRow?.value) {
        shiftTimesRef.current = shiftTimesRow.value;
      }
      setShiftLegend(parseShiftLegendSetting(legendRow?.value, shiftTimesRow?.value ?? shiftTimesRef.current));

      const fallback = createDefaultScheduleForMonth(ym);
      const parsedMonth =
        monthRow?.value && typeof monthRow.value === 'object'
          ? (monthRow.value as Partial<MonthlyScheduleData>)
          : null;

      const baseData: MonthlyScheduleData = parsedMonth
        ? {
            month: ym,
            redDates: Array.from(
              new Set([
                ...(Array.isArray(parsedMonth.redDates) ? parsedMonth.redDates : fallback.redDates),
                ...dbHolidayDates,
              ])
            ).sort(),
            magangRows: Array.isArray(parsedMonth.magangRows)
              ? parsedMonth.magangRows
              : fallback.magangRows,
            freelanceRows: Array.isArray(parsedMonth.freelanceRows)
              ? parsedMonth.freelanceRows
              : fallback.freelanceRows,
            updatedAt: parsedMonth.updatedAt,
            updatedBy: parsedMonth.updatedBy,
          }
        : {
            ...fallback,
            redDates: Array.from(new Set([...fallback.redDates, ...dbHolidayDates])).sort(),
          };

      let activeRoster = parseRosterSetting(rosterRow?.value) || rosterRef.current;

      // Backfill global roster once from existing saved month if piket_schedule_roster is not in DB yet
      if (!activeRoster) {
        if (parsedMonth) {
          activeRoster = extractRosterFromSchedule(baseData);
        } else {
          const { data: latestSaved } = await supabase
            .from('ticketing_settings')
            .select('value')
            .like('key', 'piket_schedule_20%')
            .order('updated_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          const latestVal = latestSaved?.value as Partial<MonthlyScheduleData> | undefined;
          if (latestVal && (Array.isArray(latestVal.magangRows) || Array.isArray(latestVal.freelanceRows))) {
            activeRoster = extractRosterFromSchedule({
              magangRows: Array.isArray(latestVal.magangRows) ? latestVal.magangRows : [],
              freelanceRows: Array.isArray(latestVal.freelanceRows) ? latestVal.freelanceRows : [],
            });
          }
        }
      }

      if (activeRoster) {
        rosterRef.current = activeRoster;
      }

      const merged = mergeScheduleWithRoster(baseData, activeRoster);
      setData((prev) => {
        if (
          silent &&
          prev.month === merged.month &&
          merged.updatedAt &&
          prev.updatedAt === merged.updatedAt
        ) {
          return mergeScheduleWithRoster(prev, activeRoster);
        }
        return merged;
      });
    } catch (err: unknown) {
      if (!silent) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat jadwal bulan ini');
        setData(mergeScheduleWithRoster(createDefaultScheduleForMonth(ym), rosterRef.current));
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [loadAuditLogs, syncKnownScheduleVersion]);

  useEffect(() => {
    setSelectedCells({});
    setPickerTargets([]);
    setSelectionAnchor(null);
    loadMonthSchedule(selectedMonth);
  }, [selectedMonth, loadMonthSchedule]);

  // Load & sync WebSocket Broadcast + pengecekan versi ringan lewat Cloudflare DO
  useEffect(() => {
    const supabase = createClient();
    let mounted = true;

    const triggerSilentSync = async () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastSilentSyncRef.current < 15000) return;
      lastSilentSyncRef.current = now;

      try {
        const res = await fetch('/api/schedule/version', { cache: 'no-store' });
        if (!res.ok || !mounted) return;
        const json = (await res.json()) as { scheduleVersion?: number | null; fallback?: boolean };

        if (typeof json.scheduleVersion === 'number') {
          if (knownScheduleVersionRef.current === null) {
            knownScheduleVersionRef.current = json.scheduleVersion;
            return;
          }
          if (knownScheduleVersionRef.current === json.scheduleVersion) {
            // Tidak ada perubahan di DO -> hemat 100% query Neon
            return;
          }
          knownScheduleVersionRef.current = json.scheduleVersion;
          void loadMonthSchedule(selectedMonthRef.current, { silent: true, includeAudit: true });
          void loadScheduleSwaps();
          return;
        }
      } catch {
        return;
      }

      // Fallback hanya bila DO tidak tersedia (misal mode dev lokal)
      void loadMonthSchedule(selectedMonthRef.current, { silent: true });
    };

    const broadcastChannel = supabase
      .channel(SCHEDULE_BROADCAST_CHANNEL, {
        config: { broadcast: { self: false } },
      })
      .on('broadcast', { event: 'schedule_updated' }, (msg) => {
        const p = (msg as { payload?: unknown })?.payload as
          | {
              type?: 'schedule' | 'legend';
              month?: string;
              schedule?: MonthlyScheduleData;
              roster?: ScheduleRosterSetting | null;
              shiftLegend?: unknown;
            }
          | undefined;
        if (!p || !mounted) return;

        void syncKnownScheduleVersion();

        if (p.type === 'legend' && p.shiftLegend) {
          setShiftLegend(parseShiftLegendSetting(p.shiftLegend, shiftTimesRef.current));
          setSaveNotice('Legenda warna diperbarui');
          setTimeout(() => setSaveNotice(null), 2500);
          return;
        }

        if (p.type === 'schedule') {
          const incomingRoster = p.roster ? parseRosterSetting(p.roster) : null;
          if (incomingRoster) {
            rosterRef.current = incomingRoster;
          }

          if (p.schedule && p.month === selectedMonthRef.current) {
            const incoming = p.schedule;
            setData((prev) => {
              if (incoming.updatedAt && incoming.updatedAt === prev.updatedAt) return prev;
              return mergeScheduleWithRoster(
                {
                  month: selectedMonthRef.current,
                  redDates: Array.isArray(incoming.redDates) ? incoming.redDates : prev.redDates,
                  magangRows: Array.isArray(incoming.magangRows)
                    ? incoming.magangRows
                    : prev.magangRows,
                  freelanceRows: Array.isArray(incoming.freelanceRows)
                    ? incoming.freelanceRows
                    : prev.freelanceRows,
                  updatedAt: incoming.updatedAt,
                  updatedBy: incoming.updatedBy,
                },
                rosterRef.current
              );
            });
            setSaveNotice(`Live update oleh ${incoming.updatedBy || 'Admin'}`);
            setTimeout(() => setSaveNotice(null), 2500);
          } else if (incomingRoster) {
            setData((prev) => mergeScheduleWithRoster(prev, incomingRoster));
          }
        }
      })
      .subscribe((status) => {
        if (mounted) {
          setLiveConnected(status === 'SUBSCRIBED');
        }
      });

    broadcastChannelRef.current = broadcastChannel;

    window.addEventListener('focus', triggerSilentSync);
    document.addEventListener('visibilitychange', triggerSilentSync);
    const pollInterval = setInterval(triggerSilentSync, 45000);

    return () => {
      mounted = false;
      broadcastChannelRef.current = null;
      setLiveConnected(false);
      window.removeEventListener('focus', triggerSilentSync);
      document.removeEventListener('visibilitychange', triggerSilentSync);
      clearInterval(pollInterval);
      supabase.removeChannel(broadcastChannel);
    };
  }, [loadMonthSchedule, loadScheduleSwaps, syncKnownScheduleVersion]);

  const persistShiftLegend = useCallback(
    async (nextLegend: ShiftCodeMeta[], notice = 'Legenda warna disimpan') => {
      if (!canEdit) return;
      setSaving(true);
      setErrorMsg(null);
      const cleaned = parseShiftLegendSetting(nextLegend, shiftTimesRef.current);
      setShiftLegend(cleaned);
      try {
        const res = await fetch('/api/schedule/board', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'save_legend',
            month: selectedMonthRef.current,
            shiftLegend: cleaned,
            notice,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json.error || 'Gagal menyimpan legenda kode shift');
        }

        const savedLegend = Array.isArray(json.shiftLegend)
          ? (json.shiftLegend as ShiftCodeMeta[])
          : cleaned;
        setShiftLegend(savedLegend);
        if (Array.isArray(json.logs)) setAuditLogs(json.logs);
        if (Array.isArray(json.invalidAttendances)) setInvalidAttendances(json.invalidAttendances);

        const supabase = createClient();
        const ch = broadcastChannelRef.current || supabase.channel(SCHEDULE_BROADCAST_CHANNEL);
        await ch
          .send({
            type: 'broadcast',
            event: 'schedule_updated',
            payload: { type: 'legend', shiftLegend: savedLegend },
          })
          .catch(() => {});

        setSaveNotice(notice);
        setTimeout(() => setSaveNotice(null), 2500);
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan legenda kode shift');
        void loadMonthSchedule(selectedMonthRef.current, { silent: true });
      } finally {
        setSaving(false);
      }
    },
    [canEdit, loadMonthSchedule]
  );

  const handleSaveLegendItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!legendEditor || !editUnlocked) return;
    const cleanCode = legendEditor.item.code.trim().toUpperCase().slice(0, 12);
    if (!cleanCode || !isAllowedShiftCode(cleanCode, 'freelance')) {
      setErrorMsg('Kode shift harus menggunakan kode baku (M1, M2, M1-2, Q1, Q2, Q1-2, T1, T2, T1-2, L).');
      return;
    }

    const normalizedBg = legendEditor.item.bgColor.startsWith('#')
      ? legendEditor.item.bgColor.toUpperCase()
      : `#${legendEditor.item.bgColor}`.toUpperCase();
    const normalizedText = legendEditor.item.textColor.startsWith('#')
      ? legendEditor.item.textColor.toUpperCase()
      : `#${legendEditor.item.textColor}`.toUpperCase();

    const updatedItem: ShiftCodeMeta = {
      ...legendEditor.item,
      code: cleanCode,
      label: legendEditor.item.label.trim() || `Kode ${cleanCode}`,
      bgColor: normalizedBg,
      textColor: normalizedText,
      excelFillHex: normalizedBg.replace('#', ''),
      excelFontHex: normalizedText.replace('#', ''),
    };

    const nextList = shiftLegend.map((item) =>
      item.code.toUpperCase() === cleanCode ? updatedItem : item
    );

    setLegendEditor(null);
    await persistShiftLegend(nextList, `Warna & label ${cleanCode} disimpan`);
  };

  const persistSchedule = useCallback(
    async (nextData: MonthlyScheduleData, noticeText = 'Tersimpan', syncRoster = false) => {
      if (!canEdit) return;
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
        const res = await fetch('/api/schedule/board', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'save_schedule',
            month: payload.month,
            schedule: payload,
            notice: noticeText,
            syncRoster,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json.error || 'Gagal menyimpan perubahan jadwal');
        }

        const nextRoster: ScheduleRosterSetting | null = json.roster ?? null;
        if (nextRoster) {
          rosterRef.current = nextRoster;
        }
        const savedSchedule = json.schedule
          ? mergeScheduleWithRoster(json.schedule as MonthlyScheduleData, rosterRef.current)
          : payload;
        setData(savedSchedule);

        if (Array.isArray(json.logs)) {
          setAuditLogs(json.logs);
        }
        if (Array.isArray(json.invalidAttendances)) {
          setInvalidAttendances(json.invalidAttendances);
        }

        const supabase = createClient();
        const ch = broadcastChannelRef.current || supabase.channel(SCHEDULE_BROADCAST_CHANNEL);
        await ch
          .send({
            type: 'broadcast',
            event: 'schedule_updated',
            payload: {
              type: 'schedule',
              month: savedSchedule.month,
              schedule: savedSchedule,
              roster: nextRoster,
            },
          })
          .catch(() => {});

        setSaveNotice(noticeText);
        setTimeout(() => setSaveNotice(null), 2500);
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan perubahan jadwal');
        void loadMonthSchedule(payload.month, { silent: true });
      } finally {
        setSaving(false);
      }
    },
    [canEdit, userName, loadMonthSchedule]
  );

  const columns = buildScheduleColumns(selectedMonth, data.redDates, false);

  // Sinkronkan tanggal & minggu terpilih saat ganti bulan
  useEffect(() => {
    const defaultDay = todayStr.startsWith(`${selectedMonth}-`) ? todayStr : `${selectedMonth}-01`;
    setSelectedDayStr(defaultDay);
    const dayNum = parseInt(defaultDay.slice(-2), 10);
    setSelectedWeekIdx(Number.isFinite(dayNum) && dayNum > 0 ? Math.floor((dayNum - 1) / 7) : 0);
  }, [selectedMonth, todayStr]);

  const totalWeeks = Math.max(1, Math.ceil(columns.length / 7));
  const clampedWeekIdx = Math.min(Math.max(0, selectedWeekIdx), totalWeeks - 1);
  const visibleColumns =
    viewMode === 'weekly'
      ? columns.slice(clampedWeekIdx * 7, clampedWeekIdx * 7 + 7)
      : columns;

  const jumpToToday = useCallback(
    (targetMode?: 'daily' | 'weekly' | 'matrix') => {
      const activeMode = targetMode || viewMode;
      const todayMonth = todayStr.slice(0, 7);
      if (todayMonth && todayMonth !== selectedMonth) {
        setSelectedMonth(todayMonth);
      }
      setSelectedDayStr(todayStr);
      const dayNum = parseInt(todayStr.slice(-2), 10);
      if (Number.isFinite(dayNum) && dayNum > 0) {
        setSelectedWeekIdx(Math.floor((dayNum - 1) / 7));
      }
      if (activeMode === 'matrix') {
        setTimeout(() => {
          const th = document.querySelector(`[data-schedule-col="${todayStr}"]`);
          th?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
          setHoveredCell({ section: 'magang', rowIdx: -1, dateStr: todayStr });
        }, 80);
      }
    },
    [selectedMonth, todayStr, viewMode]
  );

  // Auto-scroll ke kolom hari ini di mode Matriks agar di tablet/HP langsung fokus ke tanggal berjalan
  useEffect(() => {
    if (loading || viewMode !== 'matrix' || didAutoScrollTodayRef.current) return;
    if (!todayStr.startsWith(`${selectedMonth}-`)) return;
    didAutoScrollTodayRef.current = true;
    const t = setTimeout(() => {
      const th = document.querySelector(`[data-schedule-col="${todayStr}"]`);
      th?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }, 150);
    return () => clearTimeout(t);
  }, [loading, viewMode, selectedMonth, todayStr]);

  const makeCellKey = (section: 'magang' | 'freelance', memberId: string, dateStr: string) =>
    `${section}::${memberId}::${dateStr}`;

  const buildRectangleSelection = useCallback(
    (
      section: 'magang' | 'freelance',
      rows: ScheduleMember[],
      r1: number,
      c1: number,
      r2: number,
      c2: number
    ) => {
      const minR = Math.max(0, Math.min(r1, r2));
      const maxR = Math.min(rows.length - 1, Math.max(r1, r2));
      const minC = Math.max(0, Math.min(c1, c2));
      const maxC = Math.min(columns.length - 1, Math.max(c1, c2));

      const nextMap: Record<string, ActiveCellTarget> = {};
      for (let r = minR; r <= maxR; r++) {
        const member = rows[r];
        if (!member) continue;
        for (let c = minC; c <= maxC; c++) {
          const col = columns[c];
          if (!col) continue;
          const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
          nextMap[makeCellKey(section, member.id, col.dateStr)] = {
            section,
            memberId: member.id,
            memberName: member.name,
            dateStr: col.dateStr,
            currentCode: code,
          };
        }
      }
      return nextMap;
    },
    [columns]
  );

  // Akhiri drag-select saat mouseup di mana saja + tombol Esc untuk batal seleksi
  useEffect(() => {
    const handleGlobalMouseUp = () => {
      if (dragStateRef.current?.active) {
        const wasMoved = dragStateRef.current.moved;
        dragStateRef.current = null;
        if (wasMoved) {
          suppressNextClickRef.current = true;
          setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 80);
        }
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pickerTargets.length > 0) {
          setPickerTargets([]);
        } else {
          setSelectedCells({});
        }
      }
    };
    window.addEventListener('mouseup', handleGlobalMouseUp);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mouseup', handleGlobalMouseUp);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [pickerTargets.length]);

  const selectedList = Object.values(selectedCells);

  const openCellPicker = useCallback((targets: ActiveCellTarget[]) => {
    setPickerTargets(targets);
    const singleCode = targets.length === 1 ? targets[0].currentCode.trim().toUpperCase() : '';
    const parts = splitScheduleCellCodes(singleCode);
    if (parts.length >= 2) {
      setPickerSplitMode(true);
      setSplitSlots([parts[0], parts[1]]);
      setActiveSplitSlot(0);
    } else {
      setPickerSplitMode(false);
      const firstPrefill = parts[0] && parts[0] !== 'L' ? parts[0] : '';
      setSplitSlots([firstPrefill, '']);
      setActiveSplitSlot(firstPrefill ? 1 : 0);
    }
  }, []);

  const applyCodeToTargets = async (targets: ActiveCellTarget[], rawCode: string) => {
    if (!editUnlocked || targets.length === 0) return;
    const code = rawCode.trim().toUpperCase();
    setErrorMsg(null);

    if (code) {
      if (!isAllowedShiftCode(code, 'freelance')) {
        setErrorMsg(
          code.includes('/')
            ? 'Pembagian 2 shift (split) hanya untuk kombinasi tugas berbeda (misal T1/M2). Jika tugasnya sama di Shift 1 & 2, gunakan M1-2, Q1-2, atau T1-2.'
            : `Kode "${code}" tidak valid. Gunakan kode baku M/Q/T (1, 2, 1-2) atau L (khusus Freelance).`
        );
        return;
      }
      if (code === 'L' && targets.some((t) => t.section === 'magang')) {
        setErrorMsg(
          'Kode L (Libur) hanya tersedia untuk tabel Freelance. Untuk anggota Magang, silakan kosongkan sel.'
        );
        return;
      }
    }

    const clearUpdatesMagang = new Map<string, Set<string>>();
    const clearUpdatesFreelance = new Map<string, Set<string>>();
    let transferNotice: string | null = null;

    if (code && code !== 'L') {
      // 1. Tolak jika dalam satu kali pilih ada >= 2 orang pada tanggal yang sama (gabungan Magang + Freelance)
      const jobLabel = Array.from(
        new Set(
          splitScheduleCellCodes(code).map((sub) =>
            getShiftCategoryLabel(getShiftCategory(sub, shiftLegend), sub)
          )
        )
      ).join(' & ');
      const pickedPerDate = new Map<string, { dateStr: string; memberKeys: Set<string> }>();
      for (const t of targets) {
        if (!pickedPerDate.has(t.dateStr)) {
          pickedPerDate.set(t.dateStr, { dateStr: t.dateStr, memberKeys: new Set() });
        }
        pickedPerDate.get(t.dateStr)!.memberKeys.add(`${t.section}::${t.memberId}`);
      }
      for (const entry of pickedPerDate.values()) {
        if (entry.memberKeys.size > 1) {
          setErrorMsg(
            `Aturan jadwal: tugas ${jobLabel} (${code}) hanya boleh diisi 1 orang per hari gabungan Magang & Freelance (terpilih lebih dari 1 orang di tanggal ${entry.dateStr}).`
          );
          return;
        }
      }

      // 2. Cek apakah di tanggal tersebut sudah ada tugas sejenis / konflik (misal T1-2 vs T2) di Magang atau Freelance
      const conflicts: Array<{
        target: ActiveCellTarget;
        owner: ScheduleMember;
        ownerSection: 'magang' | 'freelance';
        existingCode: string;
      }> = [];
      const combinedRows: Array<{ section: 'magang' | 'freelance'; row: ScheduleMember }> = [
        ...data.magangRows.map((row) => ({ section: 'magang' as const, row })),
        ...data.freelanceRows.map((row) => ({ section: 'freelance' as const, row })),
      ];
      for (const t of targets) {
        for (const item of combinedRows) {
          if (item.section === t.section && item.row.id === t.memberId) continue;
          const existingCode = (item.row.cells[t.dateStr] || '').trim().toUpperCase();
          if (existingCode && doShiftsConflictOnSameDay(existingCode, code, shiftLegend)) {
            conflicts.push({
              target: t,
              owner: item.row,
              ownerSection: item.section,
              existingCode,
            });
          }
        }
      }

      if (conflicts.length > 0) {
        if (targets.length === 1) {
          const target = targets[0];
          const conflictSummary = conflicts
            .map((c) => {
              const secSuffix =
                c.ownerSection !== target.section
                  ? ` (${c.ownerSection === 'magang' ? 'Magang' : 'Freelance'})`
                  : '';
              return `${c.owner.name}${secSuffix} [${c.existingCode}]`;
            })
            .join(', ');
          const ok = await showConfirm(
            `Pindahkan shift ${jobLabel}?`,
            `Di tanggal ${target.dateStr}, slot shift ${jobLabel} yang sama/tumpang tindih dengan ${code} sudah diisi oleh ${conflictSummary}. Pindahkan ke ${target.memberName} (${code})?`,
            'Ya, Pindahkan'
          );
          if (!ok) return;

          for (const c of conflicts) {
            const clearMap =
              c.ownerSection === 'magang' ? clearUpdatesMagang : clearUpdatesFreelance;
            if (!clearMap.has(c.owner.id)) clearMap.set(c.owner.id, new Set());
            clearMap.get(c.owner.id)!.add(target.dateStr);
          }
          transferNotice = `Tugas ${jobLabel} (${target.dateStr.slice(-2)}) dipindahkan ke ${target.memberName} (${code})`;
        } else {
          const preview = conflicts
            .slice(0, 3)
            .map((c) => `${c.target.dateStr.slice(-2)} (${c.owner.name}: ${c.existingCode})`)
            .join(', ');
          setErrorMsg(
            `Aturan jadwal: shift ${jobLabel} (${code}) bentrok di tanggal ${preview}.`
          );
          return;
        }
      }
    }

    const magangUpdates = new Map<string, Set<string>>();
    const freelanceUpdates = new Map<string, Set<string>>();

    for (const t of targets) {
      const map = t.section === 'magang' ? magangUpdates : freelanceUpdates;
      if (!map.has(t.memberId)) map.set(t.memberId, new Set());
      map.get(t.memberId)!.add(t.dateStr);
    }

    const patchRows = (
      rows: ScheduleMember[],
      updateMap: Map<string, Set<string>>,
      clearMap: Map<string, Set<string>>
    ) => {
      if (updateMap.size === 0 && clearMap.size === 0) return rows;
      return rows.map((row) => {
        const setDates = updateMap.get(row.id);
        const clearDates = clearMap.get(row.id);
        if (!setDates && !clearDates) return row;
        const nextCells = { ...row.cells };
        if (clearDates) {
          for (const ds of clearDates) {
            delete nextCells[ds];
          }
        }
        if (setDates) {
          for (const ds of setDates) {
            if (code) nextCells[ds] = code;
            else delete nextCells[ds];
          }
        }
        return { ...row, cells: nextCells };
      });
    };

    const nextData: MonthlyScheduleData = {
      ...data,
      magangRows: patchRows(data.magangRows, magangUpdates, clearUpdatesMagang),
      freelanceRows: patchRows(data.freelanceRows, freelanceUpdates, clearUpdatesFreelance),
    };

    setPickerTargets([]);
    setSelectedCells({});

    const notice =
      transferNotice ||
      (targets.length === 1
        ? code
          ? `${targets[0].memberName} (${targets[0].dateStr.slice(-2)}) -> ${code}`
          : 'Sel dikosongkan'
        : code
        ? `${targets.length} kotak -> ${code}`
        : `${targets.length} kotak dikosongkan`);

    await persistSchedule(nextData, notice);
  };

  const handleReorderMember = async (
    section: 'magang' | 'freelance',
    sourceId: string,
    targetId: string
  ) => {
    setDragRowInfo(null);
    setDragOverRowInfo(null);
    if (!editUnlocked || !sourceId || !targetId || sourceId === targetId) return;

    const list = section === 'magang' ? [...data.magangRows] : [...data.freelanceRows];
    const fromIdx = list.findIndex((m) => m.id === sourceId);
    const toIdx = list.findIndex((m) => m.id === targetId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;

    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);

    setSelectedCells({});
    setSelectionAnchor(null);

    const nextData: MonthlyScheduleData = {
      ...data,
      magangRows: section === 'magang' ? list : data.magangRows,
      freelanceRows: section === 'freelance' ? list : data.freelanceRows,
    };

    await persistSchedule(nextData, `Urutan ${moved.name} dipindahkan`, true);
  };

  const handleSaveMemberStyle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberEditor || !editUnlocked) return;
    const cleanName = memberEditor.name.trim();
    if (!cleanName) return;

    const patchList = (rows: ScheduleMember[]) =>
      rows.map((m) =>
        m.id === memberEditor.id
          ? {
              ...m,
              name: cleanName,
              userId: memberEditor.userId.trim() || undefined,
              userEmail: memberEditor.userEmail.trim().toLowerCase() || undefined,
              nameBgColor: memberEditor.nameBgColor || undefined,
              nameTextColor: memberEditor.nameBgColor
                ? memberEditor.nameTextColor || '#FFFFFF'
                : undefined,
            }
          : m
      );

    const nextData: MonthlyScheduleData = {
      ...data,
      magangRows:
        memberEditor.section === 'magang' ? patchList(data.magangRows) : data.magangRows,
      freelanceRows:
        memberEditor.section === 'freelance' ? patchList(data.freelanceRows) : data.freelanceRows,
    };

    const labelNotice = memberEditor.nameBgColor
      ? `Warna & nama ${cleanName} disimpan`
      : `Nama ${cleanName} diperbarui`;
    setMemberEditor(null);
    await persistSchedule(nextData, labelNotice, true);
  };

  const handleToggleRedDate = async (dateStr: string) => {
    if (!editUnlocked) return;
    const prevRed = data.redDates;
    const exists = prevRed.includes(dateStr);
    const makeRed = !exists;
    const nextRed = makeRed
      ? Array.from(new Set([...prevRed, dateStr])).sort()
      : prevRed.filter((d) => d !== dateStr);

    setData((prev) => ({ ...prev, redDates: nextRed }));
    setErrorMsg(null);
    try {
      const res = await fetch('/api/schedule/board', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle_red_date', dateStr, makeRed }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || 'Gagal memperbarui status tanggal merah');
      }
      if (json.schedule) {
        const merged = mergeScheduleWithRoster(json.schedule, rosterRef.current);
        setData(merged);
        const ch = broadcastChannelRef.current;
        await ch
          ?.send({
            type: 'broadcast',
            event: 'schedule_updated',
            payload: { type: 'schedule', month: merged.month, schedule: merged },
          })
          .catch(() => {});
      }
      if (Array.isArray(json.logs)) setAuditLogs(json.logs);
      if (Array.isArray(json.invalidAttendances)) setInvalidAttendances(json.invalidAttendances);
      setSaveNotice(
        makeRed
          ? `Tanggal ${dateStr} ditandai merah (sinkron Libur)`
          : `Tanggal merah ${dateStr} dihapus`
      );
      setTimeout(() => setSaveNotice(null), 2500);
    } catch (err: unknown) {
      setData((prev) => ({ ...prev, redDates: prevRed }));
      setErrorMsg(
        err instanceof Error ? err.message : 'Gagal memperbarui status tanggal merah'
      );
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addTargetSection || !editUnlocked) return;
    const cleanName = newMemberName.trim();
    if (!cleanName) return;

    const newMember: ScheduleMember = {
      id: `${addTargetSection}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      roleOrArea: addTargetSection === 'freelance' ? 'Freelance' : 'Magang',
      cells: {},
      ...(newMemberUserId ? { userId: newMemberUserId } : {}),
      ...(newMemberEmail ? { userEmail: newMemberEmail } : {}),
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
    setNewMemberUserId('');
    setNewMemberEmail('');
    await persistSchedule(nextData, `${cleanName} ditambahkan`, true);
  };

  const handleDeleteMember = async (section: 'magang' | 'freelance', member: ScheduleMember) => {
    if (!editUnlocked) return;
    const ok = await showConfirm(
      `Hapus ${member.name}?`,
      `Baris jadwal atas nama ${member.name} akan dihapus dari daftar jadwal.`,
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
    await persistSchedule(nextData, `${member.name} dihapus`, true);
  };

  const handleResetMonthDefault = async () => {
    if (!editUnlocked) return;
    const ok = await showConfirm(
      `Reset jadwal ${formatMonthTitleID(selectedMonth)}?`,
      'Semua isian sel di bulan ini akan dikembalikan ke template bawaan (urutan & warna nama tetap dipertahankan).',
      'Ya, Reset',
      true
    );
    if (!ok) return;
    const fresh = createDefaultScheduleForMonth(selectedMonth);
    const keepRoster = rosterRef.current || extractRosterFromSchedule(data);
    await persistSchedule(
      mergeScheduleWithRoster(fresh, keepRoster),
      'Isian jadwal bulan ini direset'
    );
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
        `Impor Excel sukses (${json.counts?.magang || 0} Magang, ${json.counts?.freelance || 0} Freelance)`,
        Boolean(imported.magangRows?.length || imported.freelanceRows?.length)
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
        body: JSON.stringify({ ...data, shiftLegend }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'Gagal export Excel');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Jadwal_Piket_${selectedMonth}.xlsx`;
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
    return rows.filter((r) => r.name.toLowerCase().includes(normalizedQuery));
  };

  const filteredMagang = filterMembers(data.magangRows);
  const filteredFreelance = filterMembers(data.freelanceRows);

  // Gabungan Magang + Freelance untuk cek duplikat tugas & kelengkapan kerja harian
  const duplicateCellKeys = new Set<string>();
  const incompleteDays: Array<{
    dateStr: string;
    dayNum: number;
    shortDay: string;
    isRedDate: boolean;
    missingJobs: string[];
    duplicates: Array<{ code: string; owners: string[] }>;
    filledSummary: Array<{ name: string; code: string }>;
  }> = [];

  {
    const combinedMembers: Array<{ section: 'magang' | 'freelance'; row: ScheduleMember }> = [
      ...data.magangRows.map((row) => ({ section: 'magang' as const, row })),
      ...data.freelanceRows.map((row) => ({ section: 'freelance' as const, row })),
    ];

    for (const col of columns) {
      let hasMarketer = false;
      let hasQontak = false;
      let hasTicket = false;
      const dayEntries: Array<{
        key: string;
        name: string;
        code: string;
        cat: ReturnType<typeof getShiftCategory>;
      }> = [];
      const filledSummary: Array<{ name: string; code: string }> = [];

      for (const item of combinedMembers) {
        const c = (item.row.cells[col.dateStr] || '').trim().toUpperCase();
        if (!c || c === 'L') continue;

        filledSummary.push({ name: item.row.name, code: c });
        const subCodes = splitScheduleCellCodes(c);
        for (const sub of subCodes) {
          const cat = getShiftCategory(sub, shiftLegend);
          if (cat === 'marketer') hasMarketer = true;
          else if (cat === 'qontak') hasQontak = true;
          else if (cat === 'ticket') hasTicket = true;

          dayEntries.push({
            key: makeCellKey(item.section, item.row.id, col.dateStr),
            name: item.row.name,
            code: sub,
            cat,
          });
        }
      }

      const conflictBuckets = new Map<string, Array<{ key: string; label: string }>>();
      for (let i = 0; i < dayEntries.length; i++) {
        for (let j = i + 1; j < dayEntries.length; j++) {
          const a = dayEntries[i];
          const b = dayEntries[j];
          if (!doShiftsConflictOnSameDay(a.code, b.code, shiftLegend)) continue;

          duplicateCellKeys.add(a.key);
          duplicateCellKeys.add(b.key);
          const groupName = getShiftCategoryLabel(a.cat, a.code);
          if (!conflictBuckets.has(groupName)) conflictBuckets.set(groupName, []);
          const list = conflictBuckets.get(groupName)!;
          if (!list.some((x) => x.key === a.key)) {
            list.push({ key: a.key, label: `${a.name} (${a.code})` });
          }
          if (!list.some((x) => x.key === b.key)) {
            list.push({ key: b.key, label: `${b.name} (${b.code})` });
          }
        }
      }

      const duplicates: Array<{ code: string; owners: string[] }> = Array.from(
        conflictBuckets.entries()
      ).map(([groupLabel, holders]) => ({
        code: groupLabel,
        owners: holders.map((h) => h.label),
      }));

      const missingJobs: string[] = [];
      if (!hasMarketer) missingJobs.push('Marketer');
      if (!hasQontak) missingJobs.push('Qontak');
      if (!hasTicket) missingJobs.push('Ticket');

      if (missingJobs.length > 0 || duplicates.length > 0) {
        incompleteDays.push({
          dateStr: col.dateStr,
          dayNum: col.dayNum,
          shortDay: col.shortDay,
          isRedDate: col.isRedDate,
          missingJobs,
          duplicates,
          filledSummary,
        });
      }
    }
  }

  const auditByDateMap = useMemo(() => {
    const map = new Map<
      string,
      Array<{
        id: string;
        createdAt: string;
        actorName: string;
        category: ScheduleAuditLogEntry['category'];
        summary: string;
        dateChanges: ScheduleAuditChangeItem[];
      }>
    >();

    const addEntryForDate = (
      dateStr: string,
      log: ScheduleAuditLogEntry,
      dateChanges: ScheduleAuditChangeItem[]
    ) => {
      if (!dateStr) return;
      const list = map.get(dateStr) || [];
      if (list.some((item) => item.id === log.id)) return;
      list.push({
        id: log.id,
        createdAt: log.createdAt,
        actorName: log.actorName,
        category: log.category,
        summary: log.summary,
        dateChanges,
      });
      map.set(dateStr, list);
    };

    for (const log of auditLogs) {
      const byDate = new Map<string, ScheduleAuditChangeItem[]>();
      if (Array.isArray(log.changes)) {
        for (const ch of log.changes) {
          if (!ch?.dateStr) continue;
          const arr = byDate.get(ch.dateStr) || [];
          arr.push(ch);
          byDate.set(ch.dateStr, arr);
        }
      }
      for (const [dateStr, dateChanges] of byDate.entries()) {
        addEntryForDate(dateStr, log, dateChanges);
      }
      if (Array.isArray(log.dates)) {
        for (const dateStr of log.dates) {
          addEntryForDate(dateStr, log, byDate.get(dateStr) || []);
        }
      }
      const dateMatches = log.summary.match(/\b20\d{2}-\d{2}-\d{2}\b/g);
      if (dateMatches) {
        for (const dateStr of dateMatches) {
          addEntryForDate(dateStr, log, byDate.get(dateStr) || []);
        }
      }
    }

    return map;
  }, [auditLogs]);

  const cancelHideDateHeaderTooltip = useCallback(() => {
    if (hideDateTooltipTimeoutRef.current) {
      clearTimeout(hideDateTooltipTimeoutRef.current);
      hideDateTooltipTimeoutRef.current = null;
    }
  }, []);

  const showDateHeaderTooltip = useCallback(
    (
      col: { dateStr: string; shortDay: string; dayNum: number; isRedDate: boolean },
      el: HTMLElement
    ) => {
      cancelHideDateHeaderTooltip();
      const rect = el.getBoundingClientRect();
      setHoveredDateTooltip({
        dateStr: col.dateStr,
        shortDay: col.shortDay,
        dayNum: col.dayNum,
        isRedDate: col.isRedDate,
        left: rect.left + rect.width / 2,
        top: rect.bottom,
      });
    },
    [cancelHideDateHeaderTooltip]
  );

  const hideDateHeaderTooltip = useCallback(
    (dateStr: string) => {
      cancelHideDateHeaderTooltip();
      hideDateTooltipTimeoutRef.current = setTimeout(() => {
        setHoveredDateTooltip((prev) => (prev?.dateStr === dateStr ? null : prev));
        hideDateTooltipTimeoutRef.current = null;
      }, 180);
    },
    [cancelHideDateHeaderTooltip]
  );

  useEffect(() => {
    return () => {
      if (hideDateTooltipTimeoutRef.current) {
        clearTimeout(hideDateTooltipTimeoutRef.current);
      }
    };
  }, []);

  const renderMatrixTable = (
    section: 'magang' | 'freelance',
    title: string,
    rows: ScheduleMember[]
  ) => {
    const summaryColCount = section === 'magang' ? 4 : 3;
    const hideNoCol = isMobileViewport;
    const stickyNoWidth = 36;
    const stickyNameWidth = isMobileViewport ? 104 : isTabletViewport ? 128 : 160;
    const stickyNameLeft = hideNoCol ? 0 : stickyNoWidth;
    const dateColWidth = isMobileViewport ? 42 : 44;
    const leftStickyColsCount = hideNoCol ? 1 : 2;

    const footerConfigs =
      section === 'magang'
        ? [
            {
              key: 'sum-m2',
              label: 'Jumlah Marketer (M1/M2/M1-2) per hari',
              textColor: 'text-purple-700 dark:text-purple-300',
              codes: new Set(['M1', 'M2', 'M1-2']),
              sourceRows: data.magangRows,
              maxOnePerDay: true,
            },
            {
              key: 'sum-q2',
              label: 'Jumlah Qontak (Q1/Q2/Q1-2) per hari',
              textColor: 'text-blue-800 dark:text-blue-300',
              codes: new Set(['Q1', 'Q2', 'Q1-2']),
              sourceRows: data.magangRows,
              maxOnePerDay: true,
            },
            {
              key: 'sum-t2',
              label: 'Jumlah Ticket (T1/T2/T1-2) per hari',
              textColor: 'text-emerald-700 dark:text-emerald-300',
              codes: new Set(['T1', 'T2', 'T1-2']),
              sourceRows: data.magangRows,
              maxOnePerDay: true,
            },
          ]
        : [
            {
              key: 'sum-fq',
              label: 'Jumlah Qontak (Q1/Q2/Q1-2) per hari',
              textColor: 'text-sky-700 dark:text-sky-300',
              codes: new Set(['Q1', 'Q2', 'Q1-2']),
              sourceRows: data.freelanceRows,
              maxOnePerDay: false,
            },
            {
              key: 'sum-ft',
              label: 'Jumlah Ticket (T1/T2/T1-2) per hari',
              textColor: 'text-emerald-700 dark:text-emerald-300',
              codes: new Set(['T1', 'T2', 'T1-2']),
              sourceRows: data.freelanceRows,
              maxOnePerDay: true,
            },
          ];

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
          </div>

          {editUnlocked && (
            <button
              type="button"
              onClick={() => {
                setAddTargetSection(section);
                setNewMemberName('');
              }}
              className="self-start sm:self-auto shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah {section === 'magang' ? 'Magang' : 'Freelance'}</span>
            </button>
          )}
        </div>

        {/* Scrollable Excel-style Matrix (sinkron scroll horizontal & lebar kolom lurus antar tabel) */}
        <div
          ref={(el) => {
            scrollContainersRef.current[section] = el;
          }}
          onScroll={(e) => handleSyncTableScroll(section, e.currentTarget.scrollLeft)}
          className="overflow-x-auto"
        >
          <table
            onMouseLeave={() => setHoveredCell(null)}
            className="w-max table-fixed border-separate border-spacing-0 text-[11px] select-none"
          >
            <colgroup>
              {!hideNoCol && <col style={{ width: stickyNoWidth }} />}
              <col style={{ width: stickyNameWidth }} />
              {visibleColumns.map((col) => (
                <col key={`col-${section}-${col.dateStr}`} style={{ width: dateColWidth }} />
              ))}
              {section === 'magang' ? (
                <>
                  <col style={{ width: 48 }} />
                  <col style={{ width: 48 }} />
                  <col style={{ width: 48 }} />
                  <col style={{ width: 52 }} />
                </>
              ) : (
                <>
                  <col style={{ width: 62 }} />
                  <col style={{ width: 72 }} />
                  <col style={{ width: 62 }} />
                </>
              )}
              {editUnlocked && <col style={{ width: 44 }} />}
            </colgroup>
            <thead>
              {/* Row 1: Month header */}
              <tr className="bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200">
                {!hideNoCol && (
                  <th
                    rowSpan={3}
                    style={{ width: stickyNoWidth, minWidth: stickyNoWidth, maxWidth: stickyNoWidth }}
                    className="sticky left-0 z-20 box-border bg-slate-100 dark:bg-slate-800 border-r border-b border-t border-slate-200 dark:border-slate-700 px-1 py-1.5 text-center font-bold"
                  >
                    No
                  </th>
                )}
                <th
                  rowSpan={3}
                  style={{
                    left: stickyNameLeft,
                    width: stickyNameWidth,
                    minWidth: stickyNameWidth,
                    maxWidth: stickyNameWidth,
                  }}
                  className="sticky z-20 box-border bg-slate-100 dark:bg-slate-800 border-r border-b border-t border-slate-200 dark:border-slate-700 px-2 sm:px-3 py-1.5 text-left font-bold shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)]"
                >
                  Nama
                </th>

                <th
                  colSpan={visibleColumns.length}
                  className="border border-slate-200 dark:border-slate-700 px-2 py-1 text-center font-bold bg-blue-100 dark:bg-blue-950/70 text-blue-900 dark:text-blue-200"
                >
                  {viewMode === 'weekly'
                    ? `${formatMonthTitleID(selectedMonth).toUpperCase()} • MINGGU ${clampedWeekIdx + 1}`
                    : formatMonthTitleID(selectedMonth).toUpperCase()}
                </th>

                {section === 'magang' ? (
                  <>
                    <th
                      rowSpan={3}
                      title="Total tugas Marketer (M1, M2, M1-2)"
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[44px] text-center font-bold bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-200"
                    >
                      M
                    </th>
                    <th
                      rowSpan={3}
                      title="Total tugas Qontak (Q1, Q2, Q1-2)"
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[44px] text-center font-bold bg-blue-50 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200"
                    >
                      Q
                    </th>
                    <th
                      rowSpan={3}
                      title="Total tugas Ticket (T1, T2, T1-2)"
                      className="border border-slate-200 dark:border-slate-700 px-2 py-1 min-w-[44px] text-center font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200"
                    >
                      T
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
                {visibleColumns.map((col) => {
                  const isToday = col.dateStr === todayStr;
                  const isHoveredCol =
                    hoveredCell?.section === section && hoveredCell?.dateStr === col.dateStr;
                  return (
                    <th
                      key={`day-${section}-${col.dateStr}`}
                      onMouseEnter={(e) => showDateHeaderTooltip(col, e.currentTarget)}
                      onMouseLeave={() => hideDateHeaderTooltip(col.dateStr)}
                      style={{ width: dateColWidth, minWidth: dateColWidth, maxWidth: dateColWidth }}
                      className={`box-border border border-slate-200 dark:border-slate-700 px-1 py-0.5 text-center font-semibold transition-colors ${
                        isToday
                          ? 'bg-emerald-200 dark:bg-emerald-800/80 text-emerald-950 dark:text-emerald-100'
                          : col.isRedDate
                          ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                          : isHoveredCol
                          ? 'bg-sky-100 dark:bg-sky-900/50 text-sky-900 dark:text-sky-100'
                          : ''
                      } ${isHoveredCol ? 'ring-2 ring-inset ring-sky-400 brightness-110' : ''}`}
                    >
                      {col.shortDay}
                    </th>
                  );
                })}
              </tr>

              {/* Row 3: Date numbers (clickable to toggle red holiday + hover audit history) */}
              <tr>
                {visibleColumns.map((col) => {
                  const isToday = col.dateStr === todayStr;
                  const isHoveredCol =
                    hoveredCell?.section === section && hoveredCell?.dateStr === col.dateStr;
                  const hasDateHistory = auditByDateMap.has(col.dateStr);
                  return (
                    <th
                      key={`num-${section}-${col.dateStr}`}
                      data-schedule-col={col.dateStr}
                      onClick={() => handleToggleRedDate(col.dateStr)}
                      onMouseEnter={(e) => showDateHeaderTooltip(col, e.currentTarget)}
                      onMouseLeave={() => hideDateHeaderTooltip(col.dateStr)}
                      style={{ width: dateColWidth, minWidth: dateColWidth, maxWidth: dateColWidth }}
                      className={`box-border border border-slate-200 dark:border-slate-700 px-1 py-1 text-center font-extrabold transition ${
                        editUnlocked ? 'cursor-pointer hover:opacity-85' : ''
                      } ${
                        isToday
                          ? `bg-emerald-500 text-white ${
                              isHoveredCol ? '' : 'ring-1 ring-inset ring-emerald-300'
                            }`
                          : col.isRedDate
                          ? 'bg-red-600 text-white'
                          : 'bg-yellow-300 dark:bg-amber-400/90 text-slate-900'
                      } ${isHoveredCol ? 'ring-2 ring-inset ring-sky-400 brightness-110' : ''}`}
                    >
                      <span className="relative inline-flex items-center justify-center w-full">
                        <span>{col.dayNum}</span>
                        {hasDateHistory && (
                          <span
                            className="absolute -top-0.5 right-0 w-1.5 h-1.5 rounded-full bg-sky-500 ring-1 ring-white dark:ring-slate-900"
                            aria-label="Ada riwayat perubahan"
                          />
                        )}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={leftStickyColsCount + visibleColumns.length + summaryColCount + (editUnlocked ? 1 : 0)}
                    className="p-6 text-center text-xs text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-800"
                  >
                    Tidak ada anggota yang cocok dengan pencarian.
                  </td>
                </tr>
              ) : (
                rows.map((member, idx) => {
                  let m2Count = 0;
                  let q2Count = 0;
                  let t2Count = 0;
                  let totalWorkDays = 0;
                  let weekendOrRedDays = 0;
                  let weekdayWorkDays = 0;

                  columns.forEach((col) => {
                    const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
                    if (col.dateStr.startsWith(`${selectedMonth}-`) && code) {
                      for (const sub of splitScheduleCellCodes(code)) {
                        const cat = getShiftCategory(sub, shiftLegend);
                        const weight = getShiftScoreWeight(sub);
                        if (cat === 'marketer') m2Count += weight;
                        if (cat === 'qontak') q2Count += weight;
                        if (cat === 'ticket') t2Count += weight;
                      }
                      if (code !== 'L') {
                        totalWorkDays++;
                        if (col.isRedDate) weekendOrRedDays++;
                        else weekdayWorkDays++;
                      }
                    }
                  });

                  const isDraggingRow =
                    dragRowInfo?.section === section && dragRowInfo?.id === member.id;
                  const isDragOverRow =
                    dragOverRowInfo?.section === section &&
                    dragOverRowInfo?.id === member.id &&
                    dragRowInfo?.id !== member.id;
                  const isHoveredRow =
                    hoveredCell?.section === section && hoveredCell?.rowIdx === idx;

                  return (
                    <tr
                      key={member.id}
                      onDragOver={(e) => {
                        if (!editUnlocked || !dragRowInfo || dragRowInfo.section !== section) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverRowInfo?.id !== member.id || dragOverRowInfo?.section !== section) {
                          setDragOverRowInfo({ section, id: member.id });
                        }
                      }}
                      onDrop={async (e) => {
                        e.preventDefault();
                        if (!editUnlocked || !dragRowInfo || dragRowInfo.section !== section) return;
                        await handleReorderMember(section, dragRowInfo.id, member.id);
                      }}
                      className={`transition-colors ${
                        isDraggingRow ? 'opacity-45' : ''
                      } ${
                        isDragOverRow
                          ? 'ring-2 ring-inset ring-blue-500 bg-blue-50/70 dark:bg-blue-950/40'
                          : ''
                      }`}
                    >
                      {!hideNoCol && (
                        <td
                          onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                          style={{ width: stickyNoWidth, minWidth: stickyNoWidth, maxWidth: stickyNoWidth }}
                          className={`sticky left-0 z-10 box-border border-r border-b border-slate-200 dark:border-slate-800 px-1 py-1.5 text-center font-semibold text-slate-500 transition-colors ${
                            isHoveredRow
                              ? 'bg-sky-50 dark:bg-slate-800 text-sky-700 dark:text-sky-300'
                              : 'bg-white dark:bg-slate-900'
                          }`}
                        >
                          {idx + 1}
                        </td>
                      )}
                      <td
                        onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                        onClick={() => {
                          if (!editUnlocked) return;
                          setMemberEditor({
                            section,
                            id: member.id,
                            name: member.name,
                            userId: member.userId || '',
                            userEmail: member.userEmail || '',
                            nameBgColor: member.nameBgColor || '',
                            nameTextColor: member.nameTextColor || '#FFFFFF',
                          });
                        }}
                        title={
                          editUnlocked
                            ? `Klik nama "${member.name}" untuk atur akun email (${member.userEmail || 'belum terhubung'}) & warna kelompok`
                            : member.userEmail
                            ? `${member.name} (${member.userEmail})`
                            : member.name
                        }
                        style={{
                          left: stickyNameLeft,
                          width: stickyNameWidth,
                          minWidth: stickyNameWidth,
                          maxWidth: stickyNameWidth,
                          ...(member.nameBgColor
                            ? {
                                backgroundColor: member.nameBgColor,
                                color: member.nameTextColor || '#FFFFFF',
                              }
                            : {}),
                        }}
                        className={`sticky z-10 box-border border-r border-b border-slate-200 dark:border-slate-800 px-2 sm:px-2.5 py-2 sm:py-1.5 font-bold whitespace-nowrap shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)] transition ${
                          member.nameBgColor
                            ? isHoveredRow
                              ? 'brightness-110 ring-1 ring-inset ring-sky-400/70'
                              : ''
                            : isHoveredRow
                            ? 'bg-sky-50 dark:bg-slate-800 text-sky-900 dark:text-sky-100'
                            : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100'
                        } ${editUnlocked ? 'cursor-pointer hover:brightness-110' : ''}`}
                      >
                        <div className="flex items-center gap-1 sm:gap-1.5">
                          {editUnlocked && (
                            <span
                              draggable
                              onClick={(e) => e.stopPropagation()}
                              onDragStart={(e) => {
                                setDragRowInfo({ section, id: member.id });
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', member.id);
                                const trEl = e.currentTarget.closest('tr');
                                if (trEl) {
                                  e.dataTransfer.setDragImage(trEl, 30, 16);
                                }
                              }}
                              onDragEnd={() => {
                                setDragRowInfo(null);
                                setDragOverRowInfo(null);
                              }}
                              title="Tahan & geser untuk ubah urutan"
                              className={`cursor-grab active:cursor-grabbing p-0.5 rounded transition shrink-0 ${
                                member.nameBgColor
                                  ? 'opacity-80 hover:opacity-100'
                                  : 'text-slate-400 hover:text-blue-600 dark:hover:text-blue-400'
                              }`}
                            >
                              <GripVertical className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                            </span>
                          )}
                          <span className="truncate">{member.name}</span>
                          {editUnlocked && !member.userId && (
                            <span
                              className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                              title="Belum terhubung ke akun email terdaftar"
                            />
                          )}
                        </div>
                      </td>

                      {visibleColumns.map((col) => {
                        const colIdx = columns.findIndex((c) => c.dateStr === col.dateStr);
                        const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
                        const splitMetas = getSplitShiftMetas(code, shiftLegend);
                        const isSplitCell = splitMetas.length >= 2;
                        const meta = getShiftMeta(code, shiftLegend);
                        const key = makeCellKey(section, member.id, col.dateStr);
                        const isMultiSelected = Boolean(selectedCells[key]);
                        const isPickerTarget = pickerTargets.some(
                          (t) =>
                            t.section === section &&
                            t.memberId === member.id &&
                            t.dateStr === col.dateStr
                        );
                        const isSelected = isMultiSelected || isPickerTarget;
                        const isDuplicate = duplicateCellKeys.has(key);
                        const isToday = col.dateStr === todayStr;
                        const isHoveredCol =
                          hoveredCell?.section === section && hoveredCell?.dateStr === col.dateStr;
                        const isActiveHover = isHoveredRow && isHoveredCol;

                        return (
                          <td
                            key={`${member.id}-${col.dateStr}`}
                            onMouseDown={(e) => {
                              if (!editUnlocked || e.button !== 0) return;
                              if (e.shiftKey || e.ctrlKey || e.metaKey || multiSelectMode) return;
                              dragStateRef.current = {
                                active: true,
                                moved: false,
                                section,
                                startRowIdx: idx,
                                startColIdx: colIdx,
                                rows,
                              };
                            }}
                            onMouseEnter={() => {
                              setHoveredCell((prev) =>
                                prev?.section === section &&
                                prev?.rowIdx === idx &&
                                prev?.dateStr === col.dateStr
                                  ? prev
                                  : { section, rowIdx: idx, dateStr: col.dateStr }
                              );
                              const drag = dragStateRef.current;
                              if (!drag?.active || drag.section !== section) return;
                              if (drag.startRowIdx !== idx || drag.startColIdx !== colIdx) {
                                drag.moved = true;
                              }
                              if (drag.moved) {
                                setSelectedCells(
                                  buildRectangleSelection(
                                    section,
                                    drag.rows,
                                    drag.startRowIdx,
                                    drag.startColIdx,
                                    idx,
                                    colIdx
                                  )
                                );
                                setSelectionAnchor({
                                  section,
                                  rowIdx: drag.startRowIdx,
                                  colIdx: drag.startColIdx,
                                });
                              }
                            }}
                            onClick={(e) => {
                              if (!editUnlocked) return;
                              if (suppressNextClickRef.current) return;

                              const targetObj: ActiveCellTarget = {
                                section,
                                memberId: member.id,
                                memberName: member.name,
                                dateStr: col.dateStr,
                                currentCode: code,
                              };

                              // Shift + Klik -> Pilih rentang kotak persegi dari titik awal ke kotak ini
                              if (e.shiftKey && selectionAnchor && selectionAnchor.section === section) {
                                const rectMap = buildRectangleSelection(
                                  section,
                                  rows,
                                  selectionAnchor.rowIdx,
                                  selectionAnchor.colIdx,
                                  idx,
                                  colIdx
                                );
                                setSelectedCells(rectMap);
                                return;
                              }

                              // Ctrl/Cmd + Klik atau Mode Pilih Banyak -> Tambah/hapus sel satuan
                              if (e.ctrlKey || e.metaKey || multiSelectMode) {
                                setSelectionAnchor({ section, rowIdx: idx, colIdx });
                                setSelectedCells((prev) => {
                                  const next = { ...prev };
                                  if (next[key]) delete next[key];
                                  else next[key] = targetObj;
                                  return next;
                                });
                                return;
                              }

                              // Klik normal -> ingat titik anchor untuk Shift+Klik berikutnya & buka picker 1 kotak
                              setSelectionAnchor({ section, rowIdx: idx, colIdx });
                              setSelectedCells({});
                              openCellPicker([targetObj]);
                            }}
                            title={`${member.name} • ${col.dateStr}${meta ? ` • ${meta.code} (${meta.label})` : ' • Kosong'}${isDuplicate ? ' • BENTROK di shift yang sama pada tanggal ini' : ''} (Klik = pilih, Shift+Klik / Drag = pilih banyak)`}
                            style={
                              isSplitCell
                                ? {
                                    backgroundImage: `linear-gradient(to bottom right, ${splitMetas[0].bgColor} 48.5%, rgba(255,255,255,0.72) 49.3%, rgba(255,255,255,0.72) 50.7%, ${splitMetas[1].bgColor} 51.5%)`,
                                  }
                                : meta
                                ? { backgroundColor: meta.bgColor, color: meta.textColor }
                                : undefined
                            }
                            className={`border border-slate-200 dark:border-slate-800 p-0 text-center transition ${
                              editUnlocked ? 'cursor-pointer' : ''
                            } ${
                              isSelected
                                ? !meta
                                  ? 'ring-2 ring-inset ring-amber-400 bg-amber-100/60 dark:bg-amber-900/40'
                                  : 'ring-2 ring-inset ring-amber-300 brightness-110'
                                : isDuplicate
                                ? 'ring-2 ring-inset ring-rose-500'
                                : meta
                                ? isActiveHover
                                  ? 'ring-2 ring-inset ring-sky-400 brightness-110'
                                  : isHoveredCol || isHoveredRow
                                  ? 'ring-1 ring-inset ring-sky-400/50'
                                  : ''
                                : isActiveHover
                                ? 'bg-sky-100/90 dark:bg-sky-800/45 ring-2 ring-inset ring-sky-400'
                                : isHoveredCol || isHoveredRow
                                ? 'bg-sky-50/85 dark:bg-sky-900/25'
                                : isToday
                                ? 'bg-emerald-100/70 dark:bg-emerald-950/45'
                                : col.isRedDate
                                ? 'bg-rose-50/75 dark:bg-rose-950/30'
                                : ''
                            }`}
                          >
                            {isSplitCell ? (
                              <span className="relative block w-full min-h-[32px] sm:min-h-[28px] overflow-hidden select-none">
                                <span
                                  style={{ color: splitMetas[0].textColor }}
                                  className="absolute top-[2px] left-[3px] font-extrabold text-[8px] sm:text-[8.5px] leading-none tracking-tight"
                                >
                                  {splitMetas[0].code}
                                </span>
                                <span
                                  style={{ color: splitMetas[1].textColor }}
                                  className="absolute bottom-[2px] right-[3px] font-extrabold text-[8px] sm:text-[8.5px] leading-none tracking-tight"
                                >
                                  {splitMetas[1].code}
                                </span>
                              </span>
                            ) : meta ? (
                              <span className="inline-flex items-center justify-center w-full min-h-[32px] sm:min-h-[26px] px-1 font-extrabold text-[10px] whitespace-nowrap tracking-tight">
                                {meta.code}
                              </span>
                            ) : (
                              <span className="inline-flex items-center justify-center w-full min-h-[32px] sm:min-h-[26px] text-slate-300 dark:text-slate-700 text-[10px]">
                                {editUnlocked ? '·' : ''}
                              </span>
                            )}
                          </td>
                        );
                      })}

                      {section === 'magang' ? (
                        <>
                          <td
                            onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                            className={`border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-purple-50/60 dark:bg-purple-950/20 text-purple-800 dark:text-purple-200 ${
                              isHoveredRow ? 'ring-1 ring-inset ring-sky-400/35' : ''
                            }`}
                          >
                            {m2Count}
                          </td>
                          <td
                            onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                            className={`border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-blue-50/60 dark:bg-blue-950/20 text-blue-900 dark:text-blue-200 ${
                              isHoveredRow ? 'ring-1 ring-inset ring-sky-400/35' : ''
                            }`}
                          >
                            {q2Count}
                          </td>
                          <td
                            onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                            className={`border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-200 ${
                              isHoveredRow ? 'ring-1 ring-inset ring-sky-400/35' : ''
                            }`}
                          >
                            {t2Count}
                          </td>
                          <td
                            onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                            className={`border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-black bg-slate-50 dark:bg-slate-800/60 text-slate-900 dark:text-white ${
                              isHoveredRow ? 'ring-1 ring-inset ring-sky-400/35' : ''
                            }`}
                          >
                            {m2Count + q2Count + t2Count}
                          </td>
                        </>
                      ) : (
                        <>
                          <td
                            onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                            className={`border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-black bg-slate-50 dark:bg-slate-800/60 text-slate-900 dark:text-white ${
                              isHoveredRow ? 'ring-1 ring-inset ring-sky-400/35' : ''
                            }`}
                          >
                            {totalWorkDays}
                          </td>
                          <td
                            onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                            className={`border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-rose-50/50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300 ${
                              isHoveredRow ? 'ring-1 ring-inset ring-sky-400/35' : ''
                            }`}
                          >
                            {weekendOrRedDays}
                          </td>
                          <td
                            onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                            className={`border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-bold bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300 ${
                              isHoveredRow ? 'ring-1 ring-inset ring-sky-400/35' : ''
                            }`}
                          >
                            {weekdayWorkDays}
                          </td>
                        </>
                      )}

                      {editUnlocked && (
                        <td
                          onMouseEnter={() => setHoveredCell({ section, rowIdx: idx, dateStr: '' })}
                          className={`border border-slate-200 dark:border-slate-800 px-1.5 py-1 text-center ${
                            isHoveredRow ? 'bg-sky-50/70 dark:bg-sky-900/20' : ''
                          }`}
                        >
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
              {footerConfigs.map((cfg) => (
                <tr
                  key={cfg.key}
                  className="bg-slate-50 dark:bg-slate-800/70 font-semibold text-slate-700 dark:text-slate-300"
                >
                  <td
                    colSpan={leftStickyColsCount}
                    className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 sm:px-3 py-1.5 text-right italic shadow-[2px_0_5px_-2px_rgba(0,0,0,0.08)] truncate max-w-[140px] sm:max-w-none"
                  >
                    {isMobileViewport ? cfg.label.replace(' per hari', '') : cfg.label}
                  </td>
                  {visibleColumns.map((col) => {
                    const matchedCodes = cfg.sourceRows.flatMap((r) =>
                      splitScheduleCellCodes(r.cells[col.dateStr]).filter((sub) =>
                        cfg.codes.has(sub)
                      )
                    );
                    const count = matchedCodes.length;
                    let hasShiftClash = false;
                    if (cfg.maxOnePerDay && count > 1) {
                      for (let aIdx = 0; aIdx < matchedCodes.length && !hasShiftClash; aIdx++) {
                        for (let bIdx = aIdx + 1; bIdx < matchedCodes.length; bIdx++) {
                          if (
                            doShiftsConflictOnSameDay(
                              matchedCodes[aIdx],
                              matchedCodes[bIdx],
                              shiftLegend
                            )
                          ) {
                            hasShiftClash = true;
                            break;
                          }
                        }
                      }
                    }
                    const isToday = col.dateStr === todayStr;
                    const isHoveredCol =
                      hoveredCell?.section === section && hoveredCell?.dateStr === col.dateStr;
                    const isOverLimit = hasShiftClash;
                    return (
                      <td
                        key={`${cfg.key}-${col.dateStr}`}
                        title={
                          isOverLimit
                            ? `Bentrok shift di ${col.dateStr}: ${matchedCodes.join(', ')}`
                            : undefined
                        }
                        className={`border border-slate-200 dark:border-slate-700 px-1 py-1 text-center font-bold transition-colors ${
                          isOverLimit
                            ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 font-black'
                            : `${cfg.textColor} ${
                                isHoveredCol
                                  ? 'bg-sky-100/70 dark:bg-sky-900/35'
                                  : isToday
                                  ? 'bg-emerald-100/60 dark:bg-emerald-950/40'
                                  : col.isRedDate
                                  ? 'bg-rose-50/70 dark:bg-rose-950/25'
                                  : ''
                              }`
                        }`}
                      >
                        {count > 0 ? count : ''}
                      </td>
                    );
                  })}
                  <td colSpan={summaryColCount + (editUnlocked ? 1 : 0)} className="border border-slate-200 dark:border-slate-700" />
                </tr>
              ))}
            </tfoot>
          </table>
        </div>
      </div>
    );
  };

  const renderWeeklyBar = () => {
    const startCol = visibleColumns[0];
    const endCol = visibleColumns[visibleColumns.length - 1];
    const rangeLabel =
      startCol && endCol ? `Tgl ${startCol.dayNum} – ${endCol.dayNum}` : '';
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center justify-between sm:justify-start gap-2">
          <button
            type="button"
            disabled={clampedWeekIdx <= 0}
            onClick={() => setSelectedWeekIdx((w) => Math.max(0, w - 1))}
            className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-35 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
            title="Minggu Sebelumnya"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="text-center sm:text-left">
            <p className="text-xs font-extrabold text-slate-900 dark:text-white">
              Minggu ke-{clampedWeekIdx + 1}{' '}
              <span className="font-semibold text-slate-500 dark:text-slate-400">
                ({rangeLabel})
              </span>
            </p>
          </div>
          <button
            type="button"
            disabled={clampedWeekIdx >= totalWeeks - 1}
            onClick={() => setSelectedWeekIdx((w) => Math.min(totalWeeks - 1, w + 1))}
            className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-35 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
            title="Minggu Berikutnya"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {Array.from({ length: totalWeeks }, (_, idx) => {
            const wCols = columns.slice(idx * 7, idx * 7 + 7);
            const hasToday = wCols.some((c) => c.dateStr === todayStr);
            const isActive = clampedWeekIdx === idx;
            return (
              <button
                key={`week-pill-${idx}`}
                type="button"
                onClick={() => setSelectedWeekIdx(idx)}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-bold whitespace-nowrap transition cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-xs'
                    : hasToday
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                M{idx + 1}
                {wCols[0] && wCols[wCols.length - 1]
                  ? ` (${wCols[0].dayNum}-${wCols[wCols.length - 1].dayNum})`
                  : ''}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderDailyView = () => {
    const activeColIndex = Math.max(
      0,
      columns.findIndex((c) => c.dateStr === selectedDayStr)
    );
    const activeCol = columns[activeColIndex] || columns[0];
    if (!activeCol) return null;

    const activeDateStr = activeCol.dateStr;
    const isToday = activeDateStr === todayStr;
    const incompleteForDay = incompleteDays.find((d) => d.dateStr === activeDateStr);

    const dayPiketBadges: Array<{ name: string; code: string; meta: ShiftCodeMeta | null }> = [];
    for (const row of [...data.magangRows, ...data.freelanceRows]) {
      const code = (row.cells[activeDateStr] || '').trim().toUpperCase();
      if (!code || code === 'L') continue;
      dayPiketBadges.push({
        name: row.name,
        code,
        meta: getShiftMeta(code, shiftLegend),
      });
    }

    const renderDailySection = (
      section: 'magang' | 'freelance',
      title: string,
      rows: ScheduleMember[]
    ) => (
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="px-4 py-3 bg-slate-900 dark:bg-slate-950 text-white flex items-center justify-between gap-2 border-b border-slate-800">
          <div className="min-w-0">
            <h2 className="text-xs sm:text-sm font-extrabold tracking-tight flex items-center gap-2">
              {section === 'magang' ? (
                <Users className="w-4 h-4 text-purple-400 shrink-0" />
              ) : (
                <Briefcase className="w-4 h-4 text-cyan-400 shrink-0" />
              )}
              <span className="truncate">{title}</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/10 text-slate-200 shrink-0">
                {rows.length} orang
              </span>
            </h2>
          </div>

          {editUnlocked && (
            <button
              type="button"
              onClick={() => {
                setAddTargetSection(section);
                setNewMemberName('');
              }}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah</span>
            </button>
          )}
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
          {rows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 dark:text-slate-500">
              Tidak ada anggota yang cocok dengan pencarian.
            </div>
          ) : (
            rows.map((member, idx) => {
              const code = (member.cells[activeDateStr] || '').trim().toUpperCase();
              const splitMetas = getSplitShiftMetas(code, shiftLegend);
              const isSplitCell = splitMetas.length >= 2;
              const meta = getShiftMeta(code, shiftLegend);
              const cellKey = makeCellKey(section, member.id, activeDateStr);
              const isDuplicate = duplicateCellKeys.has(cellKey);

              let m2Count = 0;
              let q2Count = 0;
              let t2Count = 0;
              let workDays = 0;
              columns.forEach((col) => {
                const c = (member.cells[col.dateStr] || '').trim().toUpperCase();
                if (!col.dateStr.startsWith(`${selectedMonth}-`) || !c) return;
                for (const sub of splitScheduleCellCodes(c)) {
                  const cat = getShiftCategory(sub, shiftLegend);
                  const weight = getShiftScoreWeight(sub);
                  if (cat === 'marketer') m2Count += weight;
                  if (cat === 'qontak') q2Count += weight;
                  if (cat === 'ticket') t2Count += weight;
                }
                if (c !== 'L') workDays++;
              });

              return (
                <div
                  key={`daily-${section}-${member.id}`}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition"
                >
                  <div
                    onClick={() => {
                      if (!editUnlocked) return;
                      setMemberEditor({
                        section,
                        id: member.id,
                        name: member.name,
                        userId: member.userId || '',
                        userEmail: member.userEmail || '',
                        nameBgColor: member.nameBgColor || '',
                        nameTextColor: member.nameTextColor || '#FFFFFF',
                      });
                    }}
                    className={`flex items-center gap-2.5 min-w-0 flex-1 ${
                      editUnlocked ? 'cursor-pointer' : ''
                    }`}
                  >
                    <span className="text-[11px] font-bold text-slate-400 w-5 text-center shrink-0">
                      {idx + 1}
                    </span>
                    <span
                      style={
                        member.nameBgColor
                          ? { backgroundColor: member.nameBgColor }
                          : undefined
                      }
                      className={`w-2.5 h-8 rounded-full shrink-0 ${
                        member.nameBgColor ? '' : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                        <span className="truncate">{member.name}</span>
                        {member.userEmail ? (
                          <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400 truncate hidden sm:inline">
                            • {member.userEmail}
                          </span>
                        ) : editUnlocked ? (
                          <span className="text-[10px] font-semibold text-amber-500 shrink-0">
                            (Belum link email)
                          </span>
                        ) : null}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {section === 'magang'
                          ? `Bulan ini: M=${m2Count} • Q=${q2Count} • T=${t2Count}`
                          : `Bulan ini: ${workDays} hari kerja`}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={!editUnlocked}
                      onClick={() => {
                        if (!editUnlocked) return;
                        openCellPicker([
                          {
                            section,
                            memberId: member.id,
                            memberName: member.name,
                            dateStr: activeDateStr,
                            currentCode: code,
                          },
                        ]);
                      }}
                      style={
                        isSplitCell
                          ? {
                              backgroundImage: `linear-gradient(to bottom right, ${splitMetas[0].bgColor} 48.5%, rgba(255,255,255,0.72) 49.3%, rgba(255,255,255,0.72) 50.7%, ${splitMetas[1].bgColor} 51.5%)`,
                            }
                          : meta
                          ? { backgroundColor: meta.bgColor, color: meta.textColor }
                          : undefined
                      }
                      className={`min-w-[82px] min-h-[38px] rounded-xl text-xs font-extrabold border transition flex items-center justify-center overflow-hidden ${
                        isSplitCell ? 'relative p-0' : 'px-3 py-1.5 gap-1'
                      } ${
                        isDuplicate
                          ? 'ring-2 ring-rose-500 border-rose-500'
                          : meta
                          ? 'border-transparent shadow-2xs'
                          : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500'
                      } ${editUnlocked ? 'cursor-pointer active:scale-95' : 'cursor-default opacity-90'}`}
                      title={editUnlocked ? `Ketuk untuk pilih shift ${member.name}` : member.name}
                    >
                      {isSplitCell ? (
                        <span className="relative block w-[82px] h-[38px]">
                          <span
                            style={{ color: splitMetas[0].textColor }}
                            className="absolute top-[4px] left-[7px] text-[10px] font-extrabold leading-none"
                          >
                            {splitMetas[0].code}
                          </span>
                          <span
                            style={{ color: splitMetas[1].textColor }}
                            className="absolute bottom-[4px] right-[7px] text-[10px] font-extrabold leading-none"
                          >
                            {splitMetas[1].code}
                          </span>
                        </span>
                      ) : (
                        <span>{meta ? meta.code : editUnlocked ? '+ Shift' : '-'}</span>
                      )}
                    </button>

                    {editUnlocked && (
                      <button
                        type="button"
                        onClick={() => handleDeleteMember(section, member)}
                        title={`Hapus ${member.name}`}
                        className="p-2 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    );

    return (
      <div className="space-y-4">
        {/* Daily Date Strip & Navigator */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={activeColIndex <= 0}
              onClick={() => {
                const prev = columns[activeColIndex - 1];
                if (prev) setSelectedDayStr(prev.dateStr);
              }}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-35 cursor-pointer"
              title="Hari Sebelumnya"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="text-center min-w-0 flex-1">
              <div className="flex items-center justify-center gap-1.5 flex-wrap">
                <span className="text-sm sm:text-base font-black text-slate-900 dark:text-white capitalize">
                  {activeCol.shortDay}, {activeCol.dayNum} {formatMonthTitleID(selectedMonth)}
                </span>
                {isToday && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500 text-white">
                    Hari Ini
                  </span>
                )}
                {activeCol.isRedDate && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-600 text-white">
                    Libur/Merah
                  </span>
                )}
              </div>
              {editUnlocked && (
                <button
                  type="button"
                  onClick={() => handleToggleRedDate(activeDateStr)}
                  className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline mt-0.5 cursor-pointer"
                >
                  {activeCol.isRedDate ? 'Jadikan Hari Kerja Normal' : 'Tandai Sebagai Tanggal Merah'}
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={activeColIndex >= columns.length - 1}
              onClick={() => {
                const next = columns[activeColIndex + 1];
                if (next) setSelectedDayStr(next.dateStr);
              }}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-35 cursor-pointer"
              title="Hari Berikutnya"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* Horizontal Scroll Date Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {columns.map((col) => {
              const selected = col.dateStr === activeDateStr;
              const colToday = col.dateStr === todayStr;
              const hasIssue = incompleteDays.some((d) => d.dateStr === col.dateStr);
              return (
                <button
                  key={`day-pill-${col.dateStr}`}
                  type="button"
                  onClick={() => setSelectedDayStr(col.dateStr)}
                  className={`relative shrink-0 min-w-[42px] px-2 py-1.5 rounded-2xl text-center transition border cursor-pointer ${
                    selected
                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                      : colToday
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                      : col.isRedDate
                      ? 'bg-rose-50 dark:bg-rose-950/35 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <span className="text-[9px] uppercase font-semibold block opacity-80">
                    {col.shortDay}
                  </span>
                  <span className="text-xs font-extrabold block leading-tight">
                    {col.dayNum}
                  </span>
                  {hasIssue && !selected && (
                    <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Ringkasan Petugas Piket di Tanggal Ini */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Terjadwal Piket ({dayPiketBadges.length} orang)
              </span>
              {incompleteForDay && incompleteForDay.missingJobs.length > 0 && (
                <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-full">
                  Belum ada: {incompleteForDay.missingJobs.join(', ')}
                </span>
              )}
            </div>
            {dayPiketBadges.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {dayPiketBadges.map((item, i) => (
                  <span
                    key={`badge-${item.name}-${i}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200"
                  >
                    <span
                      style={
                        item.meta
                          ? { backgroundColor: item.meta.bgColor, color: item.meta.textColor }
                          : undefined
                      }
                      className="px-1.5 py-0.5 rounded text-[10px] font-extrabold bg-slate-300 text-slate-900"
                    >
                      {item.code}
                    </span>
                    <span>{item.name}</span>
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 dark:text-slate-500 italic">
                Belum ada petugas yang dijadwalkan pada tanggal ini.
              </p>
            )}
          </div>
        </div>

        {(sectionFilter === 'all' || sectionFilter === 'magang') &&
          renderDailySection('magang', 'D. PIKET SORE ANAK MAGANG', filteredMagang)}

        {(sectionFilter === 'all' || sectionFilter === 'freelance') &&
          renderDailySection('freelance', 'E. FREELANCE', filteredFreelance)}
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
              <span>Jadwal Piket &amp; Freelance</span>
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Terhubung otomatis dengan kunci Absen Piket. Klik kotak tanggal untuk mengatur shift atau ajukan tukar jadwal.
            </p>
          </div>

          {/* Month Switcher + Save Status */}
          <div className="flex items-center gap-2 flex-wrap">
            {canEdit && (
              <Link
                href="/pengaturan/pengingat-wa"
                className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 px-3 py-1.5 rounded-xl transition"
                title="Atur & kirim pengingat WhatsApp Fonnte bagi yang belum absen piket"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Pengingat WA</span>
              </Link>
            )}
            {liveConnected && (
              <span
                title="Sinkronisasi realtime aktif — perubahan otomatis muncul di semua pengguna"
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 rounded-full"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Live
              </span>
            )}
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

        {/* Filter, View Switcher & Action Row */}
        <div className="flex flex-col gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
              <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700 text-xs font-semibold">
                {[
                  { id: 'all', label: 'Semua' },
                  { id: 'magang', label: 'Magang' },
                  { id: 'freelance', label: 'Freelance' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSectionFilter(tab.id as 'all' | 'magang' | 'freelance')}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-lg transition cursor-pointer ${
                      sectionFilter === tab.id
                        ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-2xs font-bold'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative flex-1 min-w-[130px] sm:flex-initial">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari nama..."
                  className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 w-full sm:w-44"
                />
              </div>
            </div>

            {/* View Switcher + Tombol Ke Hari Ini */}
            <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto justify-between sm:justify-end">
              <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setViewMode('daily')}
                  className={`px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 transition cursor-pointer ${
                    viewMode === 'daily'
                      ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                  title="Tampilan per hari (paling nyaman di HP)"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Harian</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('weekly')}
                  className={`px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 transition cursor-pointer ${
                    viewMode === 'weekly'
                      ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                  title="Tampilan fokus 7 hari per minggu (nyaman di HP & Tablet)"
                >
                  <Columns3 className="w-3.5 h-3.5" />
                  <span>Mingguan</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('matrix')}
                  className={`px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 transition cursor-pointer ${
                    viewMode === 'matrix'
                      ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                  title="Tampilan matriks 1 bulan penuh"
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>Matriks</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => jumpToToday()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition cursor-pointer"
                  title="Lompat ke tanggal hari ini"
                >
                  <Target className="w-3.5 h-3.5" />
                  <span>Hari Ini</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowMobileTools((v) => !v)}
                  className="sm:hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Opsi</span>
                </button>
              </div>
            </div>
          </div>

          {/* Tombol Tukar / Ganti Jadwal (selalu tampil di mobile, tablet, & desktop) */}
          <div className="flex items-center justify-between sm:justify-end gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setSwapModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition shadow-2xs cursor-pointer"
              title="Ajukan tukar jadwal atau ganti petugas shift piket dengan rekan"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>Tukar / Ganti Jadwal</span>
            </button>

            <button
              type="button"
              onClick={() => setSwapPanelOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                swapPanelOpen || pendingSwapsCount > 0
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
              title="Lihat daftar pengajuan dan persetujuan tukar atau ganti jadwal"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>Pengajuan Jadwal</span>
              {pendingSwapsCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500 text-white leading-none">
                  {pendingSwapsCount}
                </span>
              )}
            </button>
          </div>

          {/* Action Buttons (selalu tampil di tablet/desktop, collapsible di mobile) */}
          <div className={`${showMobileTools ? 'flex' : 'hidden sm:flex'} items-center justify-end gap-2 flex-wrap`}>
            {!canEdit && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                <Lock className="w-3.5 h-3.5" />
                <span>Mode Lihat (Edit khusus Admin &amp; Owner)</span>
              </span>
            )}
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditUnlockedState((prev) => !prev);
                    setSelectedCells({});
                    setMultiSelectMode(false);
                  }}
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

                {viewMode !== 'daily' && (
                  <button
                    type="button"
                    disabled={!editUnlocked}
                    onClick={() => setMultiSelectMode((prev) => !prev)}
                    title="Tahan Shift+Klik atau geser mouse untuk memilih beberapa kotak sekaligus"
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition disabled:opacity-50 cursor-pointer ${
                      multiSelectMode
                        ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700 ring-2 ring-amber-400/30'
                        : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{multiSelectMode ? 'Pilih Banyak: ON' : 'Pilih Banyak'}</span>
                  </button>
                )}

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
                  disabled={autoLinking}
                  onClick={handleAutoLinkProfiles}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 transition disabled:opacity-50 cursor-pointer"
                  title="Otomatis hubungkan baris anggota jadwal dengan akun email terdaftar yang cocok"
                >
                  {autoLinking ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>{autoLinking ? 'Menghubungkan...' : 'Auto-Link Email'}</span>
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
              onClick={() => {
                setAuditOpen(true);
                loadAuditLogs();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition cursor-pointer"
              title="Lihat riwayat perubahan jadwal, tukar shift, dan buka kunci"
            >
              <History className="w-3.5 h-3.5" />
              <span>Log Aktivitas</span>
            </button>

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

      <SwapSchedulePanel
        selectedMonth={selectedMonth}
        todayStr={todayStr}
        data={data}
        shiftLegend={shiftLegend}
        canEdit={canEdit}
        currentUserId={currentUserId}
        userName={userName}
        swaps={swaps}
        swapsLoading={swapsLoading}
        panelOpen={swapPanelOpen}
        onTogglePanel={() => setSwapPanelOpen((prev) => !prev)}
        modalOpen={swapModalOpen}
        onCloseModal={() => setSwapModalOpen(false)}
        initialSwapDate={initialSwapDate}
        initialSwapShift={initialSwapShift}
        initialSwapJob={initialSwapJob}
        initialSwapMode={initialSwapMode}
        onSwapsUpdated={handleSwapsUpdated}
      />

      {loading ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-12 flex flex-col items-center justify-center gap-3">
          <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-slate-500 font-medium">
            Memuat matriks jadwal {formatMonthTitleID(selectedMonth)}...
          </p>
        </div>
      ) : viewMode === 'daily' ? (
        renderDailyView()
      ) : (
        <div className="space-y-5">
          {viewMode === 'weekly' && renderWeeklyBar()}
          {(sectionFilter === 'all' || sectionFilter === 'magang') &&
            renderMatrixTable('magang', 'D. PIKET ANAK MAGANG', filteredMagang)}

          {(sectionFilter === 'all' || sectionFilter === 'freelance') &&
            renderMatrixTable('freelance', 'E. FREELANCE', filteredFreelance)}
        </div>
      )}

      {/* Legenda Kode Shift (Bisa Custom Kode & Warna, collapsible di mobile) */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Palette className="w-3.5 h-3.5 text-blue-500" />
              <span>Legenda Kode Shift</span>
            </h3>
            {editUnlocked && (
              <span className="hidden sm:inline text-[11px] text-slate-400">
                • Klik kode untuk atur warna/nama • <strong>Shift+Klik</strong> / <strong>Drag</strong> = pilih banyak kotak.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowMobileLegend((v) => !v)}
              className="sm:hidden inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-300 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 cursor-pointer"
            >
              {showMobileLegend ? (
                <>
                  <span>Tutup</span>
                  <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  <span>Lihat ({shiftLegend.length})</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </button>

            {editUnlocked && (
              <div className={`${showMobileLegend ? 'flex' : 'hidden sm:flex'} items-center gap-2`}>
                <Link
                  href="/pengaturan"
                  className="text-[11px] font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 px-2.5 py-1 rounded-lg border border-blue-200 dark:border-blue-800/60 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition"
                >
                  Atur Jam Shift →
                </Link>
                <button
                  type="button"
                  onClick={() =>
                    persistShiftLegend(
                      parseShiftLegendSetting(SHIFT_OPTIONS, shiftTimesRef.current),
                      'Warna legenda direset ke bawaan'
                    )
                  }
                  className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  Reset Warna
                </button>
              </div>
            )}
          </div>
        </div>

        <div className={`${showMobileLegend ? 'grid' : 'hidden sm:grid'} grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5`}>
          {shiftLegend.map((opt, idx) => (
            <button
              key={`${opt.code}-${idx}`}
              type="button"
              onClick={() => {
                if (!editUnlocked) return;
                setLegendEditor({ index: idx, item: { ...opt } });
              }}
              title={editUnlocked ? `Klik untuk custom warna & keterangan ${opt.code}` : opt.label}
              className={`group flex items-center gap-2.5 p-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-left transition ${
                editUnlocked
                  ? 'cursor-pointer hover:border-blue-400 dark:hover:border-blue-600 hover:bg-blue-50/40 dark:hover:bg-slate-900'
                  : 'cursor-default'
              }`}
            >
              <span
                style={{ backgroundColor: opt.bgColor, color: opt.textColor }}
                className="px-2 py-1 text-[10px] font-extrabold shrink-0 min-w-[40px] text-center whitespace-nowrap rounded-sm"
              >
                {opt.code}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-bold text-slate-800 dark:text-slate-200 truncate">
                  {opt.label}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {opt.shortDesc || 'Custom'}
                </p>
              </div>
              {editUnlocked && (
                <Pencil className="w-3 h-3 text-slate-400 opacity-0 group-hover:opacity-100 shrink-0 transition" />
              )}
            </button>
          ))}
        </div>
      </div>

      {/* List Hari yang Belum Lengkap Kerjaannya (Gabungan Magang & Freelance) */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <CalendarDays className="w-3.5 h-3.5 text-amber-500" />
              <span>Hari yang Belum Lengkap Kerjaannya</span>
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Cek gabungan jadwal Magang &amp; Freelance tiap tanggal (minimal 1 Marketer, 1 Qontak, 1 Ticket).
            </p>
          </div>

          {incompleteDays.length === 0 ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
              <Check className="w-3.5 h-3.5" />
              <span>Semua {columns.length} hari lengkap &amp; tidak ada duplikat</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[11px] font-bold">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{incompleteDays.length} hari perlu dilengkapi / dicek</span>
            </span>
          )}
        </div>

        {incompleteDays.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {incompleteDays.map((item) => (
              <button
                key={`incomplete-${item.dateStr}`}
                type="button"
                onClick={() => {
                  const th = document.querySelector(`[data-schedule-col="${item.dateStr}"]`);
                  th?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
                  setHoveredCell({ section: 'magang', rowIdx: -1, dateStr: item.dateStr });
                }}
                title={`Klik untuk sorot tanggal ${item.dateStr} di tabel`}
                className="text-left p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 hover:border-amber-400 dark:hover:border-amber-600 transition space-y-2 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 dark:text-white capitalize">
                    {item.shortDay}, {item.dayNum} {formatMonthTitleID(selectedMonth)}
                  </span>
                  {item.isRedDate && (
                    <span className="px-1.5 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[9px] font-bold uppercase">
                      Libur/Merah
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {item.missingJobs.map((job) => (
                    <span
                      key={job}
                      className="px-2 py-0.5 rounded-md bg-amber-100/80 dark:bg-amber-950/60 border border-amber-300/70 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[10px] font-bold"
                    >
                      Belum ada {job}
                    </span>
                  ))}
                  {item.duplicates.map((dup) => (
                    <span
                      key={`dup-${dup.code}`}
                      className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/60 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[10px] font-bold"
                    >
                      Duplikat {dup.code}: {dup.owners.join(', ')}
                    </span>
                  ))}
                </div>

                <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {item.filledSummary.length > 0
                    ? `Terisi: ${item.filledSummary.map((f) => `${f.name} (${f.code})`).join(', ')}`
                    : 'Belum ada yang dijadwalkan'}
                </p>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Jadwal Tidak Valid: Deteksi absensi piket yang tidak sesuai dengan jadwal */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
              <span>Jadwal Tidak Valid</span>
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Peringatan otomatis jika petugas yang mengisi absen piket tidak sesuai dengan nama yang dijadwalkan.
            </p>
          </div>

          {invalidLoading && invalidAttendances.length === 0 ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-bold">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Memeriksa kesesuaian absensi...</span>
            </span>
          ) : invalidAttendances.length === 0 ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
              <Check className="w-3.5 h-3.5" />
              <span>Semua absensi bulan ini sesuai jadwal</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px] font-bold">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{invalidAttendances.length} absensi tidak sesuai jadwal</span>
            </span>
          )}
        </div>

        {invalidAttendances.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {invalidAttendances.map((item) => {
              const jobLabelText =
                item.jobType === 'marketer'
                  ? 'Marketer'
                  : item.jobType === 'qontak'
                  ? 'Qontak'
                  : 'Ticket';
              const shiftLabelText = item.shiftType === 'pagi' ? 'Pagi' : 'Malam';
              const dayNumber = Number(item.workDate.slice(-2));
              return (
                <div
                  key={`invalid-${item.attendanceId}`}
                  className="p-3.5 rounded-2xl border border-rose-200/90 dark:border-rose-900/70 bg-rose-50/50 dark:bg-rose-950/20 space-y-2 flex flex-col justify-between"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const th = document.querySelector(`[data-schedule-col="${item.workDate}"]`);
                          th?.scrollIntoView({
                            behavior: 'smooth',
                            block: 'nearest',
                            inline: 'center',
                          });
                          setHoveredCell({
                            section: 'magang',
                            rowIdx: -1,
                            dateStr: item.workDate,
                          });
                        }}
                        className="text-xs font-extrabold text-slate-900 dark:text-white hover:text-rose-600 dark:hover:text-rose-400 transition text-left cursor-pointer"
                        title={`Sorot tanggal ${item.workDate} di tabel jadwal`}
                      >
                        {dayNumber} {formatMonthTitleID(selectedMonth)} • Shift {shiftLabelText} ({jobLabelText})
                      </button>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
                          item.reason === 'unscheduled'
                            ? 'bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300 border border-orange-300/70 dark:border-orange-800'
                            : 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-300/70 dark:border-rose-800'
                        }`}
                      >
                        {item.reason === 'unscheduled' ? 'Belum Terjadwal' : 'Tidak Sesuai'}
                      </span>
                    </div>

                    <div className="text-[11px] space-y-0.5">
                      <p className="text-slate-700 dark:text-slate-200">
                        <span className="text-slate-500 dark:text-slate-400">Yang absen: </span>
                        <strong className="text-rose-700 dark:text-rose-300">
                          {item.actualUserName}
                        </strong>
                      </p>
                      <p className="text-slate-600 dark:text-slate-300">
                        <span className="text-slate-500 dark:text-slate-400">Jadwal seharusnya: </span>
                        {item.scheduledOfficers.length > 0 ? (
                          <strong>
                            {item.scheduledOfficers
                              .map((o) => `${o.memberName} (${o.shiftCode})`)
                              .join(', ')}
                          </strong>
                        ) : (
                          <span className="italic text-orange-700 dark:text-orange-300">
                            Kosong / Tidak ada petugas terjadwal
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="pt-1.5 border-t border-rose-200/60 dark:border-rose-900/50 flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
                    <span>
                      {item.attachmentCount} foto{item.hasNote ? ' • ada catatan' : ''}
                    </span>
                    <Link
                      href={`/absen/${item.workDate}/${item.shiftType}?job=${item.jobType}`}
                      className="font-bold text-rose-700 dark:text-rose-300 hover:underline"
                    >
                      Buka Form Absen →
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating Action Bar saat Multi-Select Aktif */}
      {editUnlocked && selectedList.length > 0 && pickerTargets.length === 0 && (
        <div className="fixed bottom-20 md:bottom-4 left-1/2 -translate-x-1/2 z-40 w-[95vw] max-w-2xl bg-slate-900 dark:bg-slate-800 text-white border border-amber-400/60 rounded-2xl shadow-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs font-bold">
            <span className="px-2 py-0.5 rounded-lg bg-amber-400 text-slate-950 font-black">
              {selectedList.length} kotak dipilih
            </span>
            <span className="text-slate-300 hidden sm:inline">Pilih shift untuk semua kotak:</span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {shiftLegend
              .filter(
                (opt) => opt.code !== 'L' || !selectedList.some((t) => t.section === 'magang')
              )
              .slice(0, 5)
              .map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => applyCodeToTargets(selectedList, opt.code)}
                style={{ backgroundColor: opt.bgColor, color: opt.textColor }}
                className="px-2.5 py-1.5 rounded-md text-[11px] font-extrabold cursor-pointer transition hover:brightness-110"
              >
                {opt.code}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                openCellPicker(selectedList);
              }}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition cursor-pointer"
            >
              Shift Lainnya...
            </button>
            <button
              type="button"
              onClick={() => applyCodeToTargets(selectedList, '')}
              className="px-2.5 py-1.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-bold transition cursor-pointer"
            >
              Kosongkan
            </button>
            <button
              type="button"
              onClick={() => setSelectedCells({})}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-700 transition cursor-pointer"
              title="Batal pilih (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal / Bottom Sheet Pemilih Shift Saat 1 atau Banyak Kotak Dipilih */}
      {pickerTargets.length > 0 && (
        <div
          onClick={() => setPickerTargets([])}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/70 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden max-h-[88vh] flex flex-col"
          >
            <div className="sm:hidden flex justify-center pt-2.5 pb-1">
              <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>
            <div className="px-5 py-3.5 sm:py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {pickerTargets.length > 1
                    ? `Isi ${pickerTargets.length} Kotak Sekaligus`
                    : 'Pilih Jadwal Piket'}
                </h3>
                {pickerTargets.length === 1 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    <strong className="text-slate-800 dark:text-slate-200">
                      {pickerTargets[0].memberName}
                    </strong>{' '}
                    • <span className="font-mono">{pickerTargets[0].dateStr}</span>
                    {pickerTargets[0].currentCode && (
                      <span className="ml-1.5 text-blue-600 dark:text-blue-400 font-bold">
                        (Saat ini: {pickerTargets[0].currentCode})
                      </span>
                    )}
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Semua {pickerTargets.length} kotak terpilih akan diubah menjadi kode shift yang dipilih.
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPickerTargets([])}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              {/* Toggle Mode 1 Shift vs Bagi 2 Diagonal */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => setPickerSplitMode(false)}
                  className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    !pickerSplitMode
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  1 Shift (Penuh)
                </button>
                <button
                  type="button"
                  onClick={() => setPickerSplitMode(true)}
                  className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    pickerSplitMode
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Bagi 2 (Diagonal ½)
                </button>
              </div>

              {pickerSplitMode && (() => {
                const m1 = splitSlots[0] ? getShiftMeta(splitSlots[0], shiftLegend) : null;
                const m2 = splitSlots[1] ? getShiftMeta(splitSlots[1], shiftLegend) : null;
                const c1 = m1?.bgColor || '#1E293B';
                const c2 = m2?.bgColor || '#0F172A';
                const combinedValid =
                  Boolean(splitSlots[0] && splitSlots[1]) &&
                  isAllowedShiftCode(`${splitSlots[0]}/${splitSlots[1]}`, 'freelance');
                return (
                  <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex-1 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveSplitSlot(0)}
                          className={`px-2.5 py-2 rounded-xl border text-left transition cursor-pointer ${
                            activeSplitSlot === 0
                              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40 ring-2 ring-blue-500/25'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                          }`}
                        >
                          <span className="text-[10px] font-semibold text-slate-400 block">
                            1. Kiri Atas
                          </span>
                          <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                            {splitSlots[0] || 'Pilih...'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveSplitSlot(1)}
                          className={`px-2.5 py-2 rounded-xl border text-left transition cursor-pointer ${
                            activeSplitSlot === 1
                              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40 ring-2 ring-blue-500/25'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                          }`}
                        >
                          <span className="text-[10px] font-semibold text-slate-400 block">
                            2. Kanan Bawah
                          </span>
                          <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                            {splitSlots[1] || 'Pilih...'}
                          </span>
                        </button>
                      </div>

                      {/* Live Preview Kotak Bagi 2 */}
                      <div
                        className="relative w-14 h-10 rounded-lg border border-slate-300 dark:border-slate-600 shrink-0 overflow-hidden shadow-2xs"
                        style={{
                          backgroundImage: `linear-gradient(to bottom right, ${c1} 48.5%, rgba(255,255,255,0.72) 49.3%, rgba(255,255,255,0.72) 50.7%, ${c2} 51.5%)`,
                        }}
                      >
                        <span
                          style={{ color: m1?.textColor || '#94A3B8' }}
                          className="absolute top-[3px] left-[4px] text-[9px] font-extrabold leading-none"
                        >
                          {splitSlots[0] || '?'}
                        </span>
                        <span
                          style={{ color: m2?.textColor || '#94A3B8' }}
                          className="absolute bottom-[3px] right-[4px] text-[9px] font-extrabold leading-none"
                        >
                          {splitSlots[1] || '?'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        Klik kode di bawah untuk isi bagian{' '}
                        <strong>{activeSplitSlot === 0 ? 'Kiri Atas' : 'Kanan Bawah'}</strong>
                      </span>
                      <button
                        type="button"
                        disabled={!combinedValid}
                        onClick={() =>
                          applyCodeToTargets(
                            pickerTargets,
                            `${splitSlots[0]}/${splitSlots[1]}`
                          )
                        }
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold transition cursor-pointer shrink-0"
                      >
                        Simpan {splitSlots[0] && splitSlots[1] ? `${splitSlots[0]}/${splitSlots[1]}` : ''}
                      </button>
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-2 gap-2 max-h-[44vh] overflow-y-auto pr-0.5">
                {(() => {
                  const singleTarget = pickerTargets.length === 1 ? pickerTargets[0] : null;
                  const dayEntries: Array<{ label: string; code: string }> = [];
                  if (singleTarget) {
                    const combinedRows: Array<{ section: 'magang' | 'freelance'; row: ScheduleMember }> = [
                      ...data.magangRows.map((row) => ({ section: 'magang' as const, row })),
                      ...data.freelanceRows.map((row) => ({ section: 'freelance' as const, row })),
                    ];
                    for (const item of combinedRows) {
                      if (item.section === singleTarget.section && item.row.id === singleTarget.memberId) {
                        continue;
                      }
                      const c = (item.row.cells[singleTarget.dateStr] || '').trim().toUpperCase();
                      if (c && c !== 'L') {
                        const label =
                          item.section !== singleTarget.section
                            ? `${item.row.name} (${item.section === 'magang' ? 'Magang' : 'Freelance'})`
                            : `${item.row.name} (${c})`;
                        dayEntries.push({ label, code: c });
                      }
                    }
                  }
                  const allowOffCode =
                    !pickerSplitMode && pickerTargets.every((t) => t.section === 'freelance');
                  const availableCodes = shiftLegend.filter(
                    (opt) => opt.code !== 'L' || allowOffCode
                  );
                  const otherSplitCode = pickerSplitMode
                    ? splitSlots[activeSplitSlot === 0 ? 1 : 0]
                    : '';
                  const otherSplitCat = otherSplitCode
                    ? getShiftCategory(otherSplitCode, shiftLegend)
                    : null;
                  return availableCodes.map((opt) => {
                    const isCurrent = pickerSplitMode
                      ? splitSlots[activeSplitSlot] === opt.code
                      : singleTarget !== null && singleTarget.currentCode === opt.code;
                    const optCat = getShiftCategory(opt.code, shiftLegend);
                    const sameCategoryAsOther =
                      pickerSplitMode &&
                      Boolean(otherSplitCat) &&
                      optCat === otherSplitCat;
                    const fullSuggestion =
                      optCat === 'marketer' ? 'M1-2' : optCat === 'qontak' ? 'Q1-2' : 'T1-2';
                    const conflictingEntry = dayEntries.find((e) =>
                      doShiftsConflictOnSameDay(e.code, opt.code, shiftLegend)
                    );
                    const takenBy = conflictingEntry?.label;
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        disabled={sameCategoryAsOther}
                        onClick={() => {
                          if (pickerSplitMode) {
                            setSplitSlots((prev) => {
                              const next: [string, string] = [...prev] as [string, string];
                              next[activeSplitSlot] = opt.code;
                              return next;
                            });
                            if (activeSplitSlot === 0) {
                              setActiveSplitSlot(1);
                            }
                          } else {
                            applyCodeToTargets(pickerTargets, opt.code);
                          }
                        }}
                        className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                          isCurrent
                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 ring-2 ring-blue-500/30'
                            : takenBy
                            ? 'border-amber-300/70 dark:border-amber-700/60 bg-amber-50/40 dark:bg-amber-950/20 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span
                          style={{ backgroundColor: opt.bgColor, color: opt.textColor }}
                          className="px-2 py-1 rounded-sm text-[11px] font-extrabold shrink-0 min-w-[40px] text-center whitespace-nowrap"
                        >
                          {opt.code}
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="text-xs font-bold text-slate-900 dark:text-white block truncate">
                            {opt.label}
                          </span>
                          <span
                            className={`text-[10px] block truncate ${
                              sameCategoryAsOther
                                ? 'text-rose-500 font-semibold'
                                : takenBy
                                ? 'text-amber-700 dark:text-amber-300 font-semibold'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {sameCategoryAsOther
                              ? `Tugas sama — pakai ${fullSuggestion}`
                              : takenBy
                              ? `Sudah: ${takenBy}`
                              : opt.shortDesc}
                          </span>
                        </div>
                      </button>
                    );
                  });
                })()}
              </div>

              {/* Hapus / Kosongkan Sel */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400">
                  {pickerTargets.every((t) => t.section === 'freelance')
                    ? 'Kode baku: Q, M, T (1, 2, 1-2) & L (Libur)'
                    : 'Kode baku Magang: Q, M, T (1, 2, 1-2)'}
                </span>
                <button
                  type="button"
                  onClick={() => applyCodeToTargets(pickerTargets, '')}
                  className="px-3.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-xs font-bold transition cursor-pointer"
                >
                  Kosongkan
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Tambah Anggota Baru */}
      {addTargetSection && (() => {
        const assignedUsersById = new Map<string, { memberId: string; memberName: string }>();
        for (const r of [...data.magangRows, ...data.freelanceRows]) {
          if (r.userId) {
            assignedUsersById.set(r.userId, { memberId: r.id, memberName: r.name });
          }
        }
        const closeAddModal = () => {
          setAddTargetSection(null);
          setNewMemberName('');
          setNewMemberUserId('');
          setNewMemberEmail('');
        };
        return (
          <div
            onClick={closeAddModal}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs"
          >
            <form
              onSubmit={handleAddMember}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Tambah Anggota {addTargetSection === 'magang' ? 'Piket Magang' : 'Freelance'}
                </h3>
                <button
                  type="button"
                  onClick={closeAddModal}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 space-y-3.5 max-h-[75vh] overflow-y-auto">
                <MemberEmailDrawer
                  eligibleUsers={eligibleUsers}
                  selectedUserId={newMemberUserId}
                  selectedEmail={newMemberEmail}
                  assignedUsersById={assignedUsersById}
                  defaultRoleFilter={addTargetSection === 'freelance' ? 'all' : 'piket'}
                  onSelectUser={(user) => {
                    if (!user) {
                      setNewMemberUserId('');
                      setNewMemberEmail('');
                      return;
                    }
                    setNewMemberUserId(user.id);
                    setNewMemberEmail(user.email);
                    if (!newMemberName.trim()) {
                      setNewMemberName(user.fullName);
                    }
                  }}
                />

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Nama Tampilan di Jadwal
                  </label>
                  <input
                    type="text"
                    required
                    value={newMemberName}
                    onChange={(e) => setNewMemberName(e.target.value)}
                    placeholder="Contoh: Ajuz / Budi"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">
                    Boleh memakai nama panggilan singkat; kunci Absen Piket tetap mengikuti akun email di atas.
                  </p>
                </div>
              </div>
              <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 bg-slate-50/70 dark:bg-slate-900/70">
                <button
                  type="button"
                  onClick={closeAddModal}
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
        );
      })()}

      {/* Modal Custom Kode & Warna Legenda Shift */}
      {legendEditor && (
        <div
          onClick={() => setLegendEditor(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs"
        >
          <form
            onSubmit={handleSaveLegendItem}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Palette className="w-4 h-4 text-blue-500" />
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {legendEditor.index !== null
                    ? `Atur Warna & Kode "${legendEditor.item.code}"`
                    : 'Tambah Kode Shift Baru'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setLegendEditor(null)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Preview */}
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Tampilan di kotak tabel:
                </span>
                <div
                  style={{
                    backgroundColor: legendEditor.item.bgColor,
                    color: legendEditor.item.textColor,
                  }}
                  className="px-4 py-1.5 min-w-[60px] text-center font-extrabold text-xs whitespace-nowrap"
                >
                  {legendEditor.item.code.trim().toUpperCase() || 'KODE'}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Kode Shift (Terkunci)
                  </label>
                  <input
                    type="text"
                    readOnly
                    disabled
                    value={legendEditor.item.code}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/70 text-xs font-bold uppercase text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Jam Shift (Otomatis)
                  </label>
                  <input
                    type="text"
                    readOnly
                    disabled
                    value={legendEditor.item.shortDesc || 'Otomatis dari Pengaturan'}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/70 text-xs text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  />
                  <Link
                    href="/pengaturan"
                    className="inline-block mt-1 text-[10px] font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Ubah jam di Pengaturan →
                  </Link>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Nama / Keterangan
                </label>
                <input
                  type="text"
                  required
                  value={legendEditor.item.label}
                  onChange={(e) =>
                    setLegendEditor((prev) =>
                      prev ? { ...prev, item: { ...prev.item, label: e.target.value } } : null
                    )
                  }
                  placeholder="Contoh: Piket Marketer Sore"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* Color Pickers + Swatches */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Warna Background Kotak
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={legendEditor.item.bgColor}
                      onChange={(e) =>
                        setLegendEditor((prev) =>
                          prev
                            ? {
                                ...prev,
                                item: { ...prev.item, bgColor: e.target.value.toUpperCase() },
                              }
                            : null
                        )
                      }
                      className="w-8 h-8 rounded cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {legendEditor.item.bgColor}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {[
                    '#9333EA',
                    '#1D4ED8',
                    '#00B0F0',
                    '#1C4587',
                    '#38761D',
                    '#15803D',
                    '#DC2626',
                    '#D97706',
                    '#DB2777',
                    '#475569',
                  ].map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() =>
                        setLegendEditor((prev) =>
                          prev ? { ...prev, item: { ...prev.item, bgColor: hex } } : null
                        )
                      }
                      style={{ backgroundColor: hex }}
                      className={`w-6 h-6 rounded-full cursor-pointer transition ${
                        legendEditor.item.bgColor.toUpperCase() === hex
                          ? 'ring-2 ring-offset-2 ring-blue-500 scale-110'
                          : 'hover:scale-105'
                      }`}
                      title={hex}
                    />
                  ))}
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Warna Teks
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setLegendEditor((prev) =>
                          prev ? { ...prev, item: { ...prev.item, textColor: '#FFFFFF' } } : null
                        )
                      }
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        legendEditor.item.textColor === '#FFFFFF'
                          ? 'bg-slate-900 text-white border-blue-500'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Putih
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setLegendEditor((prev) =>
                          prev ? { ...prev, item: { ...prev.item, textColor: '#0F172A' } } : null
                        )
                      }
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        legendEditor.item.textColor === '#0F172A'
                          ? 'bg-white text-slate-900 border-blue-500'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Hitam
                    </button>
                    <input
                      type="color"
                      value={legendEditor.item.textColor}
                      onChange={(e) =>
                        setLegendEditor((prev) =>
                          prev
                            ? {
                                ...prev,
                                item: { ...prev.item, textColor: e.target.value.toUpperCase() },
                              }
                            : null
                        )
                      }
                      className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent p-0"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50/70 dark:bg-slate-900/70">
              <button
                type="button"
                onClick={() => setLegendEditor(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
              >
                Simpan Warna
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Atur Nama & Warna Kelompok Anggota */}
      {memberEditor && (() => {
        const assignedUsersById = new Map<string, { memberId: string; memberName: string }>();
        for (const r of [...data.magangRows, ...data.freelanceRows]) {
          if (r.userId) {
            assignedUsersById.set(r.userId, { memberId: r.id, memberName: r.name });
          }
        }
        return (
          <div
            onClick={() => setMemberEditor(null)}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs"
          >
            <form
              onSubmit={handleSaveMemberStyle}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Palette className="w-4 h-4 text-blue-500" />
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Atur Akun, Nama &amp; Warna Kelompok
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setMemberEditor(null)}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
                {/* Live Preview */}
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Preview di kolom Nama:
                  </span>
                  <div
                    style={
                      memberEditor.nameBgColor
                        ? {
                            backgroundColor: memberEditor.nameBgColor,
                            color: memberEditor.nameTextColor || '#FFFFFF',
                          }
                        : undefined
                    }
                    className={`px-4 py-1.5 min-w-[110px] text-center font-bold text-xs border border-slate-200 dark:border-slate-700 ${
                      memberEditor.nameBgColor
                        ? ''
                        : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white'
                    }`}
                  >
                    {memberEditor.name.trim() || 'Nama'}
                  </div>
                </div>

                <MemberEmailDrawer
                  eligibleUsers={eligibleUsers}
                  selectedUserId={memberEditor.userId}
                  selectedEmail={memberEditor.userEmail}
                  currentMemberId={memberEditor.id}
                  currentMemberName={memberEditor.name}
                  assignedUsersById={assignedUsersById}
                  defaultRoleFilter={memberEditor.section === 'freelance' ? 'all' : 'piket'}
                  onSelectUser={(user) =>
                    setMemberEditor((prev) =>
                      prev
                        ? {
                            ...prev,
                            userId: user ? user.id : '',
                            userEmail: user ? user.email : '',
                          }
                        : null
                    )
                  }
                />

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Nama Anggota (Label Kolom)
                  </label>
                  <input
                    type="text"
                    required
                    value={memberEditor.name}
                    onChange={(e) =>
                      setMemberEditor((prev) => (prev ? { ...prev, name: e.target.value } : null))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Warna Kelompok / Background
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={memberEditor.nameBgColor || '#2563EB'}
                      onChange={(e) =>
                        setMemberEditor((prev) =>
                          prev
                            ? { ...prev, nameBgColor: e.target.value.toUpperCase() }
                            : null
                        )
                      }
                      className="w-8 h-8 rounded cursor-pointer border-0 bg-transparent p-0"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setMemberEditor((prev) => (prev ? { ...prev, nameBgColor: '' } : null))
                      }
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      Tanpa Warna
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {[
                    { hex: '#9333EA', label: 'Ungu (Marketer)' },
                    { hex: '#15803D', label: 'Hijau (Ticket)' },
                    { hex: '#1D4ED8', label: 'Biru (Collection)' },
                    { hex: '#0284C7', label: 'Cyan' },
                    { hex: '#D97706', label: 'Amber / Kuning' },
                    { hex: '#DC2626', label: 'Merah' },
                    { hex: '#DB2777', label: 'Pink' },
                    { hex: '#4F46E5', label: 'Indigo' },
                    { hex: '#0F766E', label: 'Teal' },
                    { hex: '#475569', label: 'Abu-abu' },
                  ].map((sw) => (
                    <button
                      key={sw.hex}
                      type="button"
                      title={sw.label}
                      onClick={() =>
                        setMemberEditor((prev) =>
                          prev ? { ...prev, nameBgColor: sw.hex } : null
                        )
                      }
                      style={{ backgroundColor: sw.hex }}
                      className={`w-7 h-7 rounded-full cursor-pointer transition ${
                        memberEditor.nameBgColor.toUpperCase() === sw.hex
                          ? 'ring-2 ring-offset-2 ring-blue-500 scale-110'
                          : 'hover:scale-105'
                      }`}
                    />
                  ))}
                </div>

                {memberEditor.nameBgColor && (
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      Warna Teks Nama
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setMemberEditor((prev) =>
                            prev ? { ...prev, nameTextColor: '#FFFFFF' } : null
                          )
                        }
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                          memberEditor.nameTextColor === '#FFFFFF'
                            ? 'bg-slate-900 text-white border-blue-500'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        Putih
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMemberEditor((prev) =>
                            prev ? { ...prev, nameTextColor: '#0F172A' } : null
                          )
                        }
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                          memberEditor.nameTextColor === '#0F172A'
                            ? 'bg-white text-slate-900 border-blue-500'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        Hitam
                      </button>
                      <input
                        type="color"
                        value={memberEditor.nameTextColor || '#FFFFFF'}
                        onChange={(e) =>
                          setMemberEditor((prev) =>
                            prev
                              ? { ...prev, nameTextColor: e.target.value.toUpperCase() }
                              : null
                          )
                        }
                        className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent p-0"
                      />
                    </div>
                  </div>
                )}
              </div>
              </div>

              <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 bg-slate-50/70 dark:bg-slate-900/70">
                <button
                  type="button"
                  onClick={() => setMemberEditor(null)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                >
                  Simpan
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Modal Log Aktivitas Jadwal & Absen */}
      {auditOpen && (
        <div
          onClick={() => setAuditOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-blue-500" />
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Log Aktivitas Jadwal &amp; Kunci Absen
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setAuditOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 max-h-[65vh] overflow-y-auto space-y-2">
              {auditLoading ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Memuat riwayat aktivitas...</span>
                </div>
              ) : auditLogs.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  Belum ada catatan aktivitas tersimpan.
                </div>
              ) : (
                auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 p-3 text-xs flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="font-semibold text-slate-900 dark:text-white leading-snug">
                        {log.summary}
                      </p>
                      {Array.isArray(log.changes) && log.changes.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {log.changes.slice(0, 6).map((ch, idx) => (
                            <span
                              key={`${log.id}-ch-${idx}`}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] text-slate-700 dark:text-slate-300"
                            >
                              <strong>{ch.memberName}</strong>
                              <span className="text-slate-400">({ch.dateStr.slice(-2)}):</span>
                              <span className="font-mono">{ch.fromCode}</span>
                              <span>→</span>
                              <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                                {ch.toCode}
                              </span>
                            </span>
                          ))}
                          {log.changes.length > 6 && (
                            <span className="text-[10px] text-slate-400 self-center">
                              +{log.changes.length - 6} lagi
                            </span>
                          )}
                        </div>
                      )}
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Oleh <strong>{log.actorName}</strong> •{' '}
                        {new Date(log.createdAt).toLocaleString('id-ID', {
                          timeZone: 'Asia/Makassar',
                        })}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0">
                      {log.category === 'auto_link'
                        ? 'Auto-Link'
                        : log.category === 'holiday'
                        ? 'Libur'
                        : log.category === 'swap'
                        ? 'Tukar'
                        : log.category === 'attendance'
                        ? 'Kunci'
                        : 'Jadwal'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Floating Tooltip Hover Header Tanggal: Riwayat Pengubah & Detail Perubahan */}
      {hoveredDateTooltip &&
        (() => {
          const entries = auditByDateMap.get(hoveredDateTooltip.dateStr) ?? [];
          const maxLeft = Math.max(162, Math.min(hoveredDateTooltip.left, viewportWidth - 162));
          return (
            <div
              style={{ left: `${maxLeft}px`, top: `${hoveredDateTooltip.top}px` }}
              onMouseEnter={cancelHideDateHeaderTooltip}
              onMouseLeave={() => hideDateHeaderTooltip(hoveredDateTooltip.dateStr)}
              onWheel={(e) => e.stopPropagation()}
              className="fixed -translate-x-1/2 z-50 w-[316px] max-w-[92vw] pt-1.5 pointer-events-auto"
            >
              <div className="rounded-2xl bg-slate-950/95 text-white border border-slate-700/80 shadow-2xl p-3 space-y-2 backdrop-blur-xs">
                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800">
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold capitalize truncate">
                      {hoveredDateTooltip.shortDay}, {hoveredDateTooltip.dayNum}{' '}
                      {formatMonthTitleID(selectedMonth)}
                    </p>
                    <p className="text-[10px] text-slate-400 font-mono">
                      {hoveredDateTooltip.dateStr}
                      {entries.length > 0 ? ` • ${entries.length} riwayat` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {hoveredDateTooltip.isRedDate && (
                      <span className="px-1.5 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[9px] font-bold uppercase">
                        Tanggal Merah
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setHoveredDateTooltip(null)}
                      aria-label="Tutup riwayat tanggal"
                      className="w-5 h-5 rounded-md bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-xs leading-none flex items-center justify-center cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                </div>

                {entries.length === 0 ? (
                  <p className="text-[11px] text-slate-400 leading-snug">
                    Belum ada riwayat perubahan jadwal tercatat pada tanggal ini.
                  </p>
                ) : (
                  <div className="space-y-1.5 max-h-64 overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin] [scrollbar-color:rgba(148,163,184,0.45)_transparent]">
                    {entries.map((entry) => (
                      <div
                        key={`hover-${hoveredDateTooltip.dateStr}-${entry.id}`}
                        className="rounded-xl bg-slate-900/90 border border-slate-800 px-2.5 py-1.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="font-bold text-sky-300 truncate">{entry.actorName}</span>
                          <span className="text-slate-400 shrink-0">
                            {new Date(entry.createdAt).toLocaleString('id-ID', {
                              timeZone: 'Asia/Makassar',
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>

                        {entry.dateChanges.length > 0 ? (
                          <ul className="space-y-0.5">
                            {entry.dateChanges.map((ch, idx) => (
                              <li
                                key={`dch-${entry.id}-${idx}`}
                                className="text-[11px] text-slate-200 flex items-center justify-between gap-2"
                              >
                                <span className="truncate">{ch.memberName}</span>
                                <span className="font-mono text-[10px] shrink-0">
                                  <span className="text-slate-400">{ch.fromCode}</span>
                                  <span className="mx-1 text-slate-500">→</span>
                                  <span className="font-bold text-amber-300">{ch.toCode}</span>
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[11px] text-slate-200 leading-snug">{entry.summary}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {editUnlocked && (
                  <p className="text-[10px] text-slate-400 pt-1 border-t border-slate-800/80">
                    Klik angka tanggal untuk ubah status tanggal merah.
                  </p>
                )}
              </div>
            </div>
          );
        })()}
    </div>
  );
}
