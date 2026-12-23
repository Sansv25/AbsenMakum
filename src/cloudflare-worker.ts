import vinextHandler from 'vinext/server/fetch-handler';
import { DurableObject } from 'cloudflare:workers';
import {
  BotGateStore,
  type BotGatePersistedState,
} from './lib/cloudflare/bot-gate-store';

export * from 'vinext/server/fetch-handler';

const STORAGE_KEY = 'bot_gate_state_v1';

export class BotGateDO extends DurableObject {
  private store: BotGateStore | null = null;
  private lastPersistedAt = 0;

  private async getStore(): Promise<BotGateStore> {
    if (!this.store) {
      const saved = await this.ctx.storage.get<BotGatePersistedState>(STORAGE_KEY);
      this.store = new BotGateStore(saved);
    }
    return this.store;
  }

  private async persistState(store: BotGateStore, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastPersistedAt < 25_000) return;
    this.lastPersistedAt = now;
    await this.ctx.storage.put(STORAGE_KEY, store.snapshot());
  }

  async fetch(request: Request): Promise<Response> {
    const store = await this.getStore();
    if (request.method === 'GET') {
      return Response.json(store.buildPublicStatus());
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const action = String(body.action || 'status');

    if (action === 'heartbeat' || action === 'poll') {
      const prevHasWork = store.snapshot().workState.hasQueuedWork;
      const result = store.heartbeat({
        bot_id: String(body.bot_id || ''),
        ig_user_id: typeof body.ig_user_id === 'string' ? body.ig_user_id : null,
        ig_username: typeof body.ig_username === 'string' ? body.ig_username : null,
        user_email: typeof body.user_email === 'string' ? body.user_email : null,
        hostname: typeof body.hostname === 'string' ? body.hostname : null,
        active_ticket_id:
          typeof body.active_ticket_id === 'string' ? body.active_ticket_id : null,
        status:
          body.status === 'paused' || body.status === 'offline' ? body.status : 'online',
      });
      await this.persistState(
        store,
        Boolean('conflict' in result && result.conflict) ||
          prevHasWork !== store.snapshot().workState.hasQueuedWork
      );
      return Response.json(result);
    }

    if (action === 'mark_idle') {
      const result = store.markIdle({
        bot_id: typeof body.bot_id === 'string' ? body.bot_id : undefined,
        workVersion: typeof body.workVersion === 'number' ? body.workVersion : undefined,
      });
      await this.persistState(store, true);
      return Response.json(result);
    }

    if (action === 'mark_offline') {
      const result = store.markOffline(String(body.bot_id || ''));
      await this.persistState(store, true);
      return Response.json(result);
    }

    if (action === 'check_cron_gate') {
      const result = store.checkCronGate({
        cronSlotKey: typeof body.cronSlotKey === 'string' ? body.cronSlotKey : '',
        minRetryCooldownMs:
          typeof body.minRetryCooldownMs === 'number' ? body.minRetryCooldownMs : undefined,
      });
      if (result.shouldRun) {
        await this.persistState(store, true);
      }
      return Response.json(result);
    }

    if (action === 'wake' || action === 'mark_recap_done') {
      const result = store.wake({
        reason: typeof body.reason === 'string' ? body.reason : action,
        hasQueuedWork:
          typeof body.hasQueuedWork === 'boolean' ? body.hasQueuedWork : undefined,
        autoQueueEnabled:
          typeof body.autoQueueEnabled === 'boolean' ? body.autoQueueEnabled : undefined,
        bumpConfig: Boolean(body.bumpConfig),
        bumpSchedule: Boolean(body.bumpSchedule),
        bumpWork: Boolean(body.bumpWork),
        dailyRecapDateDone:
          typeof body.dailyRecapDateDone === 'string' ? body.dailyRecapDateDone : undefined,
        cronSlotKey:
          typeof body.cronSlotKey === 'string' ? body.cronSlotKey : undefined,
      });
      await this.persistState(store, true);
      return Response.json(result);
    }

    return Response.json(store.buildPublicStatus());
  }
}

export default vinextHandler;
