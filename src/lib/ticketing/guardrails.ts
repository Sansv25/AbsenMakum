import type { SupabaseClient } from '@supabase/supabase-js';
import { isOfficialTicketNumber } from './format';
import { getBotGateStatus } from '@/lib/cloudflare/bot-gate-client';

export const BOT_HEARTBEAT_ONLINE_MS = 45_000;
export const ACTIVE_DUPLICATE_STATUSES = ['queued', 'in_conversation', 'needs_admin'] as const;

export function isTicketDeleteLocked(status?: string | null): boolean {
  return status === 'in_conversation' || status === 'needs_admin';
}

export function canMarkTicketForwarded(
  ticket: {
    status?: string | null;
    ticket_number?: string | null;
    is_forwarded_to_user?: boolean | null;
  },
  targetForwarded = true
): boolean {
  if (!targetForwarded) return true;
  if (ticket.is_forwarded_to_user) return true;
  if (Boolean(String(ticket.ticket_number || '').trim())) return true;
  return ticket.status === 'ticket_issued' || ticket.status === 'closed';
}

export function shouldAutoMarkForwardedOnWaSuccess(
  ticket: { status?: string | null; ticket_number?: string | null },
  isEscalationAlert: boolean
): boolean {
  if (isEscalationAlert) return false;
  if (ticket.status === 'failed') return false;
  return (
    isOfficialTicketNumber(ticket.ticket_number) ||
    ticket.status === 'ticket_issued' ||
    ticket.status === 'closed'
  );
}

export function isRequeueOrReleaseLockedByRunner(
  ticket: { status?: string | null },
  runnerStatus: { hasBotRunner: boolean; isOffline: boolean }
): boolean {
  return ticket.status === 'in_conversation' && runnerStatus.hasBotRunner && !runnerStatus.isOffline;
}

export function validateWifiPasswordLength(password: string): { valid: boolean; error?: string } {
  const trimmed = password.trim();
  if (!trimmed) return { valid: true };
  if (trimmed.length < 8 || trimmed.length > 12) {
    return {
      valid: false,
      error: `Password WiFi baru (${trimmed.length} karakter) tidak sesuai aturan ICONNET: wajib minimal 8 karakter dan maksimal 12 karakter.`,
    };
  }
  return { valid: true };
}

export function classifyExistingCustomerTickets<
  T extends { status?: string | null; created_at?: string | null }
>(tickets: T[], nowMs = Date.now()): {
  activeBlocking: T[];
  recentWithin7Days: T[];
  olderTickets: T[];
} {
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const activeBlocking: T[] = [];
  const recentWithin7Days: T[] = [];
  const olderTickets: T[] = [];

  for (const ticket of tickets) {
    const st = String(ticket.status || '').trim();
    if (st === 'queued' || st === 'in_conversation' || st === 'needs_admin') {
      activeBlocking.push(ticket);
      continue;
    }
    const createdMs = ticket.created_at ? new Date(ticket.created_at).getTime() : NaN;
    if (!Number.isNaN(createdMs) && nowMs - createdMs < sevenDaysMs) {
      recentWithin7Days.push(ticket);
    } else {
      olderTickets.push(ticket);
    }
  }

  return { activeBlocking, recentWithin7Days, olderTickets };
}

export async function isAssignedBotOnline(
  supabase: SupabaseClient,
  ticket: { runner_id?: string | null; runner_ig_id?: string | null },
  nowMs = Date.now()
): Promise<boolean> {
  const runnerId = String(ticket.runner_id || '').trim();
  const runnerIgId = String(ticket.runner_ig_id || '').trim();
  if (!runnerId && !runnerIgId) return false;

  const gate = await getBotGateStatus();
  if (gate && gate.all_workers.length > 0) {
    const matchedGateWorker = gate.all_workers.find(
      (w) => (runnerId && w.bot_id === runnerId) || (runnerIgId && w.ig_user_id === runnerIgId)
    );
    if (matchedGateWorker) {
      return matchedGateWorker.is_online;
    }
  }

  const { data: workers, error } = await supabase
    .from('bot_workers')
    .select('bot_id, ig_user_id, status, last_heartbeat');

  if (error || !Array.isArray(workers) || workers.length === 0) {
    return false;
  }

  return workers.some((w) => {
    const matchesRunner =
      (runnerId && w.bot_id === runnerId) ||
      (runnerIgId && w.ig_user_id === runnerIgId);
    if (!matchesRunner || w.status !== 'online' || !w.last_heartbeat) return false;
    const hbMs = new Date(w.last_heartbeat).getTime();
    return !Number.isNaN(hbMs) && nowMs - hbMs < BOT_HEARTBEAT_ONLINE_MS;
  });
}
