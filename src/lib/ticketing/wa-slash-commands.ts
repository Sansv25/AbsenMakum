import type { SupabaseClient } from '@supabase/supabase-js';
import {
  evaluateTodayPiketReminders,
  sendFonnteWhatsApp,
  type PiketWaReminderSettings,
} from '@/lib/data/piket-reminder';
import { formatDateWITA, getStatusLabel, getWitaDateKey } from '@/lib/ticketing/format';
import type { TicketStatus } from '@/lib/ticketing/types';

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

  butuhadmin: 'butuhadmin',
  needsadmin: 'butuhadmin',
  admin: 'butuhadmin',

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

  piket: 'piket',
  jadwal: 'piket',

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
    '🤖 *DAFTAR PERINTAH BOT WA ICONNET*',
    '_Cukup ketik perintah di grup (bisa pakai `/` atau `.`) tanpa perlu buka web:_',
    '',
    '🔎 *Cek Status & Hasil Tiket:*',
    '• `/cek <ID/Nama>` — Cek status & nomor tiket pelanggan',
    '• `/hasil` — Daftar tiket selesai & nomor tiket hari ini',
    '• `/antrean` — Lihat tiket yang sedang dikerjakan & menunggu',
    '• `/bot` — Cek apakah bot piket sedang aktif/online',
    '• `/rekap` — Statistik ringkas tiket hari ini',
    '• `/butuhadmin` — Daftar tiket yang perlu pengecekan petugas',
    '',
    '📝 *Template Formulir (Siap Salin):*',
    '• `/formulir` — Panduan & daftar template formulir',
    '• `/formgangguan` — Template laporan *Gangguan*',
    '• `/formpw` — Template *Ganti Password / Nama WiFi* (8–12 karakter)',
    '• `/formfdb` — Template *Fix Billing (FDB)*',
    '',
    '🗓️ *Info Piket & Konfirmasi:*',
    '• `/piket` — Jadwal petugas piket hari ini (WITA)',
    '• `/lanjut` — Tetap proses bila pelanggan punya riwayat < 7 hari',
  ].join('\n');
}

function buildFormulirMenuText(): string {
  return [
    '📋 *PANDUAN & TEMPLATE FORMULIR AUTO-TIKET*',
    '',
    'Pilih format sesuai kebutuhan (ketik perintah di bawah untuk menyalin template):',
    '1️⃣ `/formgangguan` — Laporan gangguan jaringan (LOS / putus / lemot)',
    '2️⃣ `/formpw` — Ganti Password / Nama WiFi *(password wajib 8–12 karakter)*',
    '3️⃣ `/formfdb` — Fix Billing / sinkronisasi pembayaran LUNAS',
    '',
    '💡 *Tips Penggunaan:*',
    '• Kirim formulir sebagai *pesan teks* (tanpa gambar jika masih Fonnte Free).',
    '• Format bebas/tidak rapi yang berisi ID Pelanggan & keluhan tetap otomatis diteruskan mentah ke CS `@iconnet.here` (tambahkan `#raw` jika ingin memaksa teks mentah).',
    '• Jika pelanggan punya tiket < 7 hari terakhir, balas `/lanjut` untuk tetap memproses.',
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
  const [
    { data: workerRows },
    { data: settingsRows },
    { data: activeTicketRows },
  ] = await Promise.all([
    supabase
      .from('bot_workers')
      .select('bot_id, ig_user_id, ig_username, user_email, hostname, active_ticket_id, status, last_heartbeat')
      .order('last_heartbeat', { ascending: false }),
    supabase
      .from('ticketing_settings')
      .select('key, value, updated_at')
      .in('key', ['bot_runner_heartbeat', 'auto_queue_enabled', 'ai_monitoring_enabled']),
    supabase
      .from('tickets')
      .select('id, name, customer_id, status, runner_id')
      .in('status', ['queued', 'in_conversation', 'needs_admin']),
  ]);

  const activeTickets = (activeTicketRows || []) as Array<{
    id: string;
    name?: string | null;
    customer_id?: string | null;
    status?: string | null;
    runner_id?: string | null;
  }>;
  const ticketById = new Map(activeTickets.map((t) => [t.id, t]));

  const autoQueueRow = settingsRows?.find((r) => r.key === 'auto_queue_enabled');
  const monitoringRow = settingsRows?.find((r) => r.key === 'ai_monitoring_enabled');
  const autoQueueOn = autoQueueRow ? autoQueueRow.value !== false : true;
  const monitoringOn = monitoringRow ? Boolean(monitoringRow.value) : false;

  const queuedCount = activeTickets.filter((t) => t.status === 'queued').length;
  const inConvCount = activeTickets.filter((t) => t.status === 'in_conversation').length;
  const needsAdminCount = activeTickets.filter((t) => t.status === 'needs_admin').length;

  const workers = Array.isArray(workerRows)
    ? (workerRows as Array<{
        bot_id: string;
        ig_username?: string | null;
        hostname?: string | null;
        active_ticket_id?: string | null;
        status?: string | null;
        last_heartbeat: string;
      }>).map((w) => {
        const diffMs = nowMs - new Date(w.last_heartbeat).getTime();
        const secondsAgo = Math.max(0, Math.floor(diffMs / 1000));
        const isOnline = w.status === 'online' && diffMs < 45_000;
        return { ...w, secondsAgo, isOnline };
      })
    : [];

  const onlineWorkers = workers.filter((w) => w.isOnline);
  const offlineWorkers = workers.filter((w) => !w.isOnline);

  const lines: string[] = [
    '🤖 *STATUS BOT AUTO-TIKET ICONNET*',
    `• Bot Aktif: *${onlineWorkers.length}* online` +
      (workers.length > 0 ? ` (dari ${workers.length} akun terdaftar)` : ''),
    `• Auto Antrean: *${autoQueueOn ? 'AKTIF' : 'NONAKTIF'}* | Mode Monitoring: *${monitoringOn ? 'ON' : 'OFF'}*`,
    `• Tiket: *${inConvCount}* dikerjakan • *${queuedCount}* antrean • *${needsAdminCount}* butuh admin`,
  ];

  if (onlineWorkers.length > 0) {
    lines.push('', '*Bot yang Sedang Online:*');
    onlineWorkers.forEach((w, idx) => {
      const igLabel = w.ig_username ? `@${w.ig_username}` : w.bot_id;
      const hostLabel = w.hostname ? ` (${w.hostname})` : '';
      const workingTicket = w.active_ticket_id ? ticketById.get(w.active_ticket_id) : null;
      const taskLabel = workingTicket
        ? `Garap: *${workingTicket.name}* (\`${workingTicket.customer_id}\`)`
        : 'Standby / Siap antrean';
      lines.push(`${idx + 1}. 🟢 *${igLabel}*${hostLabel} — ${taskLabel} _(${w.secondsAgo}d lalu)_`);
    });
  } else {
    // Fallback heartbeat lama jika bot_workers belum terisi
    const hbRow = settingsRows?.find((r) => r.key === 'bot_runner_heartbeat');
    const hbVal = (hbRow?.value && typeof hbRow.value === 'object' ? hbRow.value : null) as {
      online?: boolean;
      hostname?: string;
      ig_username?: string;
      timestamp?: string;
    } | null;
    const hbAge = hbVal
      ? Math.max(0, Math.floor((nowMs - new Date(hbVal.timestamp || hbRow?.updated_at || 0).getTime()) / 1000))
      : null;
    if (hbVal?.online && hbAge !== null && hbAge < 45) {
      lines.push(
        '',
        `🟢 1 Bot Legacy Online: *${hbVal.ig_username ? `@${hbVal.ig_username}` : 'Bot Piket'}* (${hbVal.hostname || 'PC Lokal'}) _(${hbAge}d lalu)_`
      );
    } else {
      lines.push(
        '',
        '🔴 *Belum ada bot piket yang aktif saat ini.*',
        '_Formulir yang dikirim tetap tersimpan di antrean. Mohon menunggu hingga bot piket aktif ya 🙏_'
      );
    }
  }

  if (offlineWorkers.length > 0 && onlineWorkers.length > 0) {
    const offList = offlineWorkers
      .slice(0, 4)
      .map((w) => (w.ig_username ? `@${w.ig_username}` : w.bot_id))
      .join(', ');
    lines.push('', `⚪ Offline (${offlineWorkers.length}): ${offList}`);
  }

  return lines.join('\n');
}

async function handleAntreanCommand(supabase: SupabaseClient): Promise<string> {
  const nowMs = Date.now();
  const [{ data: activeRows }, { data: queueSetting }, { data: workerRows }] = await Promise.all([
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
    supabase
      .from('bot_workers')
      .select('status, last_heartbeat'),
  ]);
  const onlineBotCount = Array.isArray(workerRows)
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

async function handleButuhAdminCommand(supabase: SupabaseClient): Promise<string> {
  const { data } = await supabase
    .from('tickets')
    .select('id, customer_id, name, runner_label, updated_at')
    .eq('status', 'needs_admin')
    .order('updated_at', { ascending: false })
    .limit(10);

  const list = (data || []) as Array<{
    customer_id?: string | null;
    name?: string | null;
    runner_label?: string | null;
    updated_at?: string | null;
  }>;

  if (list.length === 0) {
    return '✅ Tidak ada tiket berstatus *Butuh Admin* saat ini.';
  }

  const lines = [`⚠️ *DAFTAR TIKET PERLU PENGECEKAN PETUGAS (${list.length}):*`, ''];
  list.forEach((t, i) => {
    const bot = t.runner_label ? ` — ${t.runner_label}` : '';
    lines.push(`${i + 1}. *${t.name}* (\`${t.customer_id}\`)${bot}`);
  });
  lines.push('', '_Mohon menunggu tindak lanjut dari petugas piket ya 🙏_');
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

async function handlePiketTodayCommand(
  supabase: SupabaseClient,
  settings: PiketWaReminderSettings
): Promise<string> {
  const evalRes = await evaluateTodayPiketReminders(supabase, settings);
  if (evalRes.isDayOff) {
    return `🗓️ *JADWAL PIKET (${evalRes.dateStr} WITA)*\nHari ini tercatat libur (${evalRes.holidayName || 'Akhir Pekan'}).`;
  }
  if (evalRes.candidates.length === 0) {
    return `🗓️ *JADWAL PIKET (${evalRes.dateStr} WITA)*\nBelum ada petugas terjadwal piket hari ini.`;
  }

  const lines = [`🧑‍💻 *JADWAL PIKET HARI INI (${evalRes.dateStr} WITA)*`, ''];
  evalRes.candidates.forEach((c, i) => {
    const icon =
      c.attendanceStatus === 'lengkap' ? '✅' : c.attendanceStatus === 'sebagian' ? '🟡' : '⏳';
    const st =
      c.attendanceStatus === 'lengkap'
        ? 'Sudah lengkap'
        : c.attendanceStatus === 'sebagian'
        ? 'Sudah mulai'
        : 'Belum absen';
    lines.push(
      `${i + 1}. ${icon} *${c.memberName}* — ${c.jobLabelText} (${c.shiftCode}, ${c.scheduleTime}) • _${st}_`
    );
  });
  return lines.join('\n');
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
    case 'butuhadmin':
      responseText = await handleButuhAdminCommand(params.supabase);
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
    case 'piket':
      responseText = await handlePiketTodayCommand(params.supabase, params.settings);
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
