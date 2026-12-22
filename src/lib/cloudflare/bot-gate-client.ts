import type { BotGateWorkState, BotGateWorkerRecord } from '@/lib/cloudflare/bot-gate-store';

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
  dailyRecapDateDone?: string | null;
}): Promise<void> {
  await callBotGateDO({
    action: 'wake',
    reason: params?.reason || 'wake',
    ...(typeof params?.hasQueuedWork === 'boolean' ? { hasQueuedWork: params.hasQueuedWork } : {}),
    ...(typeof params?.autoQueueEnabled === 'boolean'
      ? { autoQueueEnabled: params.autoQueueEnabled }
      : {}),
    ...(params?.bumpConfig ? { bumpConfig: true } : {}),
    ...(params?.dailyRecapDateDone ? { dailyRecapDateDone: params.dailyRecapDateDone } : {}),
  });
}
