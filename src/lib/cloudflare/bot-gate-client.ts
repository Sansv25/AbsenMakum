import type { SupabaseClient } from '@supabase/supabase-js';
import type { BotGateWorkState, BotGateWorkerRecord } from '@/lib/cloudflare/bot-gate-store';
import { isAssignedBotOnline } from '@/lib/ticketing/guardrails';

export interface BotGateStatusResponse {
  online: boolean;
  online_count: number;
  workers: Array<BotGateWorkerRecord & { is_online: boolean; seconds_ago: number }>;
  all_workers: Array<BotGateWorkerRecord & { is_online: boolean; seconds_ago: number }>;
  user_email: string | null;
  hostname: string | null;
  last_seen: string | null;
  seconds_ago: number | null;
  workState: BotGateWorkState;
}

async function getBotGateStub() {
  try {
    const mod = await import('cloudflare:workers');
    const ns = mod?.env?.BOT_GATE;
    if (!ns) return null;
    const id = ns.idFromName('global-bot-gate');
    return ns.get(id);
  } catch {
    return null;
  }
}

export async function callBotGateDO<T = Record<string, unknown>>(
  payload: Record<string, unknown>
): Promise<T | null> {
  const stub = await getBotGateStub();
  if (!stub) return null;
  try {
    const res = await stub.fetch('https://bot-gate/internal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function getBotGateStatus(): Promise<BotGateStatusResponse | null> {
  const stub = await getBotGateStub();
  if (!stub) return null;
  try {
    const res = await stub.fetch('https://bot-gate/internal', { method: 'GET' });
    if (!res.ok) return null;
    return (await res.json()) as BotGateStatusResponse;
  } catch {
    return null;
  }
}

export async function wakeBotGate(params?: {
  reason?: string;
  hasQueuedWork?: boolean;
  autoQueueEnabled?: boolean;
  bumpConfig?: boolean;
  bumpSchedule?: boolean;
  bumpWork?: boolean;
  dailyRecapDateDone?: string | null;
  cronSlotKey?: string | null;
}): Promise<void> {
  await callBotGateDO({
    action: 'wake',
    reason: params?.reason || 'wake',
    ...(typeof params?.hasQueuedWork === 'boolean' ? { hasQueuedWork: params.hasQueuedWork } : {}),
    ...(typeof params?.autoQueueEnabled === 'boolean'
      ? { autoQueueEnabled: params.autoQueueEnabled }
      : {}),
    ...(params?.bumpConfig ? { bumpConfig: true } : {}),
    ...(params?.bumpSchedule ? { bumpSchedule: true } : {}),
    ...(params?.bumpWork ? { bumpWork: true } : {}),
    ...(params?.dailyRecapDateDone ? { dailyRecapDateDone: params.dailyRecapDateDone } : {}),
    ...(params?.cronSlotKey ? { cronSlotKey: params.cronSlotKey } : {}),
  });
}

export async function checkCronGateSlot(
  cronSlotKey: string,
  minRetryCooldownMs?: number
): Promise<{ shouldRun: boolean; reason?: string; unavailable?: boolean }> {
  const res = await callBotGateDO<{ shouldRun?: boolean; reason?: string }>({
    action: 'check_cron_gate',
    cronSlotKey,
    ...(typeof minRetryCooldownMs === 'number' ? { minRetryCooldownMs } : {}),
  });
  if (!res) {
    return { shouldRun: true, reason: 'do_unavailable', unavailable: true };
  }
  return {
    shouldRun: res.shouldRun !== false,
    reason: res.reason,
  };
}

export async function isAssignedBotOnlineWithGate(
  supabase: SupabaseClient,
  ticket: { runner_id?: string | null; runner_ig_id?: string | null }
): Promise<boolean> {
  const runnerId = String(ticket.runner_id || '').trim();
  const runnerIgId = String(ticket.runner_ig_id || '').trim();
  if (!runnerId && !runnerIgId) return false;

  const gate = await getBotGateStatus();
  if (gate && gate.all_workers.length > 0) {
    const matched = gate.all_workers.find(
      (w) => (runnerId && w.bot_id === runnerId) || (runnerIgId && w.ig_user_id === runnerIgId)
    );
    if (matched) return matched.is_online;
  }

  return isAssignedBotOnline(supabase, ticket);
}
