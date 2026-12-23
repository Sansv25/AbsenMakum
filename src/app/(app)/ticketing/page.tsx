'use client';

import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import type {
  Ticket,
  TicketStatus,
  TicketCategory,
  PendingAiReplyDraft,
  BotStatusResponse,
} from '@/lib/ticketing/types';
import {
  getStatusBadgeClass,
  getStatusLabel,
  getModeLabel,
  formatDateWITA,
  getTicketRunnerStatus,
  getCsWaitStatus,
  getWitaDateKey,
  isNonTicketTicket,
  isOfficialTicketNumber,
  getCustomerForwardCopyText,
  getTicketCategory,
  getTicketCategoryMeta,
  type CsWaitMessageSummary,
} from '@/lib/ticketing/format';
import {
  canMarkTicketForwarded,
  isRequeueOrReleaseLockedByRunner,
  isTicketDeleteLocked,
} from '@/lib/ticketing/guardrails';
import { TicketStatsCards } from '@/components/ticketing/ticket-stats-cards';
import { TicketControlSwitches } from '@/components/ticketing/ticket-control-switches';
import { TicketAiApprovalList } from '@/components/ticketing/ticket-ai-approval-banner';
import { TicketEditModal } from '@/components/ticketing/ticket-edit-modal';
import { DeleteTicketModal } from '@/components/ticketing/delete-ticket-modal';
import { NewTicketModal } from '@/components/ticketing/new-ticket-modal';
import {
  broadcastTicketChange,
  TICKETS_REALTIME_CHANNEL,
  type TicketBroadcastPayload,
} from '@/lib/ticketing/realtime';
import { showAlert, showConfirm } from '@/lib/swal';
import {
  Search,
  ArrowUp,
  ArrowDown,
  Copy,
  Check,
  Ticket as TicketIcon,
  ChevronLeft,
  ChevronRight,
  User,
  AlertCircle,
  Inbox,
  Sparkles,
  Pencil,
  Trash2,
  Phone,
  MapPin,
  Zap,
  LayoutGrid,
  List as ListIcon,
  MessageSquare,
  Clock,
  ExternalLink,
  RotateCcw,
  Download,
  CheckCircle2,
  Calendar,
  X,
  Wifi,
  UserCog,
  Receipt,
  Send,
} from 'lucide-react';

type CategoryFilter = 'all' | TicketCategory;
type ForwardFilter = 'all' | 'pending_forward' | 'forwarded';

const TICKETING_FILTER_STORAGE_KEY = 'icnt_ticketing_filters_v1';
const VALID_STATUS_FILTERS = new Set([
  'all',
  'queued',
  'in_conversation',
  'needs_admin',
  'ticket_issued',
  'non_ticket',
  'closed',
]);
const VALID_CATEGORY_FILTERS = new Set<CategoryFilter>([
  'all',
  'gangguan',
  'ubah_data',
  'fix_billing',
]);
const VALID_FORWARD_FILTERS = new Set<ForwardFilter>([
  'all',
  'pending_forward',
  'forwarded',
]);
const VALID_PAGE_SIZES = new Set([10, 20, 50, 100]);

export default function TicketingDashboardPage() {
  const router = useRouter();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filter & Search & View Mode (disimpan di URL + localStorage)
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [todayOnly, setTodayOnly] = useState<boolean>(false);
  const [forwardFilter, setForwardFilter] = useState<ForwardFilter>('all');
  const [viewMode, setViewMode] = useState<'card' | 'list'>('card');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [filtersHydrated, setFiltersHydrated] = useState<boolean>(false);
  const [syncing, setSyncing] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Queue Order
  const [queueOrder, setQueueOrder] = useState<string[]>([]);

  // Modal States
  const [editingTicket, setEditingTicket] = useState<Ticket | null>(null);
  const [deletingTicket, setDeletingTicket] = useState<Ticket | null>(null);
  const [isNewTicketModalOpen, setIsNewTicketModalOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<{ id: string; name: string } | null>(null);
  const [requeuingId, setRequeuingId] = useState<string | null>(null);
  const [forwardingId, setForwardingId] = useState<string | null>(null);
  const [botStatus, setBotStatus] = useState<BotStatusResponse | null>(null);
  const [activeMessagesMap, setActiveMessagesMap] = useState<Record<string, CsWaitMessageSummary[]>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const fetchSeqRef = useRef(0);
  const lastFocusSyncAtRef = useRef(0);
  const hasActiveTicketsRef = useRef(false);
  const checkDraftRef = useRef<(() => void) | null>(null);
  const knownWorkVersionRef = useRef<number | null>(null);
  const botOnlineRef = useRef(false);
  const forwardOverridesRef = useRef<
    Map<string, { state: boolean; forwardedAt: string | null; expiresAt: number }>
  >(new Map());

  const handleRequeueTicket = async (ticket: Ticket) => {
    const confirmRequeue = await showConfirm(
      'Antrekan Ulang Tiket?',
      `Apakah Anda yakin ingin MENGANTREKAN ULANG tiket "${ticket.name}"?\n\nTiket akan dikembalikan ke status 'Antrean' dan riwayat chat akan direset agar bot mengirim ulang pesan pembuka ke Instagram.`,
      'Ya, Antrekan Ulang',
      false
    );
    if (!confirmRequeue) return;

    setRequeuingId(ticket.id);
    try {
      const res = await fetch(`/api/ticketing/${ticket.id}/requeue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearMessages: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal mengantrekan ulang tiket');
      const supabase = createClient();
      await broadcastTicketChange(supabase, 'requeue', { ticketId: ticket.id });
      await fetchTickets();
    } catch (err: unknown) {
      await showAlert(
        'Gagal Mengantrekan Ulang',
        err instanceof Error ? err.message : 'Gagal mengantrekan ulang tiket',
        'error'
      );
    } finally {
      setRequeuingId(null);
    }
  };

  const handleToggleForwardToUser = async (ticket: Ticket, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (forwardingId === ticket.id) return;

    const nextState = !Boolean(ticket.is_forwarded_to_user);
    const nextForwardedAt = nextState ? new Date().toISOString() : null;

    // Batalkan efek fetchTickets yang sedang in-flight dan lindungi state lokal sementara
    fetchSeqRef.current += 1;
    forwardOverridesRef.current.set(ticket.id, {
      state: nextState,
      forwardedAt: nextForwardedAt,
      expiresAt: Date.now() + 10000,
    });

    setForwardingId(ticket.id);
    setTickets((prev) =>
      prev.map((item) =>
        item.id === ticket.id
          ? { ...item, is_forwarded_to_user: nextState, forwarded_at: nextForwardedAt }
          : item
      )
    );

    try {
      const res = await fetch(`/api/ticketing/${ticket.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          is_forwarded_to_user: nextState,
          forwarded_at: nextForwardedAt,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memperbarui status forward user');
      }
      if (data?.ticket) {
        const updated = data.ticket as Ticket;
        forwardOverridesRef.current.set(ticket.id, {
          state: Boolean(updated.is_forwarded_to_user),
          forwardedAt: updated.forwarded_at ?? null,
          expiresAt: Date.now() + 4000,
        });
        setTickets((prev) =>
          prev.map((item) => (item.id === ticket.id ? { ...item, ...updated } : item))
        );
      }
      const supabase = createClient();
      void broadcastTicketChange(supabase, 'update', { ticketId: ticket.id });
    } catch (err: unknown) {
      forwardOverridesRef.current.delete(ticket.id);
      setTickets((prev) =>
        prev.map((item) =>
          item.id === ticket.id
            ? {
                ...item,
                is_forwarded_to_user: Boolean(ticket.is_forwarded_to_user),
                forwarded_at: ticket.forwarded_at ?? null,
              }
            : item
        )
      );
      await showAlert(
        'Gagal Memperbarui Status Forward',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat menyimpan status forward.',
        'error'
      );
    } finally {
      setForwardingId(null);
    }
  };

  // Toggles
  const [autoQueueEnabled, setAutoQueueEnabled] = useState(true);
  const [aiEnabled, setAiEnabled] = useState(true);
  const [monitoringEnabled, setMonitoringEnabled] = useState(false);
  const [dispatchingQueue, setDispatchingQueue] = useState(false);
  const [canCreateTicket, setCanCreateTicket] = useState(false);
  const [isOwner, setIsOwner] = useState(false);

  // Pending Drafts in Monitoring Mode (mendukung banyak tiket/bot paralel sekaligus)
  const [pendingDrafts, setPendingDrafts] = useState<PendingAiReplyDraft[]>([]);
  const [editedDraftTexts, setEditedDraftTexts] = useState<Record<string, string>>({});
  const [processingDraftId, setProcessingDraftId] = useState<string | null>(null);

  // Cek query ?create=true / ?new=true dan pulihkan filter tersimpan (URL query -> localStorage)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('create') === 'true' || urlParams.get('new') === 'true') {
      setIsNewTicketModalOpen(true);
    }

    const filterKeys = ['q', 'status', 'category', 'today', 'forward', 'view', 'page', 'size'];
    const hasUrlFilter = filterKeys.some((k) => urlParams.has(k));

    if (hasUrlFilter) {
      const q = urlParams.get('q') || '';
      const status = urlParams.get('status') || 'all';
      const category = (urlParams.get('category') || 'all') as CategoryFilter;
      const today = urlParams.get('today') === '1' || urlParams.get('today') === 'true';
      const forward = (urlParams.get('forward') || 'all') as ForwardFilter;
      const view = urlParams.get('view') === 'list' ? 'list' : 'card';
      const page = Math.max(1, Number(urlParams.get('page') || '1') || 1);
      const sizeNum = Number(urlParams.get('size') || '10');

      setSearchQuery(q);
      if (VALID_STATUS_FILTERS.has(status)) setStatusFilter(status);
      if (VALID_CATEGORY_FILTERS.has(category)) setCategoryFilter(category);
      setTodayOnly(today);
      if (VALID_FORWARD_FILTERS.has(forward)) setForwardFilter(forward);
      setViewMode(view);
      setCurrentPage(page);
      if (VALID_PAGE_SIZES.has(sizeNum)) setPageSize(sizeNum);
      setFiltersHydrated(true);
      return;
    }

    try {
      const rawSaved = window.localStorage.getItem(TICKETING_FILTER_STORAGE_KEY);
      if (rawSaved) {
        const saved = JSON.parse(rawSaved) as Partial<{
          searchQuery: string;
          statusFilter: string;
          categoryFilter: CategoryFilter;
          todayOnly: boolean;
          forwardFilter: ForwardFilter;
          viewMode: 'card' | 'list';
          currentPage: number;
          pageSize: number;
        }>;
        if (typeof saved.searchQuery === 'string') setSearchQuery(saved.searchQuery);
        if (typeof saved.statusFilter === 'string' && VALID_STATUS_FILTERS.has(saved.statusFilter)) {
          setStatusFilter(saved.statusFilter);
        }
        if (typeof saved.categoryFilter === 'string' && VALID_CATEGORY_FILTERS.has(saved.categoryFilter)) {
          setCategoryFilter(saved.categoryFilter);
        }
        if (typeof saved.todayOnly === 'boolean') setTodayOnly(saved.todayOnly);
        if (typeof saved.forwardFilter === 'string' && VALID_FORWARD_FILTERS.has(saved.forwardFilter)) {
          setForwardFilter(saved.forwardFilter);
        }
        if (saved.viewMode === 'card' || saved.viewMode === 'list') setViewMode(saved.viewMode);
        if (typeof saved.pageSize === 'number' && VALID_PAGE_SIZES.has(saved.pageSize)) {
          setPageSize(saved.pageSize);
        }
        if (typeof saved.currentPage === 'number' && saved.currentPage >= 1) {
          setCurrentPage(saved.currentPage);
        }
      }
    } catch {
      // Abaikan jika localStorage tidak valid
    } finally {
      setFiltersHydrated(true);
    }
  }, []);

  // Sinkronkan perubahan filter/search/halaman ke localStorage dan URL tanpa reload
  useEffect(() => {
    if (!filtersHydrated || typeof window === 'undefined') return;

    try {
      window.localStorage.setItem(
        TICKETING_FILTER_STORAGE_KEY,
        JSON.stringify({
          searchQuery,
          statusFilter,
          categoryFilter,
          todayOnly,
          forwardFilter,
          viewMode,
          currentPage,
          pageSize,
        })
      );
    } catch {
      // Abaikan jika storage penuh / mode privat
    }

    const nextParams = new URLSearchParams(window.location.search);
    const managedKeys = ['q', 'status', 'category', 'today', 'forward', 'view', 'page', 'size'];
    for (const k of managedKeys) nextParams.delete(k);

    if (searchQuery.trim()) nextParams.set('q', searchQuery);
    if (statusFilter !== 'all') nextParams.set('status', statusFilter);
    if (categoryFilter !== 'all') nextParams.set('category', categoryFilter);
    if (todayOnly) nextParams.set('today', '1');
    if (forwardFilter !== 'all') nextParams.set('forward', forwardFilter);
    if (viewMode !== 'card') nextParams.set('view', viewMode);
    if (currentPage > 1) nextParams.set('page', String(currentPage));
    if (pageSize !== 10) nextParams.set('size', String(pageSize));

    const qs = nextParams.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [
    filtersHydrated,
    searchQuery,
    statusFilter,
    categoryFilter,
    todayOnly,
    forwardFilter,
    viewMode,
    currentPage,
    pageSize,
  ]);

  // Load initial settings
  useEffect(() => {
    fetch('/api/ticketing/queue/settings')
      .then((r) => r.json())
      .then((d) => {
        if (typeof d?.enabled === 'boolean') setAutoQueueEnabled(d.enabled);
      })
      .catch(() => {});

    fetch('/api/ticketing/ai/settings')
      .then((r) => r.json())
      .then((d) => {
        if (typeof d?.enabled === 'boolean') setAiEnabled(d.enabled);
      })
      .catch(() => {});

    fetch('/api/ticketing/ai/monitoring')
      .then((r) => r.json())
      .then((d) => {
        if (typeof d?.enabled === 'boolean') setMonitoringEnabled(d.enabled);
      })
      .catch(() => {});

    // Cek izin pembuatan tiket untuk user saat ini
    const supabase = createClient();
    supabase.auth.getUser().then(({ data }) => {
      if (data?.user) {
        supabase
          .from('profiles')
          .select('full_name, role, roles')
          .eq('id', data.user.id)
          .single()
          .then(({ data: profile }) => {
            const isMasterEmail = data.user.email?.toLowerCase() === 'madesanjaya255@gmail.com';
            const roles: string[] = Array.isArray(profile?.roles) ? profile.roles : [];
            const isOwner = roles.includes('owner') || isMasterEmail;
            const isTiket = roles.includes('tiket');
            const allowed = isOwner || isTiket;
            setIsOwner(isOwner);
            setCanCreateTicket(allowed);

            const displayName = profile?.full_name?.trim() || data.user.email?.split('@')[0] || 'Petugas';
            setCurrentUser({ id: data.user.id, name: displayName });

            if (!allowed) {
              window.location.href = '/';
            }

            // Auto buka modal jika diarahkan dari query ?create=true atau ?new=true
            if (typeof window !== 'undefined') {
              const urlParams = new URLSearchParams(window.location.search);
              if (urlParams.get('create') === 'true' || urlParams.get('new') === 'true') {
                setIsNewTicketModalOpen(true);
              }
            }
          });
      }
    });

    const checkDraft = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (!hasActiveTicketsRef.current) {
        setPendingDrafts((prev) => (prev.length > 0 ? [] : prev));
        return;
      }
      fetch('/api/ticketing/ai/pending-reply')
        .then((r) => r.json())
        .then((d) => {
          const list: PendingAiReplyDraft[] = Array.isArray(d?.pendingList)
            ? d.pendingList
            : d?.pending
            ? [d.pending]
            : [];

          setPendingDrafts((prev) => {
            // Update teks editan hanya untuk draf baru atau yang diperbarui AI
            setEditedDraftTexts((prevTexts) => {
              const nextTexts = { ...prevTexts };
              for (const item of list) {
                const oldItem = prev.find((p) => p.ticket_id === item.ticket_id);
                if (
                  !oldItem ||
                  oldItem.created_at !== item.created_at ||
                  oldItem.incoming_text !== item.incoming_text ||
                  oldItem.reply_text !== item.reply_text
                ) {
                  nextTexts[item.ticket_id] = item.reply_text || '';
                }
              }
              return nextTexts;
            });
            return list;
          });
        })
        .catch(() => {});
    };

    checkDraftRef.current = checkDraft;
    const interval = setInterval(checkDraft, 20000);
    return () => {
      checkDraftRef.current = null;
      clearInterval(interval);
    };
  }, []);

  const fetchTickets = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    try {
      const supabase = createClient();
      const ticketColumns =
        'id, customer_id, pln_id, phone, alt_phone, name, address, email, regional, office, complaint, status, mode, ticket_number, ai_turns, queue_order, created_by, creator_name, runner_id, runner_ig_id, runner_label, started_at, ticket_issued_at, is_forwarded_to_user, forwarded_at, created_at, updated_at';
      const [{ data: ticketsData, error: ticketsError }, { data: queueSettingRow }] =
        await Promise.all([
          supabase.from('tickets').select(ticketColumns).order('created_at', { ascending: false }),
          supabase
            .from('ticketing_settings')
            .select('value')
            .eq('key', 'queue_order')
            .maybeSingle(),
        ]);

      if (ticketsError) {
        throw new Error(ticketsError.message);
      }
      if (seq !== fetchSeqRef.current) {
        return;
      }

      const now = Date.now();
      const loadedTickets = ((ticketsData ?? []) as Ticket[]).map((t) => {
        const ov = forwardOverridesRef.current.get(t.id);
        if (!ov) return t;
        if (ov.expiresAt < now || Boolean(t.is_forwarded_to_user) === ov.state) {
          forwardOverridesRef.current.delete(t.id);
          return t;
        }
        return {
          ...t,
          is_forwarded_to_user: ov.state,
          forwarded_at: ov.forwardedAt,
        };
      });
      const orderedIds = Array.isArray(queueSettingRow?.value)
        ? (queueSettingRow.value as string[])
        : [];
      setQueueOrder(orderedIds);
      setTickets(loadedTickets);
      setNowMs(now);

      const hasNeedsDraft = loadedTickets.some(
        (t) => t.status === 'in_conversation' || t.status === 'needs_admin'
      );
      hasActiveTicketsRef.current = hasNeedsDraft;
      if (hasNeedsDraft) {
        checkDraftRef.current?.();
      } else {
        setPendingDrafts((prev) => (prev.length > 0 ? [] : prev));
      }

      const activeIds = loadedTickets
        .filter((t) => t.status === 'in_conversation')
        .map((t) => t.id);

      if (activeIds.length > 0) {
        const { data: msgRows } = await supabase
          .from('ticket_messages')
          .select('ticket_id, direction, created_at, ig_mid')
          .in('ticket_id', activeIds)
          .order('created_at', { ascending: false });

        if (Array.isArray(msgRows)) {
          const grouped: Record<string, CsWaitMessageSummary[]> = {};
          for (const row of msgRows as Array<CsWaitMessageSummary & { ticket_id: string }>) {
            if (!grouped[row.ticket_id]) grouped[row.ticket_id] = [];
            grouped[row.ticket_id].push({
              direction: row.direction,
              created_at: row.created_at,
              ig_mid: row.ig_mid,
            });
          }
          setActiveMessagesMap(grouped);
        }
      } else {
        setActiveMessagesMap({});
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Gagal memuat daftar tiket';
      setErrorMsg(message);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchBotStatus = useCallback(async (): Promise<BotStatusResponse | null> => {
    try {
      const r = await fetch('/api/ticketing/bot-status', { cache: 'no-store' });
      const d = (await r.json()) as BotStatusResponse;
      setBotStatus(d);
      botOnlineRef.current = Boolean(d?.online);
      if (typeof d?.workState?.workVersion === 'number') {
        knownWorkVersionRef.current = d.workState.workVersion;
      }
      return d;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    fetchTickets();
    void fetchBotStatus();

    const syncIfNeeded = async () => {
      const prevOnline = botOnlineRef.current;
      const prevWorkVersion = knownWorkVersionRef.current;
      const status = await fetchBotStatus();
      const nextOnline = Boolean(status?.online);
      const nextWorkVersion = status?.workState?.workVersion;

      // Jika semua bot sedang offline, tidak ada tiket aktif, dan workVersion di DO sama -> 0 query Neon
      if (
        !nextOnline &&
        !prevOnline &&
        !hasActiveTicketsRef.current &&
        typeof nextWorkVersion === 'number' &&
        prevWorkVersion === nextWorkVersion
      ) {
        return;
      }
      void fetchTickets();
    };

    // Supabase Realtime WebSocket subscription (Broadcast + Postgres changes)
    const supabase = createClient();
    const channel = supabase.channel(TICKETS_REALTIME_CHANNEL, {
      config: {
        broadcast: { self: false },
      },
    });

    channel
      .on('broadcast', { event: 'ticket_changed' }, (payload) => {
        const p = (payload as Record<string, unknown>)?.payload as TicketBroadcastPayload | undefined;
        // Jika ada tiket baru yang dibuat di perangkat lain, masukkan langsung secara instan
        if (p?.action === 'create' && p?.ticket) {
          const newT = p.ticket as Ticket;
          setTickets((prev) => {
            if (prev.some((t) => t.id === newT.id)) return prev;
            return [newT, ...prev];
          });
        } else if (p?.action === 'delete' && p?.ticketId) {
          setTickets((prev) => prev.filter((t) => t.id !== p.ticketId));
        } else if (p?.action === 'reorder' && Array.isArray(p?.queueOrder)) {
          setQueueOrder(p.queueOrder);
        }
        // Sinkronkan data lengkap dari server
        fetchTickets();
      })
      .subscribe();

    // Background polling cadangan setiap 30 detik saat tab aktif (utama lewat WebSocket Broadcast + DO gate saat idle)
    const pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void syncIfNeeded();
    }, 30000);

    const clockInterval = setInterval(() => {
      setNowMs(Date.now());
    }, 10000);

    // Segera perbarui saat tab/jendela kembali aktif (dibatasi min 10 detik agar focus + visibilitychange tidak memicu fetch ganda)
    const handleSyncOnFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastFocusSyncAtRef.current < 10000) return;
        lastFocusSyncAtRef.current = now;
        void syncIfNeeded();
      }
    };
    window.addEventListener('focus', handleSyncOnFocus);
    document.addEventListener('visibilitychange', handleSyncOnFocus);

    return () => {
      clearInterval(pollInterval);
      clearInterval(clockInterval);
      window.removeEventListener('focus', handleSyncOnFocus);
      document.removeEventListener('visibilitychange', handleSyncOnFocus);
      supabase.removeChannel(channel);
    };
  }, [fetchTickets, fetchBotStatus]);

  // Automated background polling for sync when active ticket exists
  useEffect(() => {
    const hasActiveTicket = tickets.some(
      (t) => t.status === 'in_conversation' || t.status === 'needs_admin'
    );
    if (!hasActiveTicket) return;

    let isPolling = false;
    const interval = setInterval(async () => {
      if (isPolling) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      isPolling = true;
      try {
        const res = await fetch('/api/ticketing/sync-chat', { method: 'POST' });
        const data = await res.json();
        if (data.ticket_number) {
          await fetchTickets();
        }
      } catch (err) {
        console.error('Background sync error:', err);
      } finally {
        isPolling = false;
      }
    }, 30000);

    return () => clearInterval(interval);
  }, [tickets, fetchTickets]);

  // Automated Queue Dispatcher
  useEffect(() => {
    if (!autoQueueEnabled || dispatchingQueue || loading) return;

    const hasActiveTicket = tickets.some(
      (t) => t.status === 'in_conversation' || t.status === 'needs_admin'
    );
    const hasQueuedTicket = tickets.some((t) => t.status === 'queued');

    if (!hasActiveTicket && hasQueuedTicket) {
      setDispatchingQueue(true);
      fetch('/api/ticketing/queue/dispatch', { method: 'POST' })
        .then((r) => r.json())
        .then((d) => {
          if (d.status === 'ready' && d.ticket) {
            fetchTickets();
          }
        })
        .catch(() => {})
        .finally(() => {
          setTimeout(() => setDispatchingQueue(false), 5000);
        });
    }
  }, [tickets, autoQueueEnabled, dispatchingQueue, loading, fetchTickets]);

  const handleToggleAutoQueue = async () => {
    if (!isOwner) return;
    const nextVal = !autoQueueEnabled;
    setAutoQueueEnabled(nextVal);
    await fetch('/api/ticketing/queue/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: nextVal }),
    });
  };

  const handleToggleAi = async () => {
    if (!isOwner) return;
    const nextVal = !aiEnabled;
    setAiEnabled(nextVal);
    await fetch('/api/ticketing/ai/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: nextVal }),
    });
  };

  const handleToggleMonitoring = async () => {
    if (!isOwner) return;
    const nextVal = !monitoringEnabled;
    setMonitoringEnabled(nextVal);
    await fetch('/api/ticketing/ai/monitoring', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: nextVal }),
    });
  };

  const handleSyncChat = async () => {
    setSyncing(true);
    try {
      await fetch('/api/ticketing/sync-chat', { method: 'POST' });
      await fetchTickets();
      const supabase = createClient();
      await broadcastTicketChange(supabase, 'sync');
    } finally {
      setSyncing(false);
    }
  };

  // Draf yang valid hanya jika tiket terkait masih aktif dan belum terbit / selesai
  const activeDrafts = useMemo(() => {
    return pendingDrafts.filter((draft) => {
      const targetTicket = tickets.find((t) => t.id === draft.ticket_id);
      if (targetTicket) {
        if (
          targetTicket.status === 'ticket_issued' ||
          targetTicket.status === 'closed' ||
          targetTicket.status === 'failed' ||
          Boolean(targetTicket.ticket_number)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [pendingDrafts, tickets]);

  const handleApproveDraft = async (ticketId: string) => {
    setProcessingDraftId(ticketId);
    try {
      await fetch('/api/ticketing/ai/pending-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve',
          ticketId,
          replyText: editedDraftTexts[ticketId] || '',
        }),
      });
      setPendingDrafts((prev) => prev.filter((d) => d.ticket_id !== ticketId));
      await fetchTickets();
    } finally {
      setProcessingDraftId(null);
    }
  };

  const handleRejectDraft = async (ticketId: string) => {
    setProcessingDraftId(ticketId);
    try {
      await fetch('/api/ticketing/ai/pending-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reject',
          ticketId,
        }),
      });
      setPendingDrafts((prev) => prev.filter((d) => d.ticket_id !== ticketId));
      await fetchTickets();
    } finally {
      setProcessingDraftId(null);
    }
  };

  const persistQueueOrder = async (newOrder: string[]) => {
    setQueueOrder(newOrder);
    await fetch('/api/ticketing/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticketIds: newOrder }),
    });
    const supabase = createClient();
    await broadcastTicketChange(supabase, 'reorder', { queueOrder: newOrder });
  };

  const handleMoveQueue = async (id: string, direction: 'up' | 'down') => {
    const currentQueued = filteredTickets.filter((t) => t.status === 'queued');
    const ids = currentQueued.map((t) => t.id);
    const curIdx = ids.indexOf(id);
    if (curIdx === -1) return;

    const targetIdx = direction === 'up' ? curIdx - 1 : curIdx + 1;
    if (targetIdx < 0 || targetIdx >= ids.length) return;

    const [moved] = ids.splice(curIdx, 1);
    ids.splice(targetIdx, 0, moved);

    await persistQueueOrder(ids);
  };

  const handleCopyTicketNumber = (num: string, id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    navigator.clipboard.writeText(num);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2500);
  };

  const todayWitaKey = useMemo(() => getWitaDateKey(new Date(nowMs)), [nowMs]);

  const todayTicketsCount = useMemo(() => {
    return tickets.filter((t) => getWitaDateKey(t.created_at) === todayWitaKey).length;
  }, [tickets, todayWitaKey]);

  const todayScopedTickets = useMemo(() => {
    if (!todayOnly) return tickets;
    return tickets.filter((t) => getWitaDateKey(t.created_at) === todayWitaKey);
  }, [tickets, todayOnly, todayWitaKey]);

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      all: todayScopedTickets.length,
      gangguan: 0,
      ubah_data: 0,
      fix_billing: 0,
    };
    for (const t of todayScopedTickets) {
      counts[getTicketCategory(t.complaint)] += 1;
    }
    return counts;
  }, [todayScopedTickets]);

  const baseTickets = useMemo(() => {
    return todayScopedTickets.filter((t) => {
      if (categoryFilter !== 'all' && getTicketCategory(t.complaint) !== categoryFilter) {
        return false;
      }
      if (forwardFilter === 'forwarded' && !t.is_forwarded_to_user) {
        return false;
      }
      if (forwardFilter === 'pending_forward' && t.is_forwarded_to_user) {
        return false;
      }
      return true;
    });
  }, [todayScopedTickets, categoryFilter, forwardFilter]);

  const hasActiveFilter =
    todayOnly ||
    categoryFilter !== 'all' ||
    statusFilter !== 'all' ||
    forwardFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const handleResetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setCategoryFilter('all');
    setTodayOnly(false);
    setForwardFilter('all');
    setCurrentPage(1);
  };

  const filteredTickets = useMemo(() => {
    const result = baseTickets.filter((t) => {
      if (statusFilter === 'non_ticket') {
        if (!isNonTicketTicket(t)) return false;
      } else if (statusFilter !== 'all' && t.status !== statusFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          t.name.toLowerCase().includes(q) ||
          t.customer_id.toLowerCase().includes(q) ||
          (t.ticket_number || '').toLowerCase().includes(q) ||
          (t.creator_name || '').toLowerCase().includes(q) ||
          (t.pln_id || '').toLowerCase().includes(q) ||
          (t.phone || '').toLowerCase().includes(q) ||
          (t.alt_phone || '').toLowerCase().includes(q) ||
          (t.complaint || '').toLowerCase().includes(q)
        );
      }
      return true;
    });

    if (statusFilter === 'queued') {
      result.sort((a, b) => {
        const idxA = queueOrder.indexOf(a.id);
        const idxB = queueOrder.indexOf(b.id);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });
    }

    return result;
  }, [baseTickets, statusFilter, searchQuery, queueOrder]);

  // Pagination calculations
  const totalItems = filteredTickets.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const startIndex = (safeCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalItems);
  const paginatedTickets = filteredTickets.slice(startIndex, endIndex);

  const statusTabs: { key: string; label: string }[] = [
    { key: 'all', label: 'Semua' },
    { key: 'queued', label: 'Antrean' },
    { key: 'in_conversation', label: 'Sedang Berjalan' },
    { key: 'needs_admin', label: 'Butuh Admin' },
    { key: 'ticket_issued', label: 'Tiket Terbit' },
    { key: 'non_ticket', label: 'Non Tiket' },
    { key: 'closed', label: 'Selesai' },
  ];

  return (
    <div className="max-w-7xl mx-auto p-3 sm:p-4 md:p-6 pb-24 md:pb-8 space-y-4 sm:space-y-6">
      {/* Top Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-blue-100 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 shrink-0">
              <TicketIcon className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-gray-900 dark:text-slate-100 tracking-tight truncate">
                Ticketing Gangguan ICONNET
              </h1>
              <p className="text-[11px] sm:text-xs text-gray-500 dark:text-slate-400 leading-snug">
                Otomasi pelaporan keluhan pelanggan via Instagram &bull; Pencatatan nomor tiket resmi
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 w-full lg:w-auto sm:flex-wrap">
          {canCreateTicket && (
            <button
              type="button"
              onClick={() => setIsNewTicketModalOpen(true)}
              className="col-span-2 sm:col-span-1 justify-center inline-flex items-center gap-1.5 px-3.5 py-2.5 sm:py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold transition shadow-xs cursor-pointer"
            >
              <TicketIcon className="h-3.5 w-3.5" />
              <span>+ Buat Tiket Baru</span>
            </button>
          )}

          <a
            href="https://github.com/Sansv25/Auto-ticketing/archive/refs/heads/main.zip"
            target="_blank"
            rel="noopener noreferrer"
            download="Auto-ticketing-main.zip"
            title="Unduh paket Bot Piket Auto-Ticketing (ekstrak lalu jalankan 1_LOGIN_INSTAGRAM.bat dan 2_MULAI_PIKET.bat)"
            className="justify-center text-xs font-semibold text-emerald-700 hover:text-emerald-800 dark:text-emerald-300 dark:hover:text-emerald-200 flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800/80 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:hover:bg-emerald-950/80 transition shadow-2xs"
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Download Bot Tiket</span>
          </a>

          <Link
            href="/ticketing/settings"
            className="justify-center text-xs font-semibold text-gray-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400 flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 transition"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-500 shrink-0" />
            <span className="sm:hidden truncate">Prompt AI</span>
            <span className="hidden sm:inline">Pengaturan Prompt AI</span>
          </Link>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertCircle className="h-4 w-4 flex-shrink-0 text-amber-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Stats Cards */}
      <TicketStatsCards
        tickets={baseTickets}
        activeFilter={statusFilter}
        onSelectFilter={(next) => {
          setStatusFilter(next);
          setCurrentPage(1);
        }}
      />

      {/* Control Center Switches */}
      <TicketControlSwitches
        autoQueueEnabled={autoQueueEnabled}
        onToggleAutoQueue={handleToggleAutoQueue}
        aiEnabled={aiEnabled}
        onToggleAi={handleToggleAi}
        monitoringEnabled={monitoringEnabled}
        onToggleMonitoring={handleToggleMonitoring}
        syncing={syncing}
        onSync={handleSyncChat}
        isOwner={isOwner}
        botStatus={botStatus}
        onCreateTicket={canCreateTicket ? () => setIsNewTicketModalOpen(true) : undefined}
      />

      {/* AI Approval Compact List + Popup Modal (mendukung banyak tiket paralel) */}
      {activeDrafts.length > 0 && (
        <TicketAiApprovalList
          drafts={activeDrafts}
          tickets={tickets}
          editedTexts={editedDraftTexts}
          onTextChange={(ticketId, txt) =>
            setEditedDraftTexts((prev) => ({ ...prev, [ticketId]: txt }))
          }
          onApprove={handleApproveDraft}
          onReject={handleRejectDraft}
          processingTicketId={processingDraftId}
        />
      )}

      {/* Filter Periode & Kategori, Status Tabs, Forward Filter, Search Bar & View Mode Toggle */}
      <div className="flex flex-col gap-2.5 bg-white dark:bg-slate-900 p-3 sm:p-3.5 rounded-2xl border border-gray-200/80 dark:border-slate-800 shadow-2xs">
        {/* Baris 1: Periode Hari Ini + Kategori Layanan + View Switcher Desktop */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 pb-2.5 border-b border-gray-100 dark:border-slate-800/80">
          <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap">
            <button
              type="button"
              onClick={() => {
                setTodayOnly((prev) => !prev);
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition flex items-center gap-1.5 border shrink-0 cursor-pointer ${
                todayOnly
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                  : 'bg-gray-50 dark:bg-slate-800 text-gray-700 dark:text-slate-300 border-gray-200 dark:border-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:text-emerald-700 dark:hover:text-emerald-300'
              }`}
              title="Filter hanya tiket yang dibuat hari ini (WITA)"
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>{todayOnly ? 'Hari Ini: Aktif' : 'Tiket Hari Ini'}</span>
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                  todayOnly
                    ? 'bg-emerald-700 text-white'
                    : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                }`}
              >
                {todayTicketsCount}
              </span>
            </button>

            <span className="hidden sm:inline-block h-5 w-px bg-gray-200 dark:bg-slate-700 mx-0.5 shrink-0" />

            {(
              [
                {
                  key: 'all' as CategoryFilter,
                  label: 'Semua Kategori',
                  icon: LayoutGrid,
                  activeCls: 'bg-slate-800 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-800 dark:border-slate-100',
                  badgeCls: 'bg-slate-700 dark:bg-slate-300 text-white dark:text-slate-900',
                },
                {
                  key: 'gangguan' as CategoryFilter,
                  label: 'Gangguan',
                  icon: Wifi,
                  activeCls: 'bg-sky-600 text-white border-sky-600',
                  badgeCls: 'bg-sky-700 text-white',
                },
                {
                  key: 'ubah_data' as CategoryFilter,
                  label: 'Ubah Data',
                  icon: UserCog,
                  activeCls: 'bg-indigo-600 text-white border-indigo-600',
                  badgeCls: 'bg-indigo-700 text-white',
                },
                {
                  key: 'fix_billing' as CategoryFilter,
                  label: 'Fix Billing',
                  icon: Receipt,
                  activeCls: 'bg-amber-600 text-white border-amber-600',
                  badgeCls: 'bg-amber-700 text-white',
                },
              ]
            ).map((cat) => {
              const Icon = cat.icon;
              const isActive = categoryFilter === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(cat.key);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition flex items-center gap-1.5 border shrink-0 cursor-pointer ${
                    isActive
                      ? `${cat.activeCls} shadow-xs`
                      : 'bg-gray-50 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 border-gray-200/80 dark:border-slate-700/80 hover:bg-gray-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{cat.label}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                      isActive
                        ? cat.badgeCls
                        : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'
                    }`}
                  >
                    {categoryCounts[cat.key]}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Toggle View Mode Desktop/Tablet */}
          <div className="hidden lg:flex items-center gap-1 p-1 bg-gray-100 dark:bg-slate-800 rounded-xl shrink-0 self-end lg:self-auto">
            <button
              type="button"
              onClick={() => setViewMode('card')}
              className={`p-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                viewMode === 'card'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-700 dark:text-slate-400'
              }`}
              title="Tampilan Kartu Lengkap (Besar & Lega)"
            >
              <LayoutGrid className="h-4 w-4" />
              <span>Kartu Lengkap</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`p-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                viewMode === 'list'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-gray-500 hover:text-gray-700 dark:text-slate-400'
              }`}
              title="Tampilan Menu List"
            >
              <ListIcon className="h-4 w-4" />
              <span>Menu List</span>
            </button>
          </div>
        </div>

        {/* Baris 2: Status Tabs (scroll horizontal di HP sempit, wrap rapi di tablet/desktop) */}
        <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap pb-2.5 border-b border-gray-100 dark:border-slate-800/80">
          {statusTabs.map((tab) => {
            const count =
              tab.key === 'all'
                ? baseTickets.length
                : tab.key === 'non_ticket'
                ? baseTickets.filter((t) => isNonTicketTicket(t)).length
                : baseTickets.filter((t) => t.status === tab.key).length;
            const isActive = statusFilter === tab.key;

            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.key);
                  setCurrentPage(1);
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition flex items-center gap-1.5 cursor-pointer ${
                  isActive
                    ? tab.key === 'non_ticket'
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'bg-blue-600 text-white shadow-xs'
                    : 'text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-800'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                    isActive
                      ? tab.key === 'non_ticket'
                        ? 'bg-amber-700 text-white'
                        : 'bg-blue-700 text-white'
                      : 'bg-gray-200 dark:bg-slate-800 text-gray-700 dark:text-slate-300'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Baris 3: Search Bar, Status Forward ke User & View Switcher Mobile/Tablet */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2">
          <div className="relative flex-1 md:max-w-md">
            <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Cari nama, ID, no tiket, HP, pembuat, keluhan..."
              className="w-full pl-9 pr-8 py-2 sm:py-1.5 text-xs bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setCurrentPage(1);
                }}
                aria-label="Hapus kata kunci pencarian"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 hover:bg-gray-200/70 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between md:justify-end gap-2 flex-wrap">
            {/* Filter Status Forward ke User */}
            <div className="flex items-center gap-1 p-1 bg-gray-100 dark:bg-slate-800 rounded-xl overflow-x-auto">
              <span className="hidden sm:inline-flex items-center gap-1 pl-2 pr-1 text-[10px] font-bold uppercase tracking-wide text-gray-400 dark:text-slate-500">
                <Send className="h-3 w-3" />
                Forward:
              </span>
              {(
                [
                  { key: 'all' as ForwardFilter, label: 'Semua' },
                  { key: 'pending_forward' as ForwardFilter, label: 'Belum Forward' },
                  { key: 'forwarded' as ForwardFilter, label: 'Sudah Forward' },
                ]
              ).map((fw) => (
                <button
                  key={fw.key}
                  type="button"
                  onClick={() => {
                    setForwardFilter(fw.key);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap transition cursor-pointer ${
                    forwardFilter === fw.key
                      ? fw.key === 'forwarded'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : fw.key === 'pending_forward'
                        ? 'bg-amber-600 text-white shadow-xs'
                        : 'bg-white dark:bg-slate-900 text-gray-900 dark:text-slate-100 shadow-xs'
                      : 'text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-200'
                  }`}
                >
                  {fw.label}
                </button>
              ))}
            </div>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 border border-rose-200 dark:border-rose-800/70 flex items-center gap-1 transition shrink-0 cursor-pointer"
                title="Kembalikan semua filter & pencarian ke awal"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            )}

            {/* Toggle View Mode Mobile & Tablet */}
            <div className="flex lg:hidden items-center gap-1 p-1 bg-gray-100 dark:bg-slate-800 rounded-xl shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('card')}
                className={`p-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  viewMode === 'card'
                    ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                    : 'text-gray-500 hover:text-gray-700 dark:text-slate-400'
                }`}
                title="Kartu Lengkap"
              >
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`p-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                    : 'text-gray-500 hover:text-gray-700 dark:text-slate-400'
                }`}
                title="Menu List"
              >
                <ListIcon className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Ringkasan filter aktif agar mudah dipahami kombinasi filter yang sedang berjalan */}
        {hasActiveFilter && (
          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-dashed border-gray-200 dark:border-slate-800 text-[11px] text-gray-500 dark:text-slate-400 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span>Menampilkan <strong className="text-gray-800 dark:text-slate-200">{filteredTickets.length}</strong> tiket</span>
              {todayOnly && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-semibold border border-emerald-200 dark:border-emerald-800/70">
                  Hari Ini ({todayWitaKey})
                </span>
              )}
              {categoryFilter !== 'all' && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-semibold border border-indigo-200 dark:border-indigo-800/70">
                  {categoryFilter === 'gangguan'
                    ? 'Gangguan'
                    : categoryFilter === 'ubah_data'
                    ? 'Ubah Data'
                    : 'Fix Billing'}
                </span>
              )}
              {statusFilter !== 'all' && (
                <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold border border-blue-200 dark:border-blue-800/70">
                  {statusTabs.find((s) => s.key === statusFilter)?.label || statusFilter}
                </span>
              )}
              {forwardFilter !== 'all' && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 font-semibold border border-amber-200 dark:border-amber-800/70">
                  {forwardFilter === 'forwarded' ? 'Sudah Forward' : 'Belum Forward'}
                </span>
              )}
              {searchQuery.trim() && (
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold border border-slate-200 dark:border-slate-700">
                  Cari: &ldquo;{searchQuery.trim()}&rdquo;
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Ticket Cards Grid / List */}
      <div className={viewMode === 'card' ? 'grid grid-cols-1 gap-4' : 'space-y-2.5'}>
        {loading ? (
          <div className="p-12 text-center bg-white dark:bg-slate-900 rounded-2xl border border-gray-200/80 dark:border-slate-800 space-y-2">
            <div className="inline-block h-6 w-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs font-medium text-gray-500 dark:text-slate-400">
              Memuat data tiket keluhan...
            </p>
          </div>
        ) : filteredTickets.length === 0 ? (
          <div className="p-12 text-center bg-white dark:bg-slate-900 rounded-2xl border border-gray-200/80 dark:border-slate-800 space-y-3">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-gray-100 dark:bg-slate-800 flex items-center justify-center text-gray-400">
              <Inbox className="h-6 w-6" />
            </div>
            <div>
              <p className="text-sm font-bold text-gray-800 dark:text-slate-200">
                Tidak ada tiket ditemukan
              </p>
              <p className="text-xs text-gray-400 dark:text-slate-500 mt-0.5">
                {searchQuery
                  ? 'Tidak ada tiket yang cocok dengan kata kunci pencarian.'
                  : 'Belum ada tiket keluhan di kategori ini.'}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 flex-wrap">
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset Semua Filter</span>
                </button>
              )}
              {canCreateTicket ? (
                <button
                  type="button"
                  onClick={() => setIsNewTicketModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold transition shadow-xs cursor-pointer"
                >
                  <TicketIcon className="h-3.5 w-3.5" />
                  <span>Buat Tiket Baru Sekarang</span>
                </button>
              ) : (
                <p className="text-[11px] text-gray-400 dark:text-slate-500">
                  Pembuatan tiket gangguan hanya diizinkan untuk akun dengan <strong>Role Tiket</strong>.
                </p>
              )}
            </div>
          </div>
        ) : viewMode === 'card' ? (
          /* ========================================================================= */
          /* TAMPILAN KARTU LENGKAP (VERSI LEBIH BESAR, LEGA, DAN MENAMPUNG DETAIL)     */
          /* ========================================================================= */
          paginatedTickets.map((ticket, index) => {
            const isQueued = ticket.status === 'queued';
            const hasTicketNo = !!ticket.ticket_number;
            const globalIndex = startIndex + index;
            const runnerStatus = getTicketRunnerStatus(ticket, botStatus);
            const csWait = getCsWaitStatus(ticket, activeMessagesMap[ticket.id] || [], nowMs);
            const isForwarded = Boolean(ticket.is_forwarded_to_user);
            const deleteLocked = isTicketDeleteLocked(ticket.status);
            const requeueLocked = isRequeueOrReleaseLockedByRunner(ticket, runnerStatus);
            const forwardAllowed = canMarkTicketForwarded(ticket, !isForwarded);
            const categoryMeta = getTicketCategoryMeta(getTicketCategory(ticket.complaint));

            return (
              <div
                key={ticket.id}
                className={`rounded-3xl p-4 sm:p-6 shadow-xs hover:shadow-md transition-all space-y-4 overflow-hidden ${
                  isForwarded
                    ? 'bg-emerald-50/90 dark:bg-emerald-950/35 border-2 border-emerald-500 dark:border-emerald-600 ring-2 ring-emerald-500/20'
                    : csWait.isOver5Min
                    ? 'bg-white dark:bg-slate-900 border-2 border-rose-500 dark:border-rose-600 ring-2 ring-rose-500/20'
                    : 'bg-white dark:bg-slate-900 border border-gray-200/90 dark:border-slate-800 hover:border-blue-400 dark:hover:border-slate-700'
                }`}
              >
                {/* Header: Avatar, Nama, Status Badges, dan Action Buttons */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-gray-100 dark:border-slate-800/80">
                  <div className="flex items-start gap-3.5 min-w-0">
                    {/* Urutan antrean (jika status antrean) */}
                    {isQueued && statusFilter === 'queued' && (
                      <div className="flex flex-col gap-1 items-center flex-shrink-0 pt-0.5 bg-gray-50 dark:bg-slate-800 p-1.5 rounded-xl border border-gray-200 dark:border-slate-700">
                        <button
                          type="button"
                          disabled={globalIndex === 0}
                          onClick={() => handleMoveQueue(ticket.id, 'up')}
                          className="p-1 rounded-md text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-700 disabled:opacity-30 transition cursor-pointer"
                          title="Naikkan urutan antrean"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <span className="text-[10px] font-bold text-gray-500 font-mono">
                          #{globalIndex + 1}
                        </span>
                        <button
                          type="button"
                          disabled={globalIndex === filteredTickets.length - 1}
                          onClick={() => handleMoveQueue(ticket.id, 'down')}
                          className="p-1 rounded-md text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-700 disabled:opacity-30 transition cursor-pointer"
                          title="Turunkan urutan antrean"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-sky-500 via-blue-600 to-indigo-600 text-white font-extrabold text-base flex items-center justify-center flex-shrink-0 shadow-sm mt-0.5">
                      {ticket.name.trim().charAt(0).toUpperCase()}
                    </div>

                    <div className="min-w-0 flex-1">
                      <h2 className="text-base sm:text-lg font-bold text-gray-950 dark:text-white tracking-tight break-words">
                        {ticket.name}
                      </h2>

                      {/* Badges Bar: Status, Mode, Pembuat, Waktu */}
                      <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                        <span
                          className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border shadow-2xs ${getStatusBadgeClass(
                            ticket.status as TicketStatus
                          )}`}
                        >
                          {getStatusLabel(ticket.status as TicketStatus)}
                        </span>

                        <span
                          className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border shadow-2xs ${categoryMeta.badgeClass}`}
                        >
                          {categoryMeta.label}
                        </span>

                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 flex items-center gap-1">
                          <Sparkles className="h-3 w-3 text-purple-500" />
                          <span>{getModeLabel(ticket.mode)}</span>
                        </span>

                        {ticket.creator_name && (
                          <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300 border border-gray-200 dark:border-slate-700 flex items-center gap-1">
                            <User className="h-3 w-3 text-gray-400" />
                            <span>Dibuat: {ticket.creator_name}</span>
                          </span>
                        )}

                        {ticket.runner_label && (() => {
                          const isActiveRunner =
                            ticket.status === 'in_conversation' || ticket.status === 'needs_admin';
                          const pillCls = !isActiveRunner
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                            : runnerStatus.isOffline
                            ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-800/80'
                            : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60';
                          const pillText = !isActiveRunner
                            ? `🤖 ${ticket.runner_label}`
                            : runnerStatus.isOffline
                            ? `⚠️ Bot Off • ${ticket.runner_label}`
                            : `🤖 ${ticket.runner_label}`;
                          const pillTitle = !isActiveRunner
                            ? `Akun bot yang menangani tiket ini: ${ticket.runner_label}`
                            : runnerStatus.isOffline
                            ? 'Device bot sedang mati/offline. Akan otomatis lanjut saat nyala kembali.'
                            : 'Bot aktif online';
                          return (
                            <span
                              className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border flex items-center gap-1 ${pillCls}`}
                              title={pillTitle}
                            >
                              <span>{pillText}</span>
                            </span>
                          );
                        })()}

                        {csWait.isOver5Min && (
                          <span
                            className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-rose-600 text-white border border-rose-700 shadow-2xs flex items-center gap-1 animate-pulse"
                            title="CS ICONNET belum merespon atau menutup sesi lebih dari 5 menit"
                          >
                            <span>🔴 CS Belum Respon ({csWait.elapsedMinutes} mnt)</span>
                          </span>
                        )}

                        {isForwarded && (
                          <span
                            className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-600 text-white border border-emerald-700 shadow-2xs flex items-center gap-1"
                            title={
                              ticket.forwarded_at
                                ? `Sudah di-forward ke user pada ${formatDateWITA(ticket.forwarded_at)}`
                                : 'Tiket sudah di-forward ke user'
                            }
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            <span>Sudah Forward User</span>
                          </span>
                        )}

                        <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 flex items-center gap-1 ml-1">
                          <Clock className="h-3 w-3 text-gray-400" />
                          <span>{formatDateWITA(ticket.created_at)}</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Quick Action: Forward User, Requeue, Edit, Delete, Detail Chat */}
                  <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 w-full lg:w-auto shrink-0 pt-1 lg:pt-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={(e) => handleToggleForwardToUser(ticket, e)}
                        disabled={forwardingId === ticket.id || !forwardAllowed}
                        className={`px-3 py-2 rounded-xl border text-xs font-bold transition shadow-2xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed min-h-[36px] ${
                          isForwarded
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700'
                            : 'bg-white dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-slate-700 dark:text-slate-200 hover:text-emerald-700 dark:hover:text-emerald-300 border-slate-300 dark:border-slate-700 hover:border-emerald-400'
                        }`}
                        title={
                          !forwardAllowed
                            ? 'Menunggu nomor tiket terbit atau status Selesai sebelum ditandai forward'
                            : isForwarded
                            ? 'Batalkan tanda hijau (belum forward user)'
                            : 'Tandai sudah di-forward ke user dan hijaukan kartu tiket'
                        }
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>{isForwarded ? 'Sudah Forward' : 'Tandai Forward'}</span>
                      </button>
                      {ticket.status !== 'queued' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleRequeueTicket(ticket);
                          }}
                          disabled={requeuingId === ticket.id || requeueLocked}
                          className="p-2 rounded-xl border border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-700 dark:text-amber-300 transition shadow-2xs disabled:opacity-45 disabled:cursor-not-allowed min-h-[36px]"
                          title={
                            requeueLocked
                              ? 'Terkunci: bot pemegang tiket masih online dan sedang memproses percakapan IG'
                              : 'Antrekan Ulang (Kirim Ulang Tiket ke Bot)'
                          }
                        >
                          <RotateCcw className={`h-4 w-4 ${requeuingId === ticket.id ? 'animate-spin' : ''}`} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingTicket(ticket);
                        }}
                        className="p-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-slate-700 text-gray-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 transition shadow-2xs min-h-[36px]"
                        title="Edit Tiket & Output"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (deleteLocked) return;
                          setDeletingTicket(ticket);
                        }}
                        disabled={deleteLocked}
                        className="p-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-gray-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 transition shadow-2xs min-h-[36px] disabled:opacity-40 disabled:cursor-not-allowed"
                        title={
                          deleteLocked
                            ? 'Terkunci: tiket sedang diproses bot/CS dan tidak dapat dihapus'
                            : ticket.status === 'queued'
                            ? 'Hapus dari Antrean'
                            : 'Hapus Tiket'
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    <Link
                      href={`/ticketing/${ticket.id}`}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition shadow-xs min-h-[36px]"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      <span>Detail &amp; Chat</span>
                      <ChevronRight className="h-3 w-3" />
                    </Link>
                  </div>
                </div>

                {/* DETAIL GRID: INFORMASI LENGKAP DALAM KOTAK LEGA */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3 text-xs">
                  {/* ID Pelanggan */}
                  <div className="flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/80 p-3 rounded-2xl border border-slate-200/70 dark:border-slate-700/60 shadow-2xs">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-400 block tracking-wider">
                        ID Pelanggan
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-slate-100 text-sm">
                        {ticket.customer_id}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleCopyTicketNumber(ticket.customer_id, `cust-${ticket.id}`, e)}
                      className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-white dark:hover:bg-slate-700 rounded-lg transition"
                      title="Salin ID Pelanggan"
                    >
                      {copiedId === `cust-${ticket.id}` ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  {/* No Telepon / WA */}
                  <div className="flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/80 p-3 rounded-2xl border border-slate-200/70 dark:border-slate-700/60 shadow-2xs">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-400 block tracking-wider flex items-center gap-1">
                        <Phone className="h-2.5 w-2.5 text-emerald-500" />
                        <span>No. Telepon / WA</span>
                      </span>
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400 text-sm">
                        {ticket.phone || '-'}
                      </span>
                    </div>
                    {ticket.phone && (
                      <a
                        href={`https://wa.me/${ticket.phone.replace(/\D/g, '')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 rounded-lg transition"
                        title="Buka WhatsApp"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>

                  {/* ID PLN (Jika ada) */}
                  {ticket.pln_id && (
                    <div className="flex items-center justify-between bg-slate-50/80 dark:bg-slate-800/80 p-3 rounded-2xl border border-slate-200/70 dark:border-slate-700/60 shadow-2xs">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-400 block tracking-wider flex items-center gap-1">
                          <Zap className="h-2.5 w-2.5 text-amber-500" />
                          <span>ID PLN</span>
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100 text-sm">
                          {ticket.pln_id}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => handleCopyTicketNumber(ticket.pln_id!, `pln-${ticket.id}`, e)}
                        className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-white dark:hover:bg-slate-700 rounded-lg transition"
                        title="Salin ID PLN"
                      >
                        {copiedId === `pln-${ticket.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  )}

                  {/* Alamat Lengkap (Jika ada) */}
                  {ticket.address && (
                    <div className="col-span-1 sm:col-span-2 lg:col-span-3 bg-slate-50/80 dark:bg-slate-800/80 p-3 rounded-2xl border border-slate-200/70 dark:border-slate-700/60 flex items-start gap-2.5 shadow-2xs">
                      <MapPin className="h-4 w-4 text-rose-500 shrink-0 mt-0.5" />
                      <span className="text-slate-700 dark:text-slate-300 font-medium leading-relaxed">
                        {ticket.address}
                      </span>
                    </div>
                  )}
                </div>

                {/* KELUHAN PELANGGAN */}
                <div className="bg-slate-50/80 dark:bg-slate-800/60 p-3.5 sm:p-4 rounded-2xl border border-slate-200/70 dark:border-slate-700/60 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-600 dark:text-amber-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>Keluhan Pelanggan:</span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-200 leading-relaxed font-normal whitespace-pre-wrap">
                    {ticket.complaint}
                  </p>
                </div>

                {/* OUTPUT / KESIMPULAN / NOMOR TIKET */}
                {hasTicketNo ? (
                  <div className="space-y-2">
                    <div
                      className={`p-3.5 sm:p-4 rounded-2xl border flex items-center justify-between gap-3 ${
                        csWait.isOver5Min
                          ? 'bg-rose-50 dark:bg-rose-950/50 border-2 border-rose-500 dark:border-rose-600 text-rose-950 dark:text-rose-100'
                          : /^[A-Z0-9]{8}$/.test(ticket.ticket_number!)
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800/80 text-emerald-950 dark:text-emerald-100'
                          : ticket.ticket_number!.toLowerCase().includes('bayar')
                          ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800/80 text-amber-950 dark:text-amber-100'
                          : 'bg-blue-50/80 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900/80 text-blue-950 dark:text-blue-100'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wider block ${
                            csWait.isOver5Min ? 'text-rose-700 dark:text-rose-300' : 'opacity-70'
                          }`}
                        >
                          {csWait.isOver5Min
                            ? `${isOfficialTicketNumber(ticket.ticket_number) ? 'Nomor Tiket Resmi' : 'Output Tiket'} • ⚠️ Belum Ada Respon Penutupan CS (> ${csWait.elapsedMinutes} Menit)`
                            : isOfficialTicketNumber(ticket.ticket_number)
                            ? 'Nomor Tiket Resmi'
                            : 'Output / Kesimpulan Non-Tiket'}
                        </span>
                        <span
                          className={`font-bold text-sm sm:text-base block mt-0.5 break-words ${
                            csWait.isOver5Min
                              ? 'font-mono text-rose-700 dark:text-rose-300 tracking-wider'
                              : isOfficialTicketNumber(ticket.ticket_number)
                              ? 'font-mono text-emerald-700 dark:text-emerald-300 tracking-wider'
                              : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {ticket.ticket_number}
                        </span>
                        {csWait.isOver5Min && (
                          <p className="text-[11px] font-medium text-rose-700 dark:text-rose-300 mt-1">
                            CS belum menutup sesi selama lebih dari 5 menit. Bot tetap menunggu salam penutup resmi CS.
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) =>
                          handleCopyTicketNumber(
                            getCustomerForwardCopyText(ticket.ticket_number!),
                            ticket.id,
                            e
                          )
                        }
                        className="px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-2xs shrink-0"
                        title={
                          isOfficialTicketNumber(ticket.ticket_number)
                            ? 'Salin Nomor Tiket'
                            : 'Salin Pesan Siap Kirim ke User'
                        }
                      >
                        {copiedId === ticket.id ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                            <span className="text-emerald-600">Tersalin</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Salin</span>
                          </>
                        )}
                      </button>
                    </div>
                    {runnerStatus.isOffline && (
                      <div className="px-3.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/80 text-rose-800 dark:text-rose-200 text-xs font-medium flex items-center gap-2">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                        <span>
                          <strong>Bot sedang Off / Device Mati</strong> ({ticket.runner_label || 'Perangkat Bot'}) — Penuntasan sesi akan otomatis dilanjutkan saat bot nyala lagi.
                        </span>
                      </div>
                    )}
                  </div>
                ) : runnerStatus.isOffline ? (
                  <div className="space-y-2">
                    <div className="p-3.5 sm:p-4 rounded-2xl border bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800/80 text-rose-950 dark:text-rose-100 flex items-start gap-3">
                      <AlertCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <span className="text-[10px] font-bold uppercase tracking-wider block text-rose-600 dark:text-rose-400">
                          Output / Status Bot
                        </span>
                        <span className="font-bold text-sm block mt-0.5 text-rose-800 dark:text-rose-200">
                          Bot Sedang Off / Device Mati
                        </span>
                        <p className="text-xs text-rose-700/90 dark:text-rose-300/90 mt-0.5 leading-relaxed">
                          Perangkat <strong>{ticket.runner_label || 'Bot'}</strong> terputus atau mati saat memproses tiket ini. Saat bot kembali online, tiket akan otomatis dilanjutkan seperti biasa.
                        </p>
                      </div>
                    </div>
                  </div>
                ) : csWait.isOver5Min ? (
                  <div className="p-3.5 sm:p-4 rounded-2xl border-2 bg-rose-50 dark:bg-rose-950/50 border-rose-500 dark:border-rose-600 text-rose-950 dark:text-rose-100 flex items-start gap-3">
                    <AlertCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider block text-rose-600 dark:text-rose-400">
                        Output / Status Respon CS
                      </span>
                      <span className="font-bold text-sm block mt-0.5 text-rose-700 dark:text-rose-200">
                        Belum Ada Respon CS Lebih Dari 5 Menit ({csWait.elapsedMinutes} Menit)
                      </span>
                      <p className="text-xs text-rose-700/90 dark:text-rose-300/90 mt-0.5 leading-relaxed">
                        Sudah melebihi 5 menit tanpa balasan atau penutupan dari CS ICONNET. Bot tetap menunggu respon / salam penutup resmi CS.
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })
        ) : (
          /* ========================================================================= */
          /* TAMPILAN MENU LIST (ULTRA RINGKAS & TERTATA SEPERTI DATA TABLE)           */
          /* ========================================================================= */
          <div className="bg-white dark:bg-slate-900 border border-gray-200/90 dark:border-slate-800 rounded-2xl overflow-hidden divide-y divide-gray-100 dark:divide-slate-800/80 shadow-2xs">
            {/* Table Header (Desktop) */}
            <div className="hidden lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2.4fr)_minmax(0,2fr)_minmax(0,1.6fr)_minmax(0,1.3fr)_144px] gap-3 px-4 py-2.5 bg-gray-50/90 dark:bg-slate-800/80 text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider items-center">
              <div>Pelanggan &amp; ID</div>
              <div>Keluhan</div>
              <div>Pengirim &amp; Waktu</div>
              <div>Output / Resolusi</div>
              <div>Status</div>
              <div className="text-right">Aksi</div>
            </div>

            {/* List Rows */}
            {paginatedTickets.map((ticket, index) => {
              const isQueued = ticket.status === 'queued';
              const hasTicketNo = !!ticket.ticket_number;
              const globalIndex = startIndex + index;
              const runnerStatus = getTicketRunnerStatus(ticket, botStatus);
              const csWait = getCsWaitStatus(ticket, activeMessagesMap[ticket.id] || [], nowMs);
              const isForwarded = Boolean(ticket.is_forwarded_to_user);
              const deleteLocked = isTicketDeleteLocked(ticket.status);
              const requeueLocked = isRequeueOrReleaseLockedByRunner(ticket, runnerStatus);
              const forwardAllowed = canMarkTicketForwarded(ticket, !isForwarded);
              const categoryMeta = getTicketCategoryMeta(getTicketCategory(ticket.complaint));
              const creatorLabel = (ticket.creator_name || 'Admin').trim();
              const cleanComplaintPreview = (ticket.complaint || '')
                .replace(/^\[RAW_WA_TEXT\]\s*/i, '')
                .replace(/\[KATEGORI:[^\]]+\]\s*/gi, '')
                .replace(/\s+/g, ' ')
                .trim();

              return (
                <div
                  key={ticket.id}
                  onClick={() => router.push(`/ticketing/${ticket.id}`)}
                  className={`group px-3 sm:px-4 py-2.5 transition-colors cursor-pointer flex flex-col lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2.4fr)_minmax(0,2fr)_minmax(0,1.6fr)_minmax(0,1.3fr)_144px] gap-2 lg:gap-3 items-start lg:items-center ${
                    isForwarded
                      ? 'bg-emerald-50/85 dark:bg-emerald-950/30 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/45 border-l-4 border-l-emerald-500'
                      : csWait.isOver5Min
                      ? 'bg-rose-50/70 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/40 border-l-4 border-l-rose-500'
                      : 'hover:bg-blue-50/60 dark:hover:bg-slate-800/60'
                  }`}
                >
                  {/* Kolom 1: Pelanggan (Dot Status, Nama, Kategori, ID, Phone) */}
                  <div className="flex items-center gap-2.5 min-w-0 w-full">
                    {/* Status Dot */}
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        ticket.status === 'closed' || ticket.status === 'ticket_issued'
                          ? 'bg-emerald-500'
                          : runnerStatus.isOffline
                          ? 'bg-rose-500'
                          : csWait.isOver5Min
                          ? 'bg-rose-600 animate-pulse'
                          : ticket.status === 'in_conversation'
                          ? 'bg-blue-500 animate-pulse'
                          : ticket.status === 'needs_admin'
                          ? 'bg-amber-500 animate-pulse'
                          : 'bg-gray-400'
                      }`}
                      title={
                        runnerStatus.isOffline
                          ? 'Bot sedang Off / Device Mati'
                          : csWait.isOver5Min
                          ? `Belum ada respon CS > 5 menit (${csWait.elapsedMinutes} mnt)`
                          : getStatusLabel(ticket.status as TicketStatus)
                      }
                    />

                    {isQueued && statusFilter === 'queued' && (
                      <span className="text-[10px] font-mono font-bold text-gray-500 bg-gray-100 dark:bg-slate-800 px-1 py-0.2 rounded shrink-0">
                        #{globalIndex + 1}
                      </span>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
                        <span className="text-xs sm:text-sm font-bold text-gray-900 dark:text-slate-100 truncate group-hover:text-blue-600 transition">
                          {ticket.name}
                        </span>
                        {/* Status mini chip on mobile */}
                        <span
                          className={`lg:hidden text-[9px] font-bold px-1.5 py-0.2 rounded-full border shrink-0 ${getStatusBadgeClass(
                            ticket.status as TicketStatus
                          )}`}
                        >
                          {getStatusLabel(ticket.status as TicketStatus)}
                        </span>
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.2 rounded-full border shrink-0 ${categoryMeta.badgeClass}`}
                        >
                          {categoryMeta.label}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-slate-400 flex-wrap">
                        <span className="font-mono text-gray-700 dark:text-slate-300 font-semibold">
                          {ticket.customer_id}
                        </span>
                        {ticket.phone && (
                          <>
                            <span>&bull;</span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-medium truncate max-w-[125px]">
                              {ticket.phone}
                            </span>
                          </>
                        )}
                      </div>
                      {/* Pengirim & Waktu ringkas (khusus Mobile/Tablet) */}
                      <div className="lg:hidden flex items-center gap-1.5 text-[10px] text-gray-400 mt-0.5 flex-wrap">
                        <span className="inline-flex items-center gap-1 text-gray-600 dark:text-slate-300 font-medium">
                          <User className="h-2.5 w-2.5 text-blue-500 shrink-0" />
                          {creatorLabel}
                        </span>
                        <span>&bull;</span>
                        <span>{formatDateWITA(ticket.created_at)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Kolom 2: Keluhan */}
                  <div className="min-w-0 w-full text-xs text-gray-600 dark:text-slate-300">
                    <p className="line-clamp-2 lg:line-clamp-1 text-ellipsis" title={cleanComplaintPreview}>
                      <span className="lg:hidden text-gray-400 font-medium">Keluhan: </span>
                      {cleanComplaintPreview || '-'}
                    </p>
                  </div>

                  {/* Kolom 3: Pengirim & Waktu (Desktop) */}
                  <div className="hidden lg:flex flex-col min-w-0 w-full gap-0.5">
                    <div className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-700 dark:text-slate-200 min-w-0">
                      <User className="h-3 w-3 text-blue-500 shrink-0" />
                      <span className="truncate" title={creatorLabel}>
                        {creatorLabel}
                      </span>
                    </div>
                    <span className="text-[10px] text-gray-400 truncate">
                      {formatDateWITA(ticket.created_at)}
                    </span>
                    {ticket.runner_label && (
                      <span
                        className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 truncate"
                        title={`Ditangani oleh: ${ticket.runner_label}`}
                      >
                        🤖 {ticket.runner_label}
                      </span>
                    )}
                  </div>

                  {/* Kolom 4: Output / Resolusi */}
                  <div className="min-w-0 w-full">
                    {hasTicketNo ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <div
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold font-mono max-w-full ${
                            csWait.isOver5Min
                              ? 'bg-rose-100 dark:bg-rose-950/70 border-rose-400 dark:border-rose-700 text-rose-800 dark:text-rose-200'
                              : 'bg-sky-50 dark:bg-sky-950/50 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200'
                          }`}
                        >
                          <span className="truncate">{ticket.ticket_number}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopyTicketNumber(
                                getCustomerForwardCopyText(ticket.ticket_number!),
                                ticket.id,
                                e
                              );
                            }}
                            className="p-0.5 hover:bg-sky-100 dark:hover:bg-sky-900 rounded shrink-0 transition"
                            title={
                              isOfficialTicketNumber(ticket.ticket_number)
                                ? 'Salin Nomor Tiket'
                                : 'Salin Pesan Siap Kirim ke User'
                            }
                          >
                            {copiedId === ticket.id ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                        {csWait.isOver5Min && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-600 text-white">
                            CS &gt;{csWait.elapsedMinutes}m
                          </span>
                        )}
                      </div>
                    ) : runnerStatus.isOffline ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300">
                        ⚠️ Bot Off
                      </span>
                    ) : csWait.isOver5Min ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold bg-rose-600 border-rose-700 text-white">
                        🔴 CS &gt;{csWait.elapsedMinutes}m
                      </span>
                    ) : (
                      <span className="text-gray-400 text-xs">-</span>
                    )}
                  </div>

                  {/* Kolom 5: Status Badge (Desktop) */}
                  <div className="hidden lg:flex items-center min-w-0">
                    <span
                      className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border whitespace-nowrap ${getStatusBadgeClass(
                        ticket.status as TicketStatus
                      )}`}
                    >
                      {getStatusLabel(ticket.status as TicketStatus)}
                    </span>
                  </div>

                  {/* Kolom 6: Aksi Ringkas */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex items-center justify-end gap-1 w-full lg:w-[144px] self-end lg:self-center shrink-0"
                  >
                    <button
                      type="button"
                      onClick={(e) => handleToggleForwardToUser(ticket, e)}
                      disabled={forwardingId === ticket.id || !forwardAllowed}
                      className={`p-1 rounded-md transition disabled:opacity-40 disabled:cursor-not-allowed ${
                        isForwarded
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                      }`}
                      title={
                        !forwardAllowed
                          ? 'Menunggu nomor tiket terbit atau status Selesai sebelum ditandai forward'
                          : isForwarded
                          ? 'Sudah Forward ke User (klik untuk batal)'
                          : 'Tandai Sudah Forward ke User'
                      }
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    </button>
                    {ticket.status !== 'queued' && (
                      <button
                        type="button"
                        onClick={() => handleRequeueTicket(ticket)}
                        disabled={requeuingId === ticket.id || requeueLocked}
                        className="p-1 rounded-md text-amber-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-slate-800 transition disabled:opacity-40 disabled:cursor-not-allowed"
                        title={
                          requeueLocked
                            ? 'Terkunci: bot pemegang tiket masih online dan sedang memproses percakapan IG'
                            : 'Antrekan Ulang (Kirim Ulang Tiket ke Bot)'
                        }
                      >
                        <RotateCcw className={`h-3.5 w-3.5 ${requeuingId === ticket.id ? 'animate-spin' : ''}`} />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setEditingTicket(ticket)}
                      className="p-1 rounded-md text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-800 transition"
                      title="Edit Tiket"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (deleteLocked) return;
                        setDeletingTicket(ticket);
                      }}
                      disabled={deleteLocked}
                      className="p-1 rounded-md text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-slate-800 transition disabled:opacity-35 disabled:cursor-not-allowed"
                      title={
                        deleteLocked
                          ? 'Terkunci: tiket sedang diproses bot/CS dan tidak dapat dihapus'
                          : 'Hapus Tiket'
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>

                    <Link
                      href={`/ticketing/${ticket.id}`}
                      className="p-1 rounded-md text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-800 transition"
                      title="Buka Chat & Detail"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination Controls */}
      {totalItems > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 sm:p-4 border border-gray-200/90 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-3 text-xs transition-colors">
          <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-start">
            <p className="text-gray-500 dark:text-slate-400">
              Menampilkan <strong className="text-gray-900 dark:text-slate-100">{startIndex + 1}</strong> &ndash;{' '}
              <strong className="text-gray-900 dark:text-slate-100">{endIndex}</strong> dari{' '}
              <strong className="text-gray-900 dark:text-slate-100">{totalItems}</strong> tiket
            </p>

            <div className="flex items-center gap-1.5 text-gray-500 dark:text-slate-400">
              <span className="hidden sm:inline text-[11px]">Tampilkan:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="px-2 py-1 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-gray-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
              >
                <option value={10}>10 / hal</option>
                <option value={20}>20 / hal</option>
                <option value={50}>50 / hal</option>
                <option value={100}>100 / hal</option>
              </select>
            </div>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center gap-1.5 self-center sm:self-auto">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={safeCurrentPage <= 1}
                className="px-2.5 sm:px-3 py-1.5 border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 rounded-xl hover:bg-gray-50 dark:hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed font-medium transition flex items-center gap-1 min-h-[34px] cursor-pointer"
                title="Halaman Sebelumnya"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sebelumnya</span>
              </button>

              <div className="flex items-center gap-1">
                {Array.from({ length: totalPages }, (_, i) => i + 1)
                  .filter((p) => {
                    return (
                      p === 1 ||
                      p === totalPages ||
                      Math.abs(p - safeCurrentPage) <= 1
                    );
                  })
                  .map((p, idx, arr) => {
                    const prev = arr[idx - 1];
                    const showEllipsis = prev && p - prev > 1;
                    const isActive = p === safeCurrentPage;

                    return (
                      <div key={p} className="flex items-center">
                        {showEllipsis && (
                          <span className="px-1 text-gray-400 dark:text-slate-500 font-bold select-none">
                            ...
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setCurrentPage(p)}
                          className={`w-8 h-8 rounded-xl text-xs font-bold transition flex items-center justify-center cursor-pointer ${
                            isActive
                              ? 'bg-blue-600 text-white shadow-xs'
                              : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800 border border-gray-200/60 dark:border-slate-700/60'
                          }`}
                        >
                          {p}
                        </button>
                      </div>
                    );
                  })}
              </div>

              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={safeCurrentPage >= totalPages}
                className="px-2.5 sm:px-3 py-1.5 border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 rounded-xl hover:bg-gray-50 dark:hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed font-medium transition flex items-center gap-1 min-h-[34px] cursor-pointer"
                title="Halaman Berikutnya"
              >
                <span className="hidden sm:inline">Berikutnya</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Modal Edit Tiket & Output */}
      <TicketEditModal
        isOpen={Boolean(editingTicket)}
        ticket={editingTicket}
        onClose={() => setEditingTicket(null)}
        onSuccess={(updated) => {
          setTickets((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
          fetchTickets();
        }}
      />

      {/* Modal Hapus Tiket */}
      <DeleteTicketModal
        isOpen={Boolean(deletingTicket)}
        ticket={deletingTicket}
        onClose={() => setDeletingTicket(null)}
        onSuccess={(deletedId) => {
          setTickets((prev) => prev.filter((t) => t.id !== deletedId));
          fetchTickets();
        }}
      />

      {/* Modal Buat Tiket Baru (Alur Wizard: Data Mentah -> Input Manual -> Bukti Foto) */}
      <NewTicketModal
        isOpen={isNewTicketModalOpen}
        onClose={() => {
          setIsNewTicketModalOpen(false);
          if (typeof window !== 'undefined' && (window.location.search.includes('create') || window.location.search.includes('new'))) {
            const p = new URLSearchParams(window.location.search);
            p.delete('create');
            p.delete('new');
            const qs = p.toString();
            window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
          }
        }}
        currentUser={currentUser}
        onSuccess={(newTicket) => {
          setTickets((prev) => [newTicket, ...prev]);
          fetchTickets();
        }}
      />
    </div>
  );
}
