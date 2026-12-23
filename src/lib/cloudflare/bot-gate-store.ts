export interface BotGateWorkerRecord {
  bot_id: string;
  ig_user_id: string;
  ig_username: string | null;
  user_email: string;
  hostname: string;
  active_ticket_id: string | null;
  status: 'online' | 'paused' | 'offline';
  last_heartbeat: string;
}

export interface BotGateWorkState {
  hasQueuedWork: boolean;
  workVersion: number;
  configVersion: number;
  scheduleVersion: number;
  autoQueueEnabled: boolean;
  dailyRecapDateDone: string | null;
  lastCronSlotKey: string | null;
  lastCronPingAt: string | null;
  lastWakeReason: string | null;
  lastUpdatedAt: string;
}

export interface BotGatePersistedState {
  workers: Record<string, BotGateWorkerRecord>;
  workState: BotGateWorkState;
}

export const BOT_HEARTBEAT_TTL_MS = 45_000;
const OFFLINE_PRUNE_AGE_MS = 24 * 60 * 60 * 1000;

export function createInitialBotGateState(nowIso = new Date().toISOString()): BotGatePersistedState {
  return {
    workers: {},
    workState: {
      hasQueuedWork: true, // Cold boot verifies Neon once, then bots mark idle
      workVersion: 1,
      configVersion: 1,
      scheduleVersion: 1,
      autoQueueEnabled: true,
      dailyRecapDateDone: null,
      lastCronSlotKey: null,
      lastCronPingAt: null,
      lastWakeReason: 'cold_start',
      lastUpdatedAt: nowIso,
    },
  };
}

export class BotGateStore {
  private state: BotGatePersistedState;

  constructor(initial?: Partial<BotGatePersistedState> | null) {
    const base = createInitialBotGateState();
    this.state = {
      workers: initial?.workers && typeof initial.workers === 'object' ? { ...initial.workers } : {},
      workState: {
        ...base.workState,
        ...(initial?.workState && typeof initial.workState === 'object' ? initial.workState : {}),
      },
    };
  }

  snapshot(): BotGatePersistedState {
    return this.state;
  }

  private pruneWorkers(nowMs: number) {
    for (const [botId, worker] of Object.entries(this.state.workers)) {
      const ts = Date.parse(worker.last_heartbeat || '');
      const ageMs = Number.isFinite(ts) ? nowMs - ts : Infinity;
      if (ageMs > OFFLINE_PRUNE_AGE_MS) {
        delete this.state.workers[botId];
      } else if (worker.status !== 'offline' && ageMs >= BOT_HEARTBEAT_TTL_MS) {
        this.state.workers[botId] = {
          ...worker,
          status: 'offline',
          active_ticket_id: null,
        };
      }
    }
  }

  heartbeat(
    input: {
      bot_id: string;
      ig_user_id?: string | null;
      ig_username?: string | null;
      user_email?: string | null;
      hostname?: string | null;
      active_ticket_id?: string | null;
      status?: 'online' | 'paused' | 'offline';
    },
    nowMs = Date.now()
  ) {
    this.pruneWorkers(nowMs);
    const nowIso = new Date(nowMs).toISOString();
    const botId = String(input.bot_id || '').trim();
    const igUserId = String(input.ig_user_id || '').trim();
    const igUsername = input.ig_username ? String(input.ig_username).trim() : null;
    const userEmail = String(input.user_email || 'Petugas Piket').trim();
    const hostname = String(input.hostname || 'PC Lokal').trim();
    const activeTicketId = input.active_ticket_id ? String(input.active_ticket_id).trim() : null;

    if (!botId) {
      return { ok: false, reason: 'missing_bot_id', shouldCheckNeon: false };
    }

    // Cek bentrok akun IG dengan worker lain yang masih online (< 45 detik)
    const conflictWorker = igUserId
      ? Object.values(this.state.workers).find((w) => {
          if (w.bot_id === botId || w.status !== 'online') return false;
          const age = nowMs - Date.parse(w.last_heartbeat || '');
          return Number.isFinite(age) && age < BOT_HEARTBEAT_TTL_MS && w.ig_user_id === igUserId;
        })
      : undefined;

    if (conflictWorker) {
      this.state.workers[botId] = {
        bot_id: botId,
        ig_user_id: igUserId,
        ig_username: igUsername,
        user_email: userEmail,
        hostname,
        active_ticket_id: null,
        status: 'paused',
        last_heartbeat: nowIso,
      };
      return {
        ok: false,
        reason: 'conflict',
        conflict: {
          bot_id: conflictWorker.bot_id,
          hostname: conflictWorker.hostname,
          user_email: conflictWorker.user_email,
          ig_username: conflictWorker.ig_username,
        },
        shouldCheckNeon: false,
        ...this.buildPublicStatus(nowMs),
      };
    }

    this.state.workers[botId] = {
      bot_id: botId,
      ig_user_id: igUserId,
      ig_username: igUsername,
      user_email: userEmail,
      hostname,
      active_ticket_id: activeTicketId,
      status: input.status === 'offline' ? 'offline' : 'online',
      last_heartbeat: nowIso,
    };

    const status = this.buildPublicStatus(nowMs);
    const shouldCheckNeon =
      Boolean(activeTicketId) ||
      (this.state.workState.hasQueuedWork && this.state.workState.autoQueueEnabled);

    return {
      ok: true,
      conflict: null,
      shouldCheckNeon,
      workVersion: this.state.workState.workVersion,
      configVersion: this.state.workState.configVersion,
      autoQueueEnabled: this.state.workState.autoQueueEnabled,
      dailyRecapDateDone: this.state.workState.dailyRecapDateDone,
      ...status,
    };
  }

  markOffline(botIdRaw: string, nowMs = Date.now()) {
    const botId = String(botIdRaw || '').trim();
    const nowIso = new Date(nowMs).toISOString();
    if (botId && this.state.workers[botId]) {
      this.state.workers[botId] = {
        ...this.state.workers[botId],
        status: 'offline',
        active_ticket_id: null,
        last_heartbeat: nowIso,
      };
    }
    return { ok: true, ...this.buildPublicStatus(nowMs) };
  }

  markIdle(input: { bot_id?: string; workVersion?: number }, nowMs = Date.now()) {
    const nowIso = new Date(nowMs).toISOString();
    const seenVersion = Number(input.workVersion || 0);
    if (input.bot_id && this.state.workers[input.bot_id]) {
      this.state.workers[input.bot_id] = {
        ...this.state.workers[input.bot_id],
        active_ticket_id: null,
        last_heartbeat: nowIso,
      };
    }

    // Tolak markIdle jika versi antrean sudah bertambah sejak bot mulai mengecek Neon
    if (seenVersion > 0 && seenVersion !== this.state.workState.workVersion) {
      return {
        ok: true,
        accepted: false,
        hasQueuedWork: this.state.workState.hasQueuedWork,
        workVersion: this.state.workState.workVersion,
      };
    }

    this.state.workState = {
      ...this.state.workState,
      hasQueuedWork: false,
      lastUpdatedAt: nowIso,
    };

    return {
      ok: true,
      accepted: true,
      hasQueuedWork: false,
      workVersion: this.state.workState.workVersion,
    };
  }

  wake(
    input: {
      reason?: string;
      hasQueuedWork?: boolean;
      autoQueueEnabled?: boolean;
      bumpConfig?: boolean;
      bumpSchedule?: boolean;
      bumpWork?: boolean;
      dailyRecapDateDone?: string | null;
      cronSlotKey?: string | null;
    },
    nowMs = Date.now()
  ) {
    const nowIso = new Date(nowMs).toISOString();
    const nextWork = { ...this.state.workState, lastUpdatedAt: nowIso };
    const explicitNonTicketWake = Boolean(
      input.bumpConfig ||
        input.dailyRecapDateDone ||
        input.bumpSchedule ||
        input.cronSlotKey ||
        input.bumpWork
    );

    let incrementedWorkVersion = false;

    if (typeof input.autoQueueEnabled === 'boolean') {
      nextWork.autoQueueEnabled = input.autoQueueEnabled;
      if (input.autoQueueEnabled) {
        nextWork.hasQueuedWork = true;
        nextWork.workVersion += 1;
        incrementedWorkVersion = true;
      }
    }

    if (
      input.hasQueuedWork === true ||
      (input.hasQueuedWork !== false && typeof input.autoQueueEnabled !== 'boolean' && !explicitNonTicketWake)
    ) {
      nextWork.hasQueuedWork = true;
      if (!incrementedWorkVersion) {
        nextWork.workVersion += 1;
        incrementedWorkVersion = true;
      }
    }

    if (input.bumpWork && !incrementedWorkVersion) {
      nextWork.workVersion += 1;
    }

    if (input.bumpConfig) {
      nextWork.configVersion += 1;
    }

    if (input.bumpSchedule) {
      nextWork.scheduleVersion = (nextWork.scheduleVersion || 1) + 1;
    }

    if (input.dailyRecapDateDone) {
      nextWork.dailyRecapDateDone = input.dailyRecapDateDone;
    }

    if (input.cronSlotKey) {
      nextWork.lastCronSlotKey = input.cronSlotKey;
      nextWork.lastCronPingAt = nowIso;
    }

    if (input.reason) {
      nextWork.lastWakeReason = String(input.reason).slice(0, 80);
    }

    this.state.workState = nextWork;
    return {
      ok: true,
      workState: nextWork,
    };
  }

  checkCronGate(
    input: {
      cronSlotKey: string;
      minRetryCooldownMs?: number;
    },
    nowMs = Date.now()
  ) {
    const slotKey = String(input.cronSlotKey || '').trim();
    const cooldownMs =
      typeof input.minRetryCooldownMs === 'number' && input.minRetryCooldownMs > 0
        ? input.minRetryCooldownMs
        : 5 * 60 * 1000;

    if (!slotKey) {
      return { shouldRun: true, reason: 'missing_slot_key' };
    }

    if (this.state.workState.lastCronSlotKey === slotKey) {
      return {
        shouldRun: false,
        reason: 'slot_done',
        lastCronSlotKey: this.state.workState.lastCronSlotKey,
        lastCronPingAt: this.state.workState.lastCronPingAt,
      };
    }

    const lastPingMs = Date.parse(this.state.workState.lastCronPingAt || '');
    if (Number.isFinite(lastPingMs) && nowMs - lastPingMs < cooldownMs) {
      return {
        shouldRun: false,
        reason: 'cooldown',
        lastCronSlotKey: this.state.workState.lastCronSlotKey,
        lastCronPingAt: this.state.workState.lastCronPingAt,
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    this.state.workState = {
      ...this.state.workState,
      lastCronPingAt: nowIso,
      lastUpdatedAt: nowIso,
    };

    return {
      shouldRun: true,
      reason: 'slot_open',
      lastCronSlotKey: this.state.workState.lastCronSlotKey,
      lastCronPingAt: nowIso,
    };
  }

  buildPublicStatus(nowMs = Date.now()) {
    this.pruneWorkers(nowMs);
    const allWorkers = Object.values(this.state.workers)
      .map((w) => {
        const diffMs = nowMs - Date.parse(w.last_heartbeat || '');
        const secondsAgo = Math.max(0, Math.floor(diffMs / 1000));
        const isOnline = w.status === 'online' && Number.isFinite(diffMs) && diffMs < BOT_HEARTBEAT_TTL_MS;
        return {
          ...w,
          is_online: isOnline,
          seconds_ago: secondsAgo,
        };
      })
      .sort((a, b) => Date.parse(b.last_heartbeat) - Date.parse(a.last_heartbeat));

    const activeWorkers = allWorkers.filter((w) => w.is_online);

    return {
      online: activeWorkers.length > 0,
      online_count: activeWorkers.length,
      workers: activeWorkers,
      all_workers: allWorkers,
      user_email: activeWorkers[0]?.user_email || null,
      hostname: activeWorkers[0]?.hostname || null,
      last_seen: activeWorkers[0]?.last_heartbeat || null,
      seconds_ago: activeWorkers[0]?.seconds_ago ?? null,
      workState: this.state.workState,
    };
  }
}
