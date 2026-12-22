import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBotGateStatus } from '@/lib/cloudflare/bot-gate-client';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const gate = await getBotGateStatus();
    if (gate && (gate.all_workers.length > 0 || gate.workState.lastWakeReason !== 'cold_start')) {
      return NextResponse.json(gate);
    }

    const supabase = await createClient();
    const nowMs = Date.now();

    // 1. Utamakan tabel multi-bot public.bot_workers (ambil semua worker agar status online & offline per tiket akurat)
    const { data: workerRows, error: workersErr } = await supabase
      .from('bot_workers')
      .select('bot_id, ig_user_id, ig_username, user_email, hostname, active_ticket_id, status, last_heartbeat')
      .order('last_heartbeat', { ascending: false });

    if (!workersErr && Array.isArray(workerRows)) {
      const allWorkers = workerRows.map((w) => {
        const diffMs = nowMs - new Date(w.last_heartbeat).getTime();
        const secondsAgo = Math.max(0, Math.floor(diffMs / 1000));
        const isOnline = w.status === 'online' && diffMs < 45000;
        return {
          ...w,
          is_online: isOnline,
          seconds_ago: secondsAgo,
        };
      });

      const activeWorkers = allWorkers.filter((w) => w.is_online);

      if (allWorkers.length > 0) {
        return NextResponse.json({
          online: activeWorkers.length > 0,
          online_count: activeWorkers.length,
          workers: activeWorkers,
          all_workers: allWorkers,
          user_email: activeWorkers[0]?.user_email || null,
          hostname: activeWorkers[0]?.hostname || null,
          last_seen: activeWorkers[0]?.last_heartbeat || null,
          seconds_ago: activeWorkers[0]?.seconds_ago ?? null,
        });
      }
    }

    // 2. Fallback ke heartbeat lama jika tabel bot_workers belum dimigrasi atau masih kosong
    const { data } = await supabase
      .from('ticketing_settings')
      .select('value, updated_at')
      .eq('key', 'bot_runner_heartbeat')
      .maybeSingle();

    if (!data?.value) {
      return NextResponse.json({
        online: false,
        online_count: 0,
        workers: [],
        message: 'Belum ada bot piket yang online',
      });
    }

    const hb = data.value as {
      online?: boolean;
      user_email?: string;
      hostname?: string;
      timestamp?: string;
      ig_username?: string;
    };
    const lastTimestamp = new Date(hb.timestamp || data.updated_at).getTime();
    const diffMs = nowMs - lastTimestamp;
    const isOnline = Boolean(hb.online) && diffMs < 45000;

    return NextResponse.json({
      online: isOnline,
      online_count: isOnline ? 1 : 0,
      workers: isOnline
        ? [
            {
              bot_id: 'legacy',
              ig_user_id: '',
              ig_username: hb.ig_username || null,
              user_email: hb.user_email || 'Petugas Piket',
              hostname: hb.hostname || 'PC Lokal',
              active_ticket_id: null,
              status: 'online',
              last_heartbeat: hb.timestamp || data.updated_at,
              seconds_ago: Math.max(0, Math.floor(diffMs / 1000)),
            },
          ]
        : [],
      user_email: hb.user_email || null,
      hostname: hb.hostname || null,
      last_seen: hb.timestamp || data.updated_at,
      seconds_ago: Math.max(0, Math.floor(diffMs / 1000)),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error fetching bot status';
    return NextResponse.json({ error: message, online: false, online_count: 0, workers: [] }, { status: 500 });
  }
}
