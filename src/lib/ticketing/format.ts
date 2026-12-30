import { TicketStatus, TicketMode, TicketCategory, Ticket, BotStatusResponse, BotWorkerInfo } from './types';

export function getStatusLabel(status: TicketStatus): string {
  switch (status) {
    case 'queued':
      return 'Antrean';
    case 'in_conversation':
      return 'Sedang Berjalan';
    case 'needs_admin':
      return 'Butuh Admin';
    case 'ticket_issued':
      return 'Tiket Terbit';
    case 'closed':
      return 'Selesai';
    case 'failed':
      return 'Gagal';
    default:
      return status;
  }
}

export function getStatusBadgeClass(status: TicketStatus): string {
  switch (status) {
    case 'queued':
      return 'bg-amber-50 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800';
    case 'in_conversation':
      return 'bg-blue-50 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800 animate-pulse';
    case 'needs_admin':
      return 'bg-rose-50 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800';
    case 'ticket_issued':
      return 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800';
    case 'closed':
      return 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700';
    case 'failed':
      return 'bg-red-50 dark:bg-red-950/70 text-red-800 dark:text-red-300 border-red-300 dark:border-red-800';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export function getModeLabel(mode: TicketMode): string {
  return mode === 'ai' ? 'AI Otomatis' : 'Manual';
}

export function formatDateWITA(isoString?: string | null): string {
  if (!isoString) return '-';
  try {
    const date = new Date(isoString);
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Makassar',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date) + ' WITA';
  } catch {
    return isoString;
  }
}

export function formatTimeWITA(isoString?: string | null): string {
  if (!isoString) return '';
  try {
    const date = new Date(isoString);
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Makassar',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return '';
  }
}

export function getWitaDateKey(isoString?: string | Date | null): string {
  if (!isoString) return '';
  try {
    const date = isoString instanceof Date ? isoString : new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Makassar',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return '';
  }
}

export function isOfficialTicketNumber(ticketNumber?: string | null): boolean {
  if (!ticketNumber) return false;
  const trimmed = ticketNumber.trim().toUpperCase();
  return /^[A-Z0-9]{6,12}$/.test(trimmed) && (/\d/.test(trimmed) || /^(?:R[A-Z]{7}|IN[A-Z]{6})$/.test(trimmed));
}

export function isNonTicketTicket(ticket: Pick<Ticket, 'status' | 'ticket_number'>): boolean {
  if (isOfficialTicketNumber(ticket.ticket_number)) {
    return false;
  }
  if (ticket.status === 'ticket_issued') {
    return false;
  }
  return (
    ticket.status === 'closed' ||
    ticket.status === 'failed' ||
    Boolean(ticket.ticket_number && ticket.ticket_number.trim().length > 0)
  );
}

export interface TicketRunnerStatus {
  hasBotRunner: boolean;
  isOffline: boolean;
  worker: BotWorkerInfo | null;
}

/**
 * Mengecek apakah bot yang sedang menjalankan tiket aktif sedang offline/mati.
 * Mengembalikan isOffline = false jika botStatus belum selesai dimuat (null) agar tidak berkedip palsu.
 */
export function getTicketRunnerStatus(
  ticket: Pick<Ticket, 'status' | 'runner_id' | 'runner_ig_id' | 'runner_label'>,
  botStatus: BotStatusResponse | null
): TicketRunnerStatus {
  const isActiveTicket = ticket.status === 'in_conversation' || ticket.status === 'needs_admin';
  const hasBotRunner = Boolean(ticket.runner_id || ticket.runner_ig_id || ticket.runner_label);

  if (!isActiveTicket || !hasBotRunner || !botStatus) {
    return { hasBotRunner, isOffline: false, worker: null };
  }

  const onlineWorkers = botStatus.workers || [];
  const allWorkers = botStatus.all_workers || onlineWorkers;

  const isLegacyMode = onlineWorkers.some((w) => w.bot_id === 'legacy');
  if (isLegacyMode) {
    return {
      hasBotRunner: true,
      isOffline: !botStatus.online,
      worker: onlineWorkers[0] || null,
    };
  }

  const matchedOnline = onlineWorkers.find(
    (w) =>
      (ticket.runner_id && w.bot_id === ticket.runner_id) ||
      (ticket.runner_ig_id && w.ig_user_id === ticket.runner_ig_id)
  );

  if (matchedOnline) {
    return { hasBotRunner: true, isOffline: false, worker: matchedOnline };
  }

  const matchedKnown =
    allWorkers.find(
      (w) =>
        (ticket.runner_id && w.bot_id === ticket.runner_id) ||
        (ticket.runner_ig_id && w.ig_user_id === ticket.runner_ig_id)
    ) || null;

  return {
    hasBotRunner: true,
    isOffline: true,
    worker: matchedKnown,
  };
}

export interface CsWaitMessageSummary {
  direction: string;
  created_at: string;
  ig_mid?: string | null;
}

export interface CsWaitStatus {
  isOver5Min: boolean;
  isWaitingClosing: boolean;
  elapsedMinutes: number;
  waitingSince: string | null;
}

const FIVE_MINUTES_MS = 5 * 60 * 1000;

/**
 * Mengecek apakah tiket sedang menunggu respon / penutupan dari CS ICONNET lebih dari 5 menit.
 */
export function getCsWaitStatus(
  ticket: Pick<Ticket, 'status' | 'ticket_number' | 'started_at' | 'updated_at'>,
  messages: CsWaitMessageSummary[] = [],
  nowMs: number = Date.now()
): CsWaitStatus {
  if (ticket.status !== 'in_conversation') {
    return { isOver5Min: false, isWaitingClosing: false, elapsedMinutes: 0, waitingSince: null };
  }

  let lastOut: CsWaitMessageSummary | null = null;
  let lastIn: CsWaitMessageSummary | null = null;
  let closingOut: CsWaitMessageSummary | null = null;

  for (const m of messages) {
    const t = new Date(m.created_at).getTime();
    if (Number.isNaN(t)) continue;

    if (m.direction === 'out') {
      if (!lastOut || t > new Date(lastOut.created_at).getTime()) {
        lastOut = m;
      }
      if ((m.ig_mid || '').startsWith('closing_')) {
        if (!closingOut || t > new Date(closingOut.created_at).getTime()) {
          closingOut = m;
        }
      }
    } else if (m.direction === 'in') {
      if (!lastIn || t > new Date(lastIn.created_at).getTime()) {
        lastIn = m;
      }
    }
  }

  const isWaitingClosing = Boolean(ticket.ticket_number || closingOut);
  let waitingSince: string | null = null;

  if (lastOut) {
    const lastOutMs = new Date(lastOut.created_at).getTime();
    const lastInMs = lastIn ? new Date(lastIn.created_at).getTime() : 0;

    if (isWaitingClosing) {
      waitingSince = closingOut?.created_at || lastOut.created_at;
    } else if (lastOutMs >= lastInMs) {
      waitingSince = lastOut.created_at;
    } else {
      // CS sudah membalas dan giliran bot/AI yang memproses
      return { isOver5Min: false, isWaitingClosing: false, elapsedMinutes: 0, waitingSince: null };
    }
  } else {
    waitingSince = ticket.started_at || ticket.updated_at || null;
  }

  if (!waitingSince) {
    return { isOver5Min: false, isWaitingClosing, elapsedMinutes: 0, waitingSince: null };
  }

  const sinceMs = new Date(waitingSince).getTime();
  if (Number.isNaN(sinceMs)) {
    return { isOver5Min: false, isWaitingClosing, elapsedMinutes: 0, waitingSince: null };
  }

  const elapsedMs = Math.max(0, nowMs - sinceMs);
  const elapsedMinutes = Math.floor(elapsedMs / 60000);
  const isOver5Min = elapsedMs >= FIVE_MINUTES_MS;

  return {
    isOver5Min,
    isWaitingClosing,
    elapsedMinutes,
    waitingSince,
  };
}

export function isChangeDataMessage(text?: string | null): boolean {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (/\[KATEGORI:\s*UBAH\s*DATA\]/i.test(raw)) return true;
  return (
    /(?:ubah|ganti|pergantian|perubahan|rubah)\s+(?:data(?:\s+pelanggan)?|password|pw|kata\s*sandi|sandi|nama\s*wi-?fi|ssid|username|email|e-mail|no\.?\s*(?:hp|telp|telepon|wa|kontak)|nomor(?:\s*(?:hp|telp|telepon|wa|kontak))?)/i.test(
      raw
    ) ||
    /(?:nama\s*wi-?fi|ssid|username|password|pw|kata\s*sandi|sandi|email|e-mail|(?:no|nomor)\.?\s*(?:hp|telp|telepon|wa))\s*(?:baru|lama|pengganti)\b/i.test(
      raw
    ) ||
    /(?:^|\n)\s*(?:username|ssid|nama\s*wi-?fi|password|pw|kata\s*sandi|sandi)\s*[:=-]\s*\S+/i.test(
      raw
    )
  );
}

export function getTicketCategory(complaint?: string | null): TicketCategory {
  const raw = (complaint || '').trim();
  const text = raw.toUpperCase();
  if (text.includes('[KATEGORI: FIX BILLING]')) {
    return 'fix_billing';
  }
  if (text.includes('[KATEGORI: UBAH DATA]')) {
    return 'ubah_data';
  }
  if (/(?:fix\s*billing|tiket\s*fdb|tanggal\s*bayar\s*terakhir)/i.test(raw)) {
    return 'fix_billing';
  }
  if (isChangeDataMessage(raw)) {
    return 'ubah_data';
  }
  return 'gangguan';
}

export function getTicketCategoryMeta(category: TicketCategory): {
  label: string;
  badgeClass: string;
} {
  switch (category) {
    case 'ubah_data':
      return {
        label: 'Ubah Data',
        badgeClass:
          'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/70',
      };
    case 'fix_billing':
      return {
        label: 'Fix Billing',
        badgeClass:
          'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70',
      };
    case 'gangguan':
    default:
      return {
        label: 'Gangguan',
        badgeClass:
          'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/70',
      };
  }
}

export function getCustomerForwardCopyText(ticketNumber?: string | null): string {
  const raw = String(ticketNumber || '').trim();
  if (!raw) return '';
  if (isOfficialTicketNumber(raw)) return raw;

  const lower = raw.toLowerCase();

  if (
    lower.includes('perbaikan sistem') ||
    lower.includes('restart') ||
    lower.includes('5-10 menit') ||
    lower.includes('5 hingga 10 menit')
  ) {
    return 'Saat ini sudah kami bantu lakukan restart dari sistem. Kakak dapat menunggu 5 hingga 10 menit ke depan. Apabila dalam kurun waktu 5 hingga 10 menit ke depan masih mengalami kendala, dapat menghubungi kami kembali.';
  }

  if (
    lower.includes('belum bayar') ||
    lower.includes('tertunggak') ||
    lower.includes('isolir')
  ) {
    return 'Saat ini layanan ICONNET Kakak sedang dalam masa isolir atau nonaktif sementara karena masih ada tagihan yang belum terbayar. Mohon dapat melakukan pembayaran tagihan terlebih dahulu agar layanan dapat aktif kembali.';
  }

  if (lower.includes('gangguan massal') || lower.includes('pemeliharaan')) {
    return 'Saat ini di area Kakak sedang terjadi gangguan massal atau pemeliharaan jaringan dan sedang dalam penanganan tim terkait. Mohon kesediaannya untuk menunggu proses normalisasi layanan.';
  }

  if (
    lower.includes('ganti password') ||
    lower.includes('ganti pw') ||
    lower.includes('ganti wifi')
  ) {
    return 'Perubahan nama WiFi dan kata sandi sudah berhasil diproses. Silakan lupakan jaringan WiFi lama pada perangkat Kakak lalu sambungkan kembali menggunakan nama WiFi dan kata sandi yang baru.';
  }

  if (lower.includes('perubahan data selesai')) {
    return 'Perubahan data layanan ICONNET Kakak sudah berhasil diproses.';
  }

  if (lower.includes('periode tagihan sudah sesuai')) {
    return 'Setelah dilakukan pengecekan, periode penggunaan tagihan ICONNET Kakak saat ini sudah sesuai.';
  }

  if (lower.includes('fix billing selesai') || lower.includes('layanan aktif')) {
    return 'Sinkronisasi status pembayaran dan periode penggunaan layanan ICONNET Kakak sudah selesai diproses, dan layanan saat ini dalam keadaan aktif.';
  }

  if (lower.includes('tidak dapat ditindaklanjuti')) {
    return 'Mohon maaf, pengajuan ini belum dapat ditindaklanjuti sesuai ketentuan yang berlaku. Silakan cek rincian penjelasan pada riwayat percakapan.';
  }

  return raw;
}
