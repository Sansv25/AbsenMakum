import type { SupabaseClient } from '@supabase/supabase-js';
import {
  sendFonnteWhatsApp,
  type PiketWaReminderSettings,
} from '@/lib/data/piket-reminder';
import { formatDateWITA, getStatusLabel, getWitaDateKey } from '@/lib/ticketing/format';
import type { TicketStatus } from '@/lib/ticketing/types';
import { getBotGateStatus } from '@/lib/cloudflare/bot-gate-client';

export interface ParsedSlashCommand {
  prefix: '/' | '.';
  command: string;
  args: string;
}

const COMMAND_ALIASES: Record<string, string> = {
  help: 'help',
  menu: 'help',
  cmd: 'help',
  commands: 'help',
  bantuan: 'help',

  bot: 'bot',
  bots: 'bot',
  statusbot: 'bot',
  botstatus: 'bot',

  antrean: 'antrean',
  antrian: 'antrean',
  queue: 'antrean',

  rekap: 'rekap',
  hariini: 'rekap',
  stats: 'rekap',

  hasil: 'hasil',
  selesai: 'hasil',
  output: 'hasil',
  tikethariini: 'hasil',

  cek: 'cek',
  cari: 'cek',
  tiket: 'cek',

  batal: 'batal',
  cancel: 'batal',
  hapus: 'batal',

  formulir: 'formulir',
  form: 'formulir',
  template: 'formulir',

  formgangguan: 'formgangguan',
  gangguan: 'formgangguan',

  formpw: 'formpw',
  gantipw: 'formpw',
  ubahdata: 'formpw',
  ubahpw: 'formpw',
  pw: 'formpw',

  formfdb: 'formfdb',
  fixbill: 'formfdb',
  fdb: 'formfdb',

  idgrup: 'idgrup',
  grupid: 'idgrup',
  groupid: 'idgrup',
};

export function parseWaSlashCommand(rawMessage: string): ParsedSlashCommand | null {
  const trimmed = String(rawMessage || '').trim();
  if (!trimmed) return null;

  // Izinkan pertanyaan singkat tanpa prefix seperti "cek bot" atau "ada bot on?"
  if (
    /^(?:cek\s*bot|status\s*bot|ada\s*bot(?:\s*(?:on|aktif))?|bot\s*(?:on|aktif|offline|mati|hidup))\s*\??$/i.test(
      trimmed
    )
  ) {
    return { prefix: '/', command: 'bot', args: '' };
  }

  const match = trimmed.match(/^([/.])([a-z][a-z0-9_-]{1,24})(?:\s+([\s\S]+))?$/i);
  if (!match) return null;

  const prefix = match[1] as '/' | '.';
  const rawCmd = match[2].toLowerCase();
  const canonical = COMMAND_ALIASES[rawCmd];
  if (!canonical) return null;

  return {
    prefix,
    command: canonical,
    args: (match[3] || '').trim(),
  };
}

function buildHelpText(): string {
  return [
    '🤖 *PERINTAH BOT WA*',
    '_(bisa pakai / atau .)_',
    '',
    '🔎 *Tiket & Status*',
    '/cek <id> • Cek tiket',
    '/hasil • Selesai hari ini',
    '/antrean • Cek antrean',
    '/batal <id> • Batal antrean',
    '/bot • Status bot',
    '/rekap • Rekap hari ini',
    '',
    '📝 *Template Formulir*',
    '/formulir • Menu formulir',
    '/formgangguan • Form gangguan',
    '/formpw • Form ganti WiFi',
    '/formfdb • Form Fix Billing',
  ].join('\n');
}

function buildFormulirMenuText(): string {
  return [
    '📋 *TEMPLATE FORMULIR*',
    '/formgangguan • Gangguan',
    '/formpw • Ganti WiFi/PW *(8–12)*',
    '/formfdb • Fix Billing (LUNAS)',
    '',
    '_Kirim teks saja (atau tambah #raw untuk format bebas)._',
  ].join('\n');
}

function buildFormGangguanTemplate(): string {
  return [
    'ID Pelanggan: ',
    'ID PLN: ',
    'No Telp/WA: ',
    'Nama Pelanggan: ',
    'Alamat: ',
    'Email: ',
    'Regional: BALI & NUSA TENGGARA',
    'Kantor Perwakilan: ',
    '',
    'Keluhan: ',
  ].join('\n');
}

function buildFormPwTemplate(): string {
  return [
    'ID Pelanggan: ',
    'ID PLN: ',
    'No Telp/WA: ',
    'Nama Pelanggan: ',
    'Alamat: ',
    'Email: ',
    'Regional: BALI & NUSA TENGGARA',
    'Kantor Perwakilan: ',
    '',
    'Nama wifi baru: ',
    'Password baru: ',
    '',
    '_(Catatan: Password baru wajib 8–12 karakter, maksimal 12 karakter)_',
  ].join('\n');
}

function buildFormFdbTemplate(): string {
  const ym = getWitaDateKey(new Date()).slice(0, 7) || '2026-12';
  return [
    'ID Pelanggan: ',
    'ID PLN: ',
    'No Telp/WA: ',
    'Nama Pelanggan: ',
    'Alamat: ',
    'Email: ',
    'Regional: BALI & NUSA TENGGARA',
    'Kantor Perwakilan: ',
    '',
    'Status: LUNAS',
    `Tahun Bulan: ${ym}`,
    'No. Invoice: ',
    'Rp Total: ',
    'Tgl Lunas: ',
    'Periode Penggunaan: ',
    'Keluhan: Buatkan Tiket FDB / sinkronisasi status pembayaran pelanggan.',
  ].join('\n');
}

async function handleBotStatusCommand(supabase: SupabaseClient): Promise<string> {
  const nowMs = Date.now();
  const gate = await getBotGateStatus();
  const useGateWorkers = Boolean(
    gate && (gate.all_workers.length > 0 || gate.workState.lastWakeReason !== 'cold_start')
  );

  const [workerRes, settingsRes, activeTicketRes] = await Promise.all([
    useGateWorkers
      ? Promise.resolve({ data: null })
      : supabase
          .from('bot_workers')
          .select('bot_id, ig_user_id, ig_username, active_ticket_id, status, last_heartbeat')
          .order('last_heartbeat', { ascending: false }),
    useGateWorkers
      ? Promise.resolve({ data: null })
      : supabase
          .from('ticketing_settings')
          .select('key, value, updated_at')
          .eq('key', 'bot_runner_heartbeat'),
    supabase
      .from('tickets')
      .select('id, name, customer_id, status, runner_id')
      .in('status', ['queued', 'in_conversation', 'needs_admin']),
  ]);
  const workerRows = useGateWorkers ? gate!.all_workers : workerRes.data;
  const settingsRows = settingsRes.data;
  const activeTicketRows = activeTicketRes.data;

  const activeTickets = (activeTicketRows || []) as Array<{
    id: string;
    name?: string | null;
    customer_id?: string | null;
    status?: string | null;
    runner_id?: string | null;
  }>;
  const ticketById = new Map(activeTickets.map((t) => [t.id, t]));

  const queuedCount = activeTickets.filter((t) => t.status === 'queued').length;
  const inConvCount = activeTickets.filter((t) => t.status === 'in_conversation').length;
  const needsAdminCount = activeTickets.filter((t) => t.status === 'needs_admin').length;

  const workers = Array.isArray(workerRows)
    ? (workerRows as Array<{
        bot_id: string;
        ig_username?: string | null;
        active_ticket_id?: string | null;
        status?: string | null;
        last_heartbeat: string;
      }>).map((w) => {
        const diffMs = nowMs - new Date(w.last_heartbeat).getTime();
        const isOnline = w.status === 'online' && diffMs < 45_000;
        return { ...w, isOnline };
      })
    : [];

  const onlineWorkers = workers.filter((w) => w.isOnline);

  const lines: string[] = [];

  if (onlineWorkers.length > 0) {
    lines.push(
      `🟢 *${onlineWorkers.length} Bot Aktif* • Antrean: *${queuedCount}* • Dikerjakan: *${inConvCount}*` +
        (needsAdminCount > 0 ? ` • Butuh Admin: *${needsAdminCount}*` : '')
    );
    onlineWorkers.forEach((w, idx) => {
      const igLabel = w.ig_username ? `@${w.ig_username}` : w.bot_id;
      const workingTicket = w.active_ticket_id ? ticketById.get(w.active_ticket_id) : null;
      const taskLabel = workingTicket
        ? `Garap: *${workingTicket.name}* (\`${workingTicket.customer_id}\`)`
        : 'Standby';
      lines.push(`${idx + 1}. *${igLabel}* — ${taskLabel}`);
    });
  } else {
    // Fallback heartbeat lama jika bot_workers belum terisi
    const hbRow = settingsRows?.find((r) => r.key === 'bot_runner_heartbeat');
    const hbVal = (hbRow?.value && typeof hbRow.value === 'object' ? hbRow.value : null) as {
      online?: boolean;
      ig_username?: string;
      timestamp?: string;
    } | null;
    const hbAge = hbVal
      ? Math.max(0, Math.floor((nowMs - new Date(hbVal.timestamp || hbRow?.updated_at || 0).getTime()) / 1000))
      : null;
    if (hbVal?.online && hbAge !== null && hbAge < 45) {
      lines.push(
        `🟢 *1 Bot Aktif* (${hbVal.ig_username ? `@${hbVal.ig_username}` : 'Bot Piket'}) • Antrean: *${queuedCount}*`
      );
    } else {
      lines.push(
        `🔴 *Bot Sedang Offline*${queuedCount > 0 ? ` • Antrean: *${queuedCount}*` : ''}`,
        'Tiket masuk tetap tersimpan di antrean. Mohon menunggu hingga bot piket aktif ya 🙏'
      );
    }
  }

  return lines.join('\n');
}

async function handleAntreanCommand(supabase: SupabaseClient): Promise<string> {
  const nowMs = Date.now();
  const gate = await getBotGateStatus();
  const useGateWorkers = Boolean(
    gate && (gate.all_workers.length > 0 || gate.workState.lastWakeReason !== 'cold_start')
  );
  const [{ data: activeRows }, { data: queueSetting }, workerRes] = await Promise.all([
    supabase
      .from('tickets')
      .select('id, customer_id, name, status, runner_label, created_at')
      .in('status', ['queued', 'in_conversation', 'needs_admin'])
      .order('created_at', { ascending: true }),
    supabase
      .from('ticketing_settings')
      .select('value')
      .eq('key', 'queue_order')
      .maybeSingle(),
    useGateWorkers
      ? Promise.resolve({ data: null })
      : supabase.from('bot_workers').select('status, last_heartbeat'),
  ]);
  const workerRows = workerRes.data;
  const onlineBotCount = useGateWorkers
    ? gate!.online_count
    : Array.isArray(workerRows)
    ? (workerRows as Array<{ status?: string | null; last_heartbeat?: string | null }>).filter(
        (w) => w.status === 'online' && w.last_heartbeat && nowMs - Date.parse(w.last_heartbeat) < 45_000
      ).length
    : 0;

  const rows = (activeRows || []) as Array<{
    id: string;
    customer_id?: string | null;
    name?: string | null;
    status: TicketStatus;
    runner_label?: string | null;
    created_at: string;
  }>;

  const queueOrder = Array.isArray(queueSetting?.value) ? (queueSetting.value as string[]) : [];
  const inConv = rows.filter((r) => r.status === 'in_conversation');
  const needsAdmin = rows.filter((r) => r.status === 'needs_admin');
  const queued = rows
    .filter((r) => r.status === 'queued')
    .sort((a, b) => {
      const ia = queueOrder.indexOf(a.id);
      const ib = queueOrder.indexOf(b.id);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    });

  const lines: string[] = [
    '📋 *STATUS ANTREAN TIKET*',
    `• Sedang Berjalan: *${inConv.length}*`,
    `• Menunggu di Antrean: *${queued.length}*`,
    `• Butuh Admin: *${needsAdmin.length}*`,
  ];

  if (inConv.length > 0) {
    lines.push('', '⏳ *Sedang Dikerjakan Bot:*');
    inConv.slice(0, 6).forEach((t, i) => {
      const bot = t.runner_label ? ` _(${t.runner_label})_` : '';
      lines.push(`${i + 1}. *${t.name}* (\`${t.customer_id}\`)${bot}`);
    });
  }

  if (queued.length > 0) {
    lines.push('', '🕒 *Antrean Berikutnya:*');
    queued.slice(0, 8).forEach((t, i) => {
      lines.push(`${i + 1}. *${t.name}* (\`${t.customer_id}\`)`);
    });
    if (queued.length > 8) {
      lines.push(`_...dan ${queued.length - 8} antrean lainnya._`);
    }
  } else if (inConv.length === 0 && needsAdmin.length === 0) {
    lines.push('', '✨ Semua antrean tiket sedang kosong.');
  }

  if (onlineBotCount === 0 && queued.length > 0) {
    lines.push('', '🔴 _Bot piket sedang offline, mohon menunggu hingga bot aktif untuk memproses antrean ya 🙏_');
  }

  return lines.join('\n');
}

async function handleHasilHariIniCommand(supabase: SupabaseClient): Promise<string> {
  const todayWita = getWitaDateKey(new Date());
  const { data } = await supabase
    .from('tickets')
    .select('customer_id, name, status, ticket_number, updated_at, created_at')
    .in('status', ['ticket_issued', 'closed'])
    .order('updated_at', { ascending: false })
    .limit(100);

  const todayDone = ((data || []) as Array<{
    customer_id?: string | null;
    name?: string | null;
    status: TicketStatus;
    ticket_number?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  }>).filter((t) => getWitaDateKey(t.updated_at || t.created_at || '') === todayWita);

  if (todayDone.length === 0) {
    return `📋 *HASIL TIKET HARI INI (${todayWita} WITA)*\nBelum ada tiket yang selesai / terbit hari ini.`;
  }

  const lines = [`✅ *HASIL TIKET SELESAI HARI INI (${todayWita} WITA):*`, ''];
  todayDone.slice(0, 15).forEach((t, i) => {
    const out = t.ticket_number ? `*${t.ticket_number}*` : getStatusLabel(t.status);
    lines.push(`${i + 1}. *${t.name || '-'}* (\`${t.customer_id || '-'}\`) → ${out}`);
  });
  if (todayDone.length > 15) {
    lines.push('', `_...dan ${todayDone.length - 15} tiket selesai lainnya. Gunakan \`/cek <ID/Nama>\` untuk cari spesifik._`);
  }
  return lines.join('\n');
}

async function handleRekapHariIniCommand(supabase: SupabaseClient): Promise<string> {
  const todayWita = getWitaDateKey(new Date());
  const { data } = await supabase
    .from('tickets')
    .select('id, status, created_at')
    .order('created_at', { ascending: false })
    .limit(300);

  const todayRows = ((data || []) as Array<{ status: TicketStatus; created_at: string }>).filter(
    (t) => getWitaDateKey(t.created_at) === todayWita
  );

  const counts = {
    total: todayRows.length,
    issued: todayRows.filter((t) => t.status === 'ticket_issued').length,
    closed: todayRows.filter((t) => t.status === 'closed').length,
    inConv: todayRows.filter((t) => t.status === 'in_conversation').length,
    queued: todayRows.filter((t) => t.status === 'queued').length,
    needsAdmin: todayRows.filter((t) => t.status === 'needs_admin').length,
    failed: todayRows.filter((t) => t.status === 'failed').length,
  };

  return [
    `📊 *REKAP TIKET HARI INI (${todayWita} WITA)*`,
    `• Total Masuk: *${counts.total}* tiket`,
    `• 🎫 Tiket Terbit: *${counts.issued}*`,
    `• ✅ Selesai / Non-Tiket: *${counts.closed}*`,
    `• ⏳ Sedang Berjalan: *${counts.inConv}*`,
    `• 🕒 Dalam Antrean: *${counts.queued}*`,
    `• ⚠️ Butuh Admin: *${counts.needsAdmin}*`,
    ...(counts.failed > 0 ? [`• ❌ Gagal: *${counts.failed}*`] : []),
  ].join('\n');
}

async function handleCekTiketCommand(supabase: SupabaseClient, query: string): Promise<string> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return 'ℹ️ Gunakan format: `/cek <ID Pelanggan atau Nama>`\nContoh: `/cek 151001000978` atau `/cek farida`';
  }

  let matches: Array<{
    customer_id?: string | null;
    name?: string | null;
    status: TicketStatus;
    ticket_number?: string | null;
    created_at?: string | null;
  }> = [];

  if (/^\d{6,16}$/.test(cleanQuery)) {
    const { data } = await supabase
      .from('tickets')
      .select('customer_id, name, status, ticket_number, created_at')
      .eq('customer_id', cleanQuery)
      .order('created_at', { ascending: false })
      .limit(3);
    matches = (data || []) as typeof matches;
  } else {
    const lowerQ = cleanQuery.toLowerCase();
    const { data } = await supabase
      .from('tickets')
      .select('customer_id, name, status, ticket_number, created_at')
      .order('created_at', { ascending: false })
      .limit(150);
    matches = ((data || []) as typeof matches)
      .filter(
        (t) =>
          (t.name || '').toLowerCase().includes(lowerQ) ||
          (t.customer_id || '').toLowerCase().includes(lowerQ)
      )
      .slice(0, 3);
  }

  if (matches.length === 0) {
    return `🔎 Tidak ditemukan tiket dengan kata kunci *"${cleanQuery}"*.`;
  }

  const lines = [`🎫 *HASIL PENCARIAN TIKET ("${cleanQuery}"):*`, ''];
  matches.forEach((t, i) => {
    const stLabel = getStatusLabel(t.status);
    const tgl = t.created_at ? formatDateWITA(t.created_at) : '-';
    const out = t.ticket_number ? `\n   Output/No. Tiket: *${t.ticket_number}*` : '';
    lines.push(`${i + 1}. *${t.name}* (\`${t.customer_id}\`)\n   Status: *${stLabel}* • ${tgl}${out}`);
  });
  return lines.join('\n');
}

async function handleBatalAntreanCommand(supabase: SupabaseClient, query: string): Promise<string> {
  const cleanId = query.replace(/\D+/g, '').trim();
  if (!cleanId) {
    return 'ℹ️ Format: `/batal <ID Pelanggan>` (contoh: `/batal 151000941218`)';
  }

  const { data: candidates } = await supabase
    .from('tickets')
    .select('id, name, customer_id, status')
    .eq('customer_id', cleanId)
    .in('status', ['queued', 'in_conversation', 'needs_admin'])
    .order('created_at', { ascending: false })
    .limit(3);

  const list = (candidates || []) as Array<{
    id: string;
    name?: string | null;
    customer_id?: string | null;
    status: TicketStatus;
  }>;

  const queuedTicket = list.find((t) => t.status === 'queued');
  if (!queuedTicket) {
    if (list.length > 0) {
      return `ℹ️ Tiket \`${cleanId}\` sudah berstatus *${getStatusLabel(list[0].status)}* dan tidak bisa dibatalkan lewat WA.`;
    }
    return `🔎 Tidak ada tiket di *Antrean* untuk ID \`${cleanId}\`.`;
  }

  const { error: delErr } = await supabase
    .from('tickets')
    .delete()
    .eq('id', queuedTicket.id)
    .eq('status', 'queued');

  if (delErr) {
    return `❌ Gagal membatalkan tiket \`${cleanId}\`: ${delErr.message}`;
  }

  try {
    const { data: queueSetting } = await supabase
      .from('ticketing_settings')
      .select('value')
      .eq('key', 'queue_order')
      .maybeSingle();
    if (Array.isArray(queueSetting?.value)) {
      const nextOrder = (queueSetting.value as string[]).filter((id) => id !== queuedTicket.id);
      await supabase.from('ticketing_settings').upsert({
        key: 'queue_order',
        value: nextOrder,
        updated_at: new Date().toISOString(),
      });
    }
  } catch {
    // Abaikan jika gagal sinkronkan queue_order
  }

  return `🗑️ *Dibatalkan:* ${queuedTicket.name || '-'} (\`${cleanId}\`) dihapus dari antrean.`;
}

export async function tryHandleWaSlashCommand(params: {
  supabase: SupabaseClient;
  fonnteToken: string;
  settings: PiketWaReminderSettings;
  replyTarget: string;
  isGroup: boolean;
  senderName?: string;
  message: string;
  inboxId?: string;
}): Promise<{
  matched: boolean;
  command?: string;
  replied?: boolean;
  detail?: string;
}> {
  const parsed = parseWaSlashCommand(params.message);
  if (!parsed) {
    return { matched: false };
  }

  let responseText = '';
  switch (parsed.command) {
    case 'help':
      responseText = buildHelpText();
      break;
    case 'formulir':
      responseText = buildFormulirMenuText();
      break;
    case 'formgangguan':
      responseText = buildFormGangguanTemplate();
      break;
    case 'formpw':
      responseText = buildFormPwTemplate();
      break;
    case 'formfdb':
      responseText = buildFormFdbTemplate();
      break;
    case 'bot':
      responseText = await handleBotStatusCommand(params.supabase);
      break;
    case 'antrean':
      responseText = await handleAntreanCommand(params.supabase);
      break;
    case 'rekap':
      responseText = await handleRekapHariIniCommand(params.supabase);
      break;
    case 'hasil':
      responseText = await handleHasilHariIniCommand(params.supabase);
      break;
    case 'cek':
      responseText = await handleCekTiketCommand(params.supabase, parsed.args);
      break;
    case 'batal':
      responseText = await handleBatalAntreanCommand(params.supabase, parsed.args);
      break;
    case 'idgrup':
      responseText = params.isGroup
        ? `🆔 *Info Grup WA*\n• ID Grup: \`${params.replyTarget}\`${params.senderName ? `\n• Dicek oleh: ${params.senderName}` : ''}`
        : 'ℹ️ Perintah `/idgrup` hanya untuk mengecek ID di dalam Grup WA.';
      break;
    default:
      return { matched: false };
  }

  if (!params.fonnteToken) {
    return { matched: true, command: parsed.command, replied: false, detail: 'missing_fonnte_token' };
  }

  const sendRes = await sendFonnteWhatsApp({
    token: params.fonnteToken,
    target: params.replyTarget,
    message: responseText,
    inboxid: params.inboxId,
  });

  return {
    matched: true,
    command: parsed.command,
    replied: sendRes.ok,
    detail: sendRes.detail,
  };
}
