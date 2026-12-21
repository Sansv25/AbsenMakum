import type { SupabaseClient } from '@supabase/supabase-js';
import { parseCustomerBlock } from '@/lib/ticketing/parseCustomerBlock';
import { parseBillingBlock } from '@/lib/ticketing/parseBillingBlock';
import type { TicketCategory } from '@/lib/ticketing/types';
import {
  createSignedTicketPhotoUploadUrl,
  createSignedWaPendingConfirmUrl,
  saveEvidenceFileToNeon,
  sanitizeEvidencePath,
  toStoredMediaPath,
} from '@/lib/media/evidence-store';
import { CANONICAL_APP_URL } from '@/lib/url';
import { toWhatsAppNumber } from '@/lib/phone';
import {
  getPiketWaReminderSettings,
  isUsableWaNumber,
  sendFonnteWhatsApp,
} from '@/lib/data/piket-reminder';
import { getCustomerForwardCopyText, isOfficialTicketNumber } from '@/lib/ticketing/format';
import { shouldAutoMarkForwardedOnWaSuccess } from '@/lib/ticketing/guardrails';
import { claimScheduledLock, releaseScheduledLock } from '@/lib/data/recap-lock';

export type WaGroupParseResult =
  | { kind: 'ignored'; reason: string }
  | { kind: 'incomplete'; missingFields: string[] }
  | { kind: 'invalid_data'; reason: string; customerName?: string; customerId?: string }
  | {
      kind: 'valid';
      category: TicketCategory;
      payload: {
        customer_id: string;
        pln_id: string;
        phone: string;
        alt_phone: string;
        name: string;
        address: string;
        email: string;
        regional: string;
        office: string;
        complaint: string;
      };
    };

function cleanWhatsAppLineMarkdown(line: string): string {
  let cleaned = line.trim();
  // Hapus bullet WA di awal baris ("• ID:", "- Nama:")
  cleaned = cleaned.replace(/^[•▪▫▸►\-–—]+\s+/, '');
  // Hapus bold/italic WA yang membungkus label ("*ID Pelanggan:*" -> "ID Pelanggan:", "*Nama Pelanggan* :" -> "Nama Pelanggan :")
  cleaned = cleaned.replace(/^\*+([^*]+?)\*+(\s*[:=-]?)/, '$1$2');
  cleaned = cleaned.replace(/^_+([^_]+?)_+(\s*[:=-]?)/, '$1$2');
  // Bersihkan tanda "*" tersisa di awal/akhir nilai singkat
  cleaned = cleaned.replace(/^([A-Za-z0-9.\s/]+?)\s*\*+\s*([:=-])\s*(.+)$/, '$1$2 $3');
  return cleaned.trim();
}

export function normalizeWaFormText(rawText: string): string {
  return String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(cleanWhatsAppLineMarkdown)
    .join('\n');
}

function formatBillingDateIndonesian(dateStr: string): string {
  if (!dateStr) return '-';
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(dt);
  } catch {
    return dateStr;
  }
}

function simpleTextHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function isBotOwnReply(rawMessage: string): boolean {
  const trimmed = rawMessage.trim();
  return (
    trimmed.startsWith('⏳ *Tiket') ||
    trimmed.startsWith('⏳ *Diterima') ||
    trimmed.startsWith('⏳ *Sedang') ||
    trimmed.startsWith('⏳ *Diproses') ||
    trimmed.startsWith('🔴 *') ||
    trimmed.startsWith('🟢 *') ||
    trimmed.startsWith('⏸️ *Tiket') ||
    trimmed.startsWith('✅ *Tiket') ||
    trimmed.startsWith('✅ *Selesai') ||
    trimmed.startsWith('❌ *') ||
    trimmed.startsWith('🗑️ *Dibatalkan') ||
    trimmed.startsWith('📝 *Update') ||
    trimmed.startsWith('ℹ️ Tiket') ||
    trimmed.startsWith('ℹ️ Sudah ada') ||
    trimmed.startsWith('ℹ️ Format:') ||
    trimmed.startsWith('⚠️ Format formulir') ||
    trimmed.startsWith('⚠️ *Peringatan:') ||
    trimmed.startsWith('⚠️ *Pernah dibuat') ||
    trimmed.startsWith('⚠️ *Butuh Tindakan Admin') ||
    trimmed.startsWith('⚠️ *Perlu Pengecekan') ||
    trimmed.startsWith('⚠️ *DAFTAR TIKET') ||
    trimmed.startsWith('⚠️ Tidak ada formulir') ||
    trimmed.startsWith('🤖 *') ||
    trimmed.startsWith('📋 *') ||
    trimmed.startsWith('✅ *HASIL TIKET') ||
    trimmed.startsWith('📊 *') ||
    trimmed.startsWith('🧑‍💻 *') ||
    trimmed.startsWith('🎫 *HASIL PENCARIAN') ||
    trimmed.startsWith('🔎 Tidak ditemukan') ||
    trimmed.startsWith('✅ Tidak ada tiket berstatus') ||
    trimmed.startsWith('🆔 *Info Grup') ||
    trimmed.startsWith('Halo *')
  );
}

export function getWaGroupTicketSourceKey(ticketId: string): string {
  return `wa_group_ticket_source_${ticketId}`;
}

export interface WaGroupTicketSourceRecord {
  ticketId: string;
  groupJid: string;
  inboxId?: string | null;
  customerId?: string | null;
  name?: string | null;
  lastNotifiedKey?: string | null;
  lastNotifiedAt?: string | null;
  createdAt?: string;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const PENDING_CONFIRM_TTL_MS = 30 * 60 * 1000;

export function parseWaConfirmCommand(rawMessage: string): { isConfirm: boolean; customerId?: string } {
  const cleaned = normalizeWaFormText(String(rawMessage || ''))
    .trim()
    .replace(/^[#*]+/, '');
  const m = cleaned.match(/^\/?(?:lanjut|gas|tetap\s*buat|proses)(?:\s+(\d{8,16}))?$/i);
  if (!m) return { isConfirm: false };
  return {
    isConfirm: true,
    customerId: m[1] ? m[1].trim() : undefined,
  };
}

export function parseWaCancelCommand(rawMessage: string): { isCancel: boolean; customerId?: string } {
  const cleaned = normalizeWaFormText(String(rawMessage || ''))
    .trim()
    .replace(/^[#*]+/, '');
  const m = cleaned.match(/^\/?(?:batal|cancel|tidak\s*jadi)(?:\s+(\d{8,16}))?$/i);
  if (!m) return { isCancel: false };
  return {
    isCancel: true,
    customerId: m[1] ? m[1].trim() : undefined,
  };
}

function hasInlineBypassFlag(rawMessage: string): boolean {
  return /(?:^|\s)(?:#lanjut|#gas|#paksa|tetap\s+buat)\b/i.test(rawMessage);
}

function stripInlineControlTags(rawMessage: string): string {
  return rawMessage
    .split('\n')
    .map((line) => line.replace(/\s*(?:#lanjut|#gas|#paksa|#raw|#mentah)\b/gi, '').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatWitaShort(isoStr: string): string {
  try {
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return isoStr;
    return `${new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Makassar',
    }).format(dt)} WITA`;
  } catch {
    return isoStr;
  }
}

function cleanComplaintText(rawComplaint: string): string {
  const lines = rawComplaint
    .split('\n')
    .map((l) => l.replace(/\s*(?:#lanjut|#gas|#paksa)\b/gi, '').trim())
    .filter((l) => l && !/^(?:keluhan|kendala)\s*[:=-]?$/i.test(l));
  return lines.join('\n').trim();
}

export function parseWaGroupTicketMessage(rawMessage: string): WaGroupParseResult {
  const trimmed = String(rawMessage || '').trim();
  if (!trimmed || isBotOwnReply(trimmed)) {
    return { kind: 'ignored', reason: 'empty_or_bot_reply' };
  }

  const normalizedText = normalizeWaFormText(trimmed);
  const parsed = parseCustomerBlock(normalizedText);
  const parsedBilling = parseBillingBlock(normalizedText);

  const hasExplicitFormLabels =
    /(?:^|\n)\s*(?:id\s*pelanggan|customer\s*id|id\s*pln|no(?:mor)?\s*meter|nama\s*pelanggan|kantor\s*perwakilan|keluhan|kendala|deskripsi\s*keluhan)\b/i.test(
      normalizedText
    );
  const rawParsedId = (parsed.customer_id || '').replace(/\s+/g, '').trim();
  const parsedIdDigitsMatch = rawParsedId.match(/\d{8,16}/);
  const fallbackBodyDigitsMatch = normalizedText.match(/(?:^|[^+\d])((?!08|628)\d{10,14})(?:[^\d]|$)/);

  const cleanCustomerId = /^\d{8,16}$/.test(rawParsedId)
    ? rawParsedId
    : parsedIdDigitsMatch?.[0] || fallbackBodyDigitsMatch?.[1] || '';
  const hadDirtyCustomerId = Boolean(rawParsedId && !/^\d{8,16}$/.test(rawParsedId));
  const hasDigitCustomerId = /^\d{8,16}$/.test(cleanCustomerId);

  const fallbackNameMatch = normalizedText.match(/(?:^|\n)\s*nama[^:\n]*[:=-]\s*([^\n]+)/i);
  const cleanName = parsed.name.trim() || fallbackNameMatch?.[1]?.trim() || '';

  const hasSubstantialBody = normalizedText.replace(cleanCustomerId, '').trim().length >= 4;
  const hasIdentitySignals = Boolean(
    cleanName ||
      parsed.pln_id.trim() ||
      parsed.phone.trim() ||
      parsed.address.trim() ||
      parsed.regional.trim() ||
      parsed.office.trim() ||
      hasSubstantialBody
  );

  // Bukan formulir jika tidak ada label formulir dan tidak punya kombinasi ID Pelanggan + keterangan
  if (!hasExplicitFormLabels && !(hasDigitCustomerId && hasIdentitySignals)) {
    return { kind: 'ignored', reason: 'not_a_form' };
  }

  // Ekstrak field tambahan jika user mengirim formulir Ubah Data / Fix Billing
  const emailNewMatch = normalizedText.match(/(?:email\s*baru)\s*[:=-]\s*([^\s\n]+)/i);
  const phoneNewMatch = normalizedText.match(
    /(?:(?:no|nomor)\s*(?:telp|telepon|hp|wa)\s*baru)\s*[:=-]\s*([^\n]+)/i
  );
  const userNewMatch = normalizedText.match(/(?:username|ssid|nama\s*wi-?fi)(?:\s*baru)?\s*[:=-]\s*([^\n]+)/i);
  const passNewMatch =
    normalizedText.match(/(?:password|pw|kata\s*sandi|sandi)(?:\s*baru)?\s*[:=-]\s*([^\n]+)/i) ||
    normalizedText.match(/(?:password|pw|kata\s*sandi|sandi)\s*baru\s+([^\s\n]+)/i);

  const newEmail = emailNewMatch?.[1]?.trim() || '';
  const newPhone = phoneNewMatch?.[1]?.trim() || '';
  const newUsername = (userNewMatch?.[1] || '').replace(/\s*(?:#lanjut|#gas|#paksa|#raw|#mentah)\b/gi, '').trim();
  const newPassword = (passNewMatch?.[1] || '').replace(/\s*(?:#lanjut|#gas|#paksa|#raw|#mentah)\b/gi, '').trim();

  const hasBillingData = Boolean(
    parsedBilling.invoice_number ||
      parsedBilling.billing_status ||
      parsedBilling.payment_amount ||
      parsedBilling.last_payment_date ||
      /\[KATEGORI:\s*FIX\s*BILLING\]|fix\s*billing|tiket\s*fdb/i.test(normalizedText)
  );
  const hasUbahData = Boolean(
    newEmail ||
      newPhone ||
      newUsername ||
      newPassword ||
      /\[KATEGORI:\s*UBAH\s*DATA\]/i.test(normalizedText)
  );

  let category: TicketCategory = 'gangguan';
  if (hasBillingData) {
    category = 'fix_billing';
  } else if (hasUbahData) {
    category = 'ubah_data';
  }

  if (category === 'ubah_data' && newPassword) {
    if (newPassword.length > 12) {
      return {
        kind: 'invalid_data',
        customerName: cleanName || undefined,
        customerId: cleanCustomerId || undefined,
        reason: `Password WiFi baru (\`${newPassword}\`) terdiri dari *${newPassword.length} karakter*. Aturan ICONNET hanya menerima kata sandi *maksimal 12 karakter* (8–12 karakter).`,
      };
    }
    if (newPassword.length < 8) {
      return {
        kind: 'invalid_data',
        customerName: cleanName || undefined,
        customerId: cleanCustomerId || undefined,
        reason: `Password WiFi baru (\`${newPassword}\`) hanya *${newPassword.length} karakter*. Aturan ICONNET mewajibkan kata sandi *minimal 8 karakter & maksimal 12 karakter*.`,
      };
    }
  }

  let complaint = cleanComplaintText(parsed.complaint || '');

  if (category === 'ubah_data' && !/\[KATEGORI:\s*UBAH\s*DATA\]/i.test(complaint)) {
    const changeParts: string[] = [];
    if (newUsername || newPassword) changeParts.push('Ubah Password / Username WiFi');
    if (newEmail) changeParts.push('Ubah Email');
    if (newPhone) changeParts.push('Ubah No. Telepon / WA');
    if (changeParts.length === 0) changeParts.push('Ubah Data Lainnya');

    const lines = ['[KATEGORI: UBAH DATA]', `Jenis Permintaan: ${changeParts.join(', ')}`];
    if (newUsername) lines.push(`• Username / SSID Baru: ${newUsername}`);
    if (newPassword) lines.push(`• Password Baru: ${newPassword}`);
    if (newEmail) lines.push(`• Email Baru: ${newEmail}`);
    if (newPhone) lines.push(`• No. Telepon / WA Baru: ${newPhone}`);
    if (complaint) lines.push(`Keterangan: ${complaint}`);
    complaint = lines.join('\n');
  } else if (category === 'fix_billing' && !/\[KATEGORI:\s*FIX\s*BILLING\]/i.test(complaint)) {
    const lines = ['[KATEGORI: FIX BILLING]'];
    if (parsedBilling.last_payment_date) {
      const timeSuffix = parsedBilling.last_payment_time ? ` (${parsedBilling.last_payment_time})` : '';
      lines.push(`• Tanggal Bayar Terakhir: ${formatBillingDateIndonesian(parsedBilling.last_payment_date)}${timeSuffix}`);
    }
    if (parsedBilling.billing_status) lines.push(`• Status Pembayaran: ${parsedBilling.billing_status}`);
    if (parsedBilling.billing_month) lines.push(`• Tahun Bulan Tagihan: ${parsedBilling.billing_month}`);
    if (parsedBilling.invoice_number) lines.push(`• No. Invoice: ${parsedBilling.invoice_number}`);
    if (parsedBilling.payment_amount) lines.push(`• Nominal Pembayaran: ${parsedBilling.payment_amount}`);
    if (parsedBilling.usage_period) lines.push(`• Periode Penggunaan: ${parsedBilling.usage_period}`);
    if (parsedBilling.payment_channel) lines.push(`• Channel Pembayaran: ${parsedBilling.payment_channel}`);
    lines.push(`Keterangan: ${complaint || 'Mohon bantu fix billing / sinkronisasi status pembayaran pelanggan.'}`);
    complaint = lines.join('\n');
  }

  const hasExplicitRawTag = /(?:#raw|#mentah)\b/i.test(normalizedText);
  const unparsedKvLines = (parsed.complaint || '')
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      if (!/^[A-Za-z0-9/.\s]{2,35}\s*[:=]\s*\S+/.test(t)) return false;
      if (
        /^(?:username|ssid|nama\s*wi-?fi|password|pw|kata\s*sandi|sandi|email\s*baru|(?:no|nomor)\s*(?:telp|telepon|hp|wa)\s*baru|keluhan|kendala|permintaan|keterangan)\b/i.test(
          t
        )
      ) {
        return false;
      }
      return true;
    }).length;
  const hasTemplateNoise =
    /(?:halo\s+kak|untuk\s+sementara\s+bisa\s+mengisi|tim\s+pelayanan\s+aduan|lampirkan\s+foto\s+perangkat|myicon\+|deskripsi\s+keluhan|#raw\b|#mentah\b)/i.test(
      normalizedText
    );
  const rawFallbackText = stripInlineControlTags(trimmed);
  const hasMessyUbahData =
    category === 'ubah_data' &&
    Boolean(
      hasExplicitRawTag ||
        hadDirtyCustomerId ||
        hasTemplateNoise ||
        unparsedKvLines >= 1 ||
        (hasDigitCustomerId && (!cleanName || (!newEmail && !newPhone && !newUsername && !newPassword)))
    );
  const isMessyRaw =
    Boolean(hasExplicitRawTag && hasDigitCustomerId) ||
    (category === 'gangguan' &&
      Boolean(
        hadDirtyCustomerId ||
          hasTemplateNoise ||
          unparsedKvLines >= 1 ||
          (hasDigitCustomerId && (!parsed.name.trim() || !complaint))
      )) ||
    hasMessyUbahData;

  if (isMessyRaw && hasDigitCustomerId && rawFallbackText) {
    return {
      kind: 'valid',
      category,
      payload: {
        customer_id: cleanCustomerId,
        pln_id: parsed.pln_id.trim(),
        phone: parsed.phone.trim(),
        alt_phone: parsed.alt_phone.trim(),
        name: cleanName || 'Pelanggan WA',
        address: parsed.address.trim(),
        email: parsed.email.trim(),
        regional: parsed.regional.trim(),
        office: parsed.office.trim(),
        complaint: `[RAW_WA_TEXT]\n${rawFallbackText}`,
      },
    };
  }

  const missingFields: string[] = [];
  if (!cleanCustomerId) missingFields.push('ID Pelanggan');
  if (!cleanName) missingFields.push('Nama Pelanggan');
  if (!complaint) missingFields.push('Keluhan / Keterangan');

  if (missingFields.length > 0) {
    return { kind: 'incomplete', missingFields };
  }

  return {
    kind: 'valid',
    category,
    payload: {
      customer_id: cleanCustomerId,
      pln_id: parsed.pln_id.trim(),
      phone: parsed.phone.trim(),
      alt_phone: parsed.alt_phone.trim(),
      name: cleanName,
      address: parsed.address.trim(),
      email: parsed.email.trim(),
      regional: parsed.regional.trim(),
      office: parsed.office.trim(),
      complaint,
    },
  };
}

async function attachMediaFromUrl(params: {
  supabase: SupabaseClient;
  ticketId: string;
  mediaUrl: string;
  uploaderUserId: string;
}): Promise<boolean> {
  const cleanUrl = params.mediaUrl.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return false;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(cleanUrl, { signal: controller.signal });
    if (!res.ok) return false;

    const rawContentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!rawContentType.startsWith('image/')) return false;

    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > 5 * 1024 * 1024) return false;

    const ext = rawContentType === 'image/png' ? 'png' : rawContentType === 'image/webp' ? 'webp' : 'jpg';
    const rawPath = sanitizeEvidencePath(`${params.ticketId}/${Date.now()}_wa.${ext}`);
    if (!rawPath) return false;

    const storedPath = toStoredMediaPath('ticket-images', rawPath);
    await saveEvidenceFileToNeon({
      path: storedPath,
      userId: params.uploaderUserId,
      contentType: rawContentType,
      bytes: buf,
    });

    await params.supabase.from('ticket_images').insert({
      ticket_id: params.ticketId,
      storage_path: rawPath,
      mime: rawContentType,
      size_bytes: buf.byteLength,
    });

    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function getReadableTicketStatus(status: string | null | undefined): string {
  switch (status) {
    case 'queued':
      return 'Menunggu di Antrean';
    case 'in_conversation':
      return 'Sedang Dikerjakan Bot';
    case 'needs_admin':
      return 'Butuh Tindakan Admin';
    case 'ticket_issued':
      return 'Tiket Terbit';
    case 'closed':
      return 'Selesai / Ditutup';
    case 'failed':
      return 'Gagal';
    default:
      return status || 'Aktif';
  }
}

export interface PendingWaGroupFormRecord {
  customerId: string;
  category: TicketCategory;
  payload: Extract<WaGroupParseResult, { kind: 'valid' }>['payload'];
  mediaUrl?: string;
  groupJid?: string;
  inboxId?: string;
  participantPhone?: string;
  senderName?: string;
  recentSummary?: {
    createdAt?: string;
    statusLabel?: string;
    ticketNumber?: string | null;
  };
  expiresAt: number;
}

export function parseWaPollDecision(
  pollName?: string,
  pollChoices?: string
): { action: 'confirm' | 'cancel' | 'none'; customerId?: string } {
  const nameStr = String(pollName || '').trim();
  const choicesStr = String(pollChoices || '').trim();
  if (!nameStr && !choicesStr) return { action: 'none' };

  const idMatch = nameStr.match(/\((\d{8,16})\)/);
  const customerId = idMatch?.[1] ? idMatch[1].trim() : undefined;

  if (/\blanjut\b|buat\s*tiket/i.test(choicesStr)) {
    return { action: 'confirm', customerId };
  }
  if (/\bbatal\b|\bcancel\b|\btidak\b/i.test(choicesStr)) {
    return { action: 'cancel', customerId };
  }
  return { action: 'none', customerId };
}

export async function processWaGroupTicketWebhook(params: {
  supabase: SupabaseClient;
  fonnteToken: string;
  botSenderPhone?: string;
  groupJid: string;
  participantPhone?: string;
  senderName?: string;
  message: string;
  mediaUrl?: string;
  pollName?: string;
  pollChoices?: string;
  isUnsupportedNonTextMedia?: boolean;
  publicBaseUrl?: string;
  inboxId?: string;
}): Promise<{
  ok: true;
  group: true;
  handled: boolean;
  reason?: string;
  ticketId?: string;
  photoUploadUrl?: string;
  replied?: boolean;
  detail?: string;
}> {
  const participantWa = params.participantPhone ? toWhatsAppNumber(params.participantPhone.split('@')[0]) : '';
  const botWa = params.botSenderPhone ? toWhatsAppNumber(params.botSenderPhone) : '';
  if (botWa && participantWa && participantWa === botWa) {
    return { ok: true, group: true, handled: false, reason: 'self_message' };
  }

  const groupHash = simpleTextHash(params.groupJid);

  if (params.isUnsupportedNonTextMedia) {
    const rejectLockKey = `wa_group_nontext_reject_${groupHash}_${participantWa || 'group'}`;
    const rejectClaim = await claimScheduledLock(params.supabase, rejectLockKey, { ttlMs: 10_000 });
    if (!rejectClaim.acquired) {
      return { ok: true, group: true, handled: false, reason: 'non_text_media_cooldown' };
    }

    let replyOk = false;
    let replyDetail = '';
    if (params.fonnteToken) {
      type RecentPhotoTarget = {
        ticketId?: string;
        customerId?: string;
        name?: string;
        uploadUrl?: string;
        expiresAt?: number;
      };
      let recentTarget: RecentPhotoTarget | null = null;

      const targetKeys = participantWa
        ? [`wa_group_last_photo_target_${groupHash}_${participantWa}`, `wa_group_last_photo_target_${groupHash}`]
        : [`wa_group_last_photo_target_${groupHash}`];

      for (const k of targetKeys) {
        const { data: row } = await params.supabase
          .from('ticketing_settings')
          .select('value')
          .eq('key', k)
          .maybeSingle();
        const val = (row?.value && typeof row.value === 'object' ? row.value : null) as RecentPhotoTarget | null;
        if (val?.uploadUrl && Number(val.expiresAt || 0) > Date.now()) {
          recentTarget = val;
          break;
        }
      }

      const rejectMessage = recentTarget?.uploadUrl
        ? [
            '❌ *Foto ditolak:* Bot WA tidak dapat menerima file gambar secara langsung.',
            `Silakan upload foto untuk *${recentTarget.name || '-'}* (\`${recentTarget.customerId || '-'}\`) lewat link khusus ini:`,
            recentTarget.uploadUrl,
          ].join('\n')
        : [
            '❌ *Foto ditolak:* Bot WA tidak dapat menerima file gambar secara langsung.',
            'Kirim teks formulir keluhan terlebih dahulu agar bot memberikan link upload foto khusus tiket tersebut.',
          ].join('\n');

      const sendRes = await sendFonnteWhatsApp({
        token: params.fonnteToken,
        target: params.groupJid,
        message: rejectMessage,
        inboxid: params.inboxId,
      });
      replyOk = sendRes.ok;
      replyDetail = sendRes.detail;
    }

    return {
      ok: true,
      group: true,
      handled: false,
      reason: 'non_text_media_rejected',
      replied: replyOk,
      detail: replyDetail,
    };
  }
  const lastPendingKey = `wa_group_last_pending_${groupHash}`;
  const getPendingKey = (custId: string) => `wa_group_pending_${groupHash}_${custId}`;

  // Cek apakah pesan adalah konfirmasi lanjut / batal dari peringatan < 7 hari
  const pollDecision = parseWaPollDecision(params.pollName, params.pollChoices);
  const textCancelCmd = parseWaCancelCommand(params.message);
  if (pollDecision.action === 'cancel' || textCancelCmd.isCancel) {
    let cancelTargetId = pollDecision.customerId || textCancelCmd.customerId || '';
    if (!cancelTargetId) {
      const { data: lastRow } = await params.supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', lastPendingKey)
        .maybeSingle();
      const lastVal = (lastRow?.value && typeof lastRow.value === 'object' ? lastRow.value : {}) as {
        customerId?: string;
        expiresAt?: number;
      };
      if (lastVal.customerId && Number(lastVal.expiresAt || 0) > Date.now()) {
        cancelTargetId = String(lastVal.customerId);
      }
    }

    let canceledName = '';
    let canceled = false;
    if (cancelTargetId) {
      const { data: pendingRow } = await params.supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', getPendingKey(cancelTargetId))
        .maybeSingle();
      const pendingVal = (pendingRow?.value && typeof pendingRow.value === 'object'
        ? pendingRow.value
        : null) as PendingWaGroupFormRecord | null;
      if (pendingVal && Number(pendingVal.expiresAt || 0) > Date.now()) {
        canceled = true;
        canceledName = pendingVal.payload?.name || '';
        await params.supabase
          .from('ticketing_settings')
          .delete()
          .eq('key', getPendingKey(cancelTargetId))
          .then(() => undefined, () => undefined);
      }
    }
    if (canceled && params.fonnteToken) {
      const label = canceledName ? `*${canceledName}* (\`${cancelTargetId}\`)` : `ID \`${cancelTargetId}\``;
      await sendFonnteWhatsApp({
        token: params.fonnteToken,
        target: params.groupJid,
        message: `❌ Pembuatan tiket baru untuk ${label} dibatalkan.`,
        inboxid: params.inboxId,
      });
    }
    return {
      ok: true,
      group: true,
      handled: false,
      reason: canceled ? 'pending_canceled' : 'not_a_form',
    };
  }

  const textConfirmCmd = parseWaConfirmCommand(params.message);
  const confirmCmd =
    pollDecision.action === 'confirm'
      ? { isConfirm: true, customerId: pollDecision.customerId }
      : textConfirmCmd;
  let confirmedRecord: PendingWaGroupFormRecord | null = null;
  let forceBypass7Days = hasInlineBypassFlag(params.message);

  if (confirmCmd.isConfirm) {
    let targetCustomerId = confirmCmd.customerId || '';
    if (!targetCustomerId) {
      const { data: lastRow } = await params.supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', lastPendingKey)
        .maybeSingle();
      const lastVal = (lastRow?.value && typeof lastRow.value === 'object' ? lastRow.value : {}) as {
        customerId?: string;
        expiresAt?: number;
      };
      if (lastVal.customerId && Number(lastVal.expiresAt || 0) > Date.now()) {
        targetCustomerId = String(lastVal.customerId);
      }
    }

    if (targetCustomerId) {
      const { data: pendingRow } = await params.supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', getPendingKey(targetCustomerId))
        .maybeSingle();
      const pendingVal = (pendingRow?.value && typeof pendingRow.value === 'object'
        ? pendingRow.value
        : null) as PendingWaGroupFormRecord | null;

      if (pendingVal && pendingVal.payload && Number(pendingVal.expiresAt || 0) > Date.now()) {
        confirmedRecord = pendingVal;
        forceBypass7Days = true;
        await params.supabase
          .from('ticketing_settings')
          .delete()
          .eq('key', getPendingKey(targetCustomerId))
          .then(() => undefined, () => undefined);
      }
    }

    if (!confirmedRecord) {
      if (confirmCmd.customerId && params.fonnteToken) {
        const sendRes = await sendFonnteWhatsApp({
          token: params.fonnteToken,
          target: params.groupJid,
          message: `⚠️ Tidak ada formulir tertunda untuk ID \`${confirmCmd.customerId}\` (atau sudah kedaluwarsa > 30 menit). Silakan kirim ulang formulirnya.`,
          inboxid: params.inboxId,
        });
        return {
          ok: true,
          group: true,
          handled: false,
          reason: 'pending_confirm_not_found',
          replied: sendRes.ok,
          detail: sendRes.detail,
        };
      }
      return { ok: true, group: true, handled: false, reason: 'not_a_form' };
    }
  }

  let payload: Extract<WaGroupParseResult, { kind: 'valid' }>['payload'];
  let category: TicketCategory;
  let effectiveMediaUrl = params.mediaUrl;
  let effectiveParticipantWa = participantWa;
  let effectiveSenderName = params.senderName;

  if (confirmedRecord) {
    payload = confirmedRecord.payload;
    category = confirmedRecord.category;
    effectiveMediaUrl = confirmedRecord.mediaUrl || params.mediaUrl;
    effectiveParticipantWa = confirmedRecord.participantPhone
      ? toWhatsAppNumber(confirmedRecord.participantPhone.split('@')[0])
      : participantWa;
    effectiveSenderName = confirmedRecord.senderName || params.senderName;
  } else {
    const parsedResult = parseWaGroupTicketMessage(params.message);

    if (parsedResult.kind === 'ignored') {
      return { ok: true, group: true, handled: false, reason: parsedResult.reason };
    }

    if (parsedResult.kind === 'incomplete') {
      if (params.fonnteToken) {
        const reply = `⚠️ *Data belum lengkap:* ${parsedResult.missingFields.join(', ')} belum terbaca.`;
        const sendRes = await sendFonnteWhatsApp({
          token: params.fonnteToken,
          target: params.groupJid,
          message: reply,
          inboxid: params.inboxId,
        });
        return {
          ok: true,
          group: true,
          handled: false,
          reason: 'incomplete_form',
          replied: sendRes.ok,
          detail: sendRes.detail,
        };
      }
      return { ok: true, group: true, handled: false, reason: 'incomplete_form' };
    }

    if (parsedResult.kind === 'invalid_data') {
      if (params.fonnteToken) {
        const reply = `❌ *Tidak Bisa Diproses* — ${parsedResult.reason}\nSilakan perbaiki lalu kirim ulang formulirnya.`;
        const sendRes = await sendFonnteWhatsApp({
          token: params.fonnteToken,
          target: params.groupJid,
          message: reply,
          inboxid: params.inboxId,
        });
        return {
          ok: true,
          group: true,
          handled: false,
          reason: 'invalid_password_length',
          replied: sendRes.ok,
          detail: sendRes.detail,
        };
      }
      return { ok: true, group: true, handled: false, reason: 'invalid_password_length' };
    }

    payload = parsedResult.payload;
    category = parsedResult.category;
  }

  const dedupeKey = `wa_group_ticket_lock_${simpleTextHash(
    `${params.groupJid}:${payload.customer_id}:${payload.complaint.slice(0, 120)}`
  )}`;

  const lockClaim = await claimScheduledLock(params.supabase, dedupeKey, { ttlMs: 120_000 });
  if (!lockClaim.acquired) {
    return {
      ok: true,
      group: true,
      handled: false,
      reason: 'duplicate_webhook_ignored',
    };
  }

  let createdTicketId: string | null = null;
  try {
    // 1. Cek riwayat tiket terbaru untuk ID Pelanggan ini (aktif vs <= 7 hari terakhir)
    const { data: recentTickets } = await params.supabase
      .from('tickets')
      .select('id, name, status, ticket_number, created_at')
      .eq('customer_id', payload.customer_id)
      .order('created_at', { ascending: false })
      .limit(5);

    const historyRows = (recentTickets || []) as Array<{
      id: string;
      name?: string | null;
      status?: string | null;
      ticket_number?: string | null;
      created_at?: string | null;
    }>;

    const activeExisting = historyRows.find((t) =>
      t.status === 'queued' || t.status === 'in_conversation' || t.status === 'needs_admin'
    );

    if (activeExisting) {
      if (params.fonnteToken) {
        const statusLabel = getReadableTicketStatus(activeExisting.status);
        const sendRes = await sendFonnteWhatsApp({
          token: params.fonnteToken,
          target: params.groupJid,
          message: `ℹ️ Sudah ada di antrean/proses (*${statusLabel}*), tidak dibuat ganda.`,
          inboxid: params.inboxId,
        });
        return {
          ok: true,
          group: true,
          handled: false,
          reason: 'active_ticket_exists',
          ticketId: String(activeExisting.id),
          replied: sendRes.ok,
          detail: sendRes.detail,
        };
      }
      return {
        ok: true,
        group: true,
        handled: false,
        reason: 'active_ticket_exists',
        ticketId: String(activeExisting.id),
      };
    }

    // 2. Jika pernah dibuat dalam 7 hari terakhir dan belum konfirmasi lanjut -> beri peringatan dulu
    const nowMs = Date.now();
    const recentWithin7Days = historyRows.filter((t) => {
      if (!t.created_at) return false;
      const ts = Date.parse(t.created_at);
      return Number.isFinite(ts) && nowMs - ts <= SEVEN_DAYS_MS;
    });

    if (recentWithin7Days.length > 0 && !forceBypass7Days) {
      const latest = recentWithin7Days[0];
      const latestDate = latest.created_at ? formatWitaShort(latest.created_at) : '-';
      const latestStatus = getReadableTicketStatus(latest.status);
      const ticketInfo = latest.ticket_number ? `, Output: \`${latest.ticket_number}\`` : '';

      const expiresAt = nowMs + PENDING_CONFIRM_TTL_MS;
      const pendingPayload: PendingWaGroupFormRecord = {
        customerId: payload.customer_id,
        category,
        payload,
        mediaUrl: effectiveMediaUrl,
        groupJid: params.groupJid,
        inboxId: params.inboxId,
        participantPhone: params.participantPhone,
        senderName: effectiveSenderName,
        recentSummary: {
          createdAt: latestDate,
          statusLabel: latestStatus,
          ticketNumber: latest.ticket_number || null,
        },
        expiresAt,
      };

      await Promise.all([
        params.supabase.from('ticketing_settings').upsert({
          key: getPendingKey(payload.customer_id),
          value: pendingPayload,
          updated_at: new Date(nowMs).toISOString(),
        }),
        params.supabase.from('ticketing_settings').upsert({
          key: lastPendingKey,
          value: { customerId: payload.customer_id, expiresAt },
          updated_at: new Date(nowMs).toISOString(),
        }),
      ]);

      if (params.fonnteToken) {
        let confirmUrl = '';
        try {
          confirmUrl = await createSignedWaPendingConfirmUrl(
            groupHash,
            payload.customer_id,
            Math.floor(PENDING_CONFIRM_TTL_MS / 1000),
            { baseUrl: params.publicBaseUrl || CANONICAL_APP_URL }
          );
        } catch {
          confirmUrl = '';
        }

        const warningMsg = confirmUrl
          ? [
              `⚠️ *Pernah dibuat ${latestDate}* (${latestStatus}${ticketInfo}).`,
              'Tap link ini untuk tombol *Lanjut / Batal* (atau balas *lanjut* / *batal*):',
              confirmUrl,
            ].join('\n')
          : [
              `⚠️ *Pernah dibuat ${latestDate}* (${latestStatus}${ticketInfo}).`,
              'Balas *lanjut* atau *batal*.',
            ].join('\n');

        const sendRes = await sendFonnteWhatsApp({
          token: params.fonnteToken,
          target: params.groupJid,
          message: warningMsg,
          inboxid: params.inboxId,
        });

        return {
          ok: true,
          group: true,
          handled: false,
          reason: 'recent_ticket_within_7d_warning',
          ticketId: String(latest.id),
          replied: sendRes.ok,
          detail: sendRes.detail,
        };
      }

      return {
        ok: true,
        group: true,
        handled: false,
        reason: 'recent_ticket_within_7d_warning',
        ticketId: String(recentWithin7Days[0].id),
      };
    }

    // Cocokkan pengirim WA dengan profil petugas jika ada
    let matchedProfileId: string | null = null;
    let matchedProfileName: string | null = null;
    if (effectiveParticipantWa) {
      const { data: profilesData } = await params.supabase
        .from('profiles')
        .select('id, full_name, email, phone');
      for (const p of (profilesData || []) as Array<{
        id?: string;
        full_name?: string | null;
        email?: string | null;
        phone?: string | null;
      }>) {
        if (toWhatsAppNumber(p.phone) === effectiveParticipantWa) {
          matchedProfileId = p.id ? String(p.id) : null;
          matchedProfileName = (p.full_name || p.email || '').trim() || null;
          break;
        }
      }
    }

    const creatorLabel =
      matchedProfileName ||
      (effectiveSenderName ? `${effectiveSenderName} (Grup WA)` : 'Grup WA (Fonnte)');

    const insertPayload: Record<string, unknown> = {
      customer_id: payload.customer_id,
      pln_id: payload.pln_id || null,
      phone: payload.phone || null,
      alt_phone: payload.alt_phone || null,
      name: payload.name,
      address: payload.address || null,
      email: payload.email || null,
      regional: payload.regional || null,
      office: payload.office || null,
      complaint: payload.complaint,
      status: 'queued',
      mode: 'ai',
      created_by: matchedProfileId,
      creator_name: creatorLabel,
    };

    let { data: ticket, error: ticketError } = await params.supabase
      .from('tickets')
      .insert(insertPayload)
      .select('*')
      .single();

    if (ticketError && ticketError.message?.includes('alt_phone')) {
      const fallbackComplaint = payload.alt_phone
        ? `${payload.complaint}\n\nCP Alt: ${payload.alt_phone}`
        : payload.complaint;
      const fallbackPayload: Record<string, unknown> = {
        ...insertPayload,
        complaint: fallbackComplaint,
      };
      delete fallbackPayload.alt_phone;
      const retryRes = await params.supabase
        .from('tickets')
        .insert(fallbackPayload)
        .select('*')
        .single();
      ticket = retryRes.data;
      ticketError = retryRes.error;
    }

    if (ticketError || !ticket) {
      throw new Error(ticketError?.message || 'Gagal menyimpan tiket ke database.');
    }

    createdTicketId = String(ticket.id);

    // Upload lampiran gambar jika Fonnte mengirim media URL (paket berbayar)
    let hasImageAttached = false;
    if (effectiveMediaUrl) {
      hasImageAttached = await attachMediaFromUrl({
        supabase: params.supabase,
        ticketId: createdTicketId,
        mediaUrl: effectiveMediaUrl,
        uploaderUserId: matchedProfileId || '00000000-0000-0000-0000-000000000000',
      });
    }

    // Catat riwayat di ticket_events
    await params.supabase.from('ticket_events').insert({
      ticket_id: createdTicketId,
      event_type: 'created',
      title: 'Tiket Masuk via Grup WA',
      description: `Tiket diterima otomatis dari Grup WA oleh ${creatorLabel} dan dimasukkan ke antrean Auto Tiket.`,
      created_by: matchedProfileId,
      creator_name: creatorLabel,
    });

    // Simpan asal grup WA agar saat tiket selesai / ditutup / diedit manual tetap dibalas ke grup ini
    try {
      await params.supabase.from('ticketing_settings').upsert({
        key: getWaGroupTicketSourceKey(createdTicketId),
        value: {
          ticketId: createdTicketId,
          groupJid: params.groupJid,
          inboxId: params.inboxId || null,
          customerId: payload.customer_id,
          name: payload.name,
          lastNotifiedKey: null,
          createdAt: new Date().toISOString(),
        } satisfies WaGroupTicketSourceRecord,
        updated_at: new Date().toISOString(),
      });
    } catch {
      // Abaikan jika gagal simpan metadata sumber grup WA
    }

    // Masukkan ke queue_order di ticketing_settings
    try {
      const { data: currentQueue } = await params.supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', 'queue_order')
        .maybeSingle();

      const newOrder = Array.isArray(currentQueue?.value)
        ? [...currentQueue.value, createdTicketId]
        : [createdTicketId];

      await params.supabase.from('ticketing_settings').upsert({
        key: 'queue_order',
        value: newOrder,
        updated_at: new Date().toISOString(),
      });
    } catch {
      // Abaikan jika gagal update urutan antrean
    }

    let photoUploadUrl = '';
    if (!hasImageAttached) {
      try {
        photoUploadUrl = await createSignedTicketPhotoUploadUrl(
          createdTicketId,
          60 * 60 * 24 * 3,
          { baseUrl: params.publicBaseUrl || CANONICAL_APP_URL }
        );
      } catch {
        photoUploadUrl = '';
      }
    }

    if (photoUploadUrl) {
      const targetPayload = {
        ticketId: createdTicketId,
        customerId: payload.customer_id,
        name: payload.name,
        uploadUrl: photoUploadUrl,
        expiresAt: Date.now() + 15 * 60 * 1000,
      };
      const targetKeys = effectiveParticipantWa
        ? [`wa_group_last_photo_target_${groupHash}_${effectiveParticipantWa}`, `wa_group_last_photo_target_${groupHash}`]
        : [`wa_group_last_photo_target_${groupHash}`];
      for (const tKey of targetKeys) {
        try {
          await params.supabase.from('ticketing_settings').upsert({
            key: tKey,
            value: targetPayload,
            updated_at: new Date().toISOString(),
          });
        } catch {
          // Abaikan bila gagal menyimpan pointer upload foto terakhir
        }
      }
    }

    let replyOk = false;
    let replyDetail = '';
    if (params.fonnteToken) {
      const botStatus = await getActiveBotAvailability(params.supabase);
      const photoLinkLines = photoUploadUrl
        ? [
            '',
            '📸 *Jika ada foto (modem/SN/bukti),* foto tidak terbaca otomatis via WA. Upload lewat link ini:',
            photoUploadUrl,
          ]
        : [];
      const replyMessage = !botStatus.hasBotOnline
        ? [
            '⏳ *Diterima (Bot Offline)*',
            '',
            'Saat ini belum ada bot piket yang aktif, sehingga formulir masuk ke daftar antrean terlebih dahulu. Mohon menunggu, laporan akan segera diproses saat bot piket aktif ya 🙏',
            ...photoLinkLines,
          ].join('\n')
        : !botStatus.autoQueueEnabled
        ? [
            '⏳ *Diterima (Antrean)*',
            '',
            'Formulir sudah masuk ke daftar antrean. Mohon menunggu hingga giliran diproses ya 🙏',
            ...photoLinkLines,
          ].join('\n')
        : [
            `⏳ *Sedang diproses Auto Tiket...*${hasImageAttached ? ' (📎 foto tersimpan)' : ''}`,
            ...photoLinkLines,
          ].join('\n');

      const sendRes = await sendFonnteWhatsApp({
        token: params.fonnteToken,
        target: params.groupJid,
        message: replyMessage,
        inboxid: params.inboxId,
      });
      replyOk = sendRes.ok;
      replyDetail = sendRes.detail;
    }

    return {
      ok: true,
      group: true,
      handled: true,
      ticketId: createdTicketId,
      ...(photoUploadUrl ? { photoUploadUrl } : {}),
      replied: replyOk,
      detail: replyDetail,
    };
  } finally {
    // Lepas lock agar formulir serupa tetap bisa dikirim lagi nanti jika tiket sebelumnya sudah selesai,
    // karena duplikasi aktif sudah dicegah oleh pengecekan status tickets IN ('queued','in_conversation','needs_admin').
    await releaseScheduledLock(params.supabase, lockClaim);
  }
}

interface ActiveBotAvailability {
  hasBotOnline: boolean;
  onlineCount: number;
  autoQueueEnabled: boolean;
}

export async function getActiveBotAvailability(
  supabase: SupabaseClient
): Promise<ActiveBotAvailability> {
  const nowMs = Date.now();
  const [{ data: workerRows, error: workerErr }, { data: settingsRows }] = await Promise.all([
    supabase
      .from('bot_workers')
      .select('bot_id, status, last_heartbeat')
      .order('last_heartbeat', { ascending: false }),
    supabase
      .from('ticketing_settings')
      .select('key, value, updated_at')
      .in('key', ['bot_runner_heartbeat', 'auto_queue_enabled']),
  ]);

  const autoQueueRow = settingsRows?.find((r) => r.key === 'auto_queue_enabled');
  const autoQueueEnabled = autoQueueRow ? autoQueueRow.value !== false : true;

  if (!workerErr && Array.isArray(workerRows) && workerRows.length > 0) {
    const onlineCount = (
      workerRows as Array<{ status?: string | null; last_heartbeat?: string | null }>
    ).filter((w) => {
      if (w.status !== 'online' || !w.last_heartbeat) return false;
      const hbMs = Date.parse(w.last_heartbeat);
      return Number.isFinite(hbMs) && nowMs - hbMs < 45_000;
    }).length;
    return {
      hasBotOnline: onlineCount > 0,
      onlineCount,
      autoQueueEnabled,
    };
  }

  const hbRow = settingsRows?.find((r) => r.key === 'bot_runner_heartbeat');
  const hbVal = (hbRow?.value && typeof hbRow.value === 'object' ? hbRow.value : null) as {
    online?: boolean;
    timestamp?: string;
  } | null;
  const hbMs = Date.parse(hbVal?.timestamp || hbRow?.updated_at || '');
  const legacyOnline = Boolean(hbVal?.online) && Number.isFinite(hbMs) && nowMs - hbMs < 45_000;

  return {
    hasBotOnline: legacyOnline,
    onlineCount: legacyOnline ? 1 : 0,
    autoQueueEnabled,
  };
}

export interface ActiveBotOperator {
  name: string;
  waNumber: string | null;
  email: string | null;
}

/** Resolve the piket operator currently running the bot for a ticket so WA group alerts can mention them. */
export async function resolveActiveBotOperator(
  supabase: SupabaseClient,
  ticket: {
    id: string;
    runner_id?: string | null;
    runner_ig_id?: string | null;
  }
): Promise<ActiveBotOperator | null> {
  try {
    let runnerId = ticket.runner_id || null;
    let runnerIgId = ticket.runner_ig_id || null;

    if (!runnerId && !runnerIgId && ticket.id) {
      const { data: ticketRow } = await supabase
        .from('tickets')
        .select('runner_id, runner_ig_id')
        .eq('id', ticket.id)
        .maybeSingle();
      const row = ticketRow as { runner_id?: string | null; runner_ig_id?: string | null } | null;
      runnerId = row?.runner_id || null;
      runnerIgId = row?.runner_ig_id || null;
    }

    const nowMs = Date.now();
    const [{ data: workerRows }, { data: hbRow }, { data: profilesData }] = await Promise.all([
      supabase
        .from('bot_workers')
        .select('bot_id, ig_user_id, user_email, status, last_heartbeat')
        .order('last_heartbeat', { ascending: false }),
      supabase
        .from('ticketing_settings')
        .select('value, updated_at')
        .eq('key', 'bot_runner_heartbeat')
        .maybeSingle(),
      supabase.from('profiles').select('id, full_name, email, phone'),
    ]);

    const workers = Array.isArray(workerRows)
      ? (workerRows as Array<{
          bot_id?: string | null;
          ig_user_id?: string | null;
          user_email?: string | null;
          status?: string | null;
          last_heartbeat?: string | null;
        }>)
      : [];

    const matchedWorker =
      (runnerId && workers.find((w) => w.bot_id === runnerId)) ||
      (runnerIgId && workers.find((w) => w.ig_user_id === runnerIgId)) ||
      workers.find((w) => {
        if (w.status !== 'online' || !w.last_heartbeat) return false;
        const hbMs = Date.parse(w.last_heartbeat);
        return Number.isFinite(hbMs) && nowMs - hbMs < 45_000;
      }) ||
      workers[0] ||
      null;

    const hbVal = (hbRow?.value && typeof hbRow.value === 'object' ? hbRow.value : null) as {
      user_email?: string | null;
    } | null;

    const candidateEmail = (matchedWorker?.user_email || hbVal?.user_email || '').trim().toLowerCase();
    const profiles = Array.isArray(profilesData)
      ? (profilesData as Array<{
          full_name?: string | null;
          email?: string | null;
          phone?: string | null;
        }>)
      : [];

    const matchedProfile = candidateEmail
      ? profiles.find((p) => (p.email || '').trim().toLowerCase() === candidateEmail)
      : null;

    const name =
      (matchedProfile?.full_name || '').trim() ||
      (candidateEmail ? candidateEmail.split('@')[0] : '');
    if (!name) return null;

    const waRaw = matchedProfile?.phone ? toWhatsAppNumber(matchedProfile.phone) : '';
    const waNumber = waRaw && isUsableWaNumber(waRaw) ? waRaw : null;

    return {
      name,
      waNumber,
      email: candidateEmail || null,
    };
  } catch {
    return null;
  }
}

export function shouldMentionOperatorForOutcome(
  status: string,
  ticketNumber: string,
  isEscalationAlert: boolean
): boolean {
  if (isEscalationAlert || status === 'failed') return true;
  if (isOfficialTicketNumber(ticketNumber)) return false;

  const trimmed = String(ticketNumber || '').trim();
  if (!trimmed) {
    return status === 'closed' || status === 'needs_admin';
  }

  return /(?:sesi\s*diakhiri|tidak\s*dapat\s*ditindaklanjuti|butuh\s*(?:tindakan\s*)?admin|perlu\s*pengecekan)/i.test(
    trimmed
  );
}

export async function notifyWaGroupTicketOutcome(
  supabase: SupabaseClient,
  ticket: {
    id: string;
    customer_id?: string | null;
    name?: string | null;
    status?: string | null;
    ticket_number?: string | null;
    runner_id?: string | null;
    runner_ig_id?: string | null;
    is_forwarded_to_user?: boolean | null;
  },
  options?: { escalationReason?: string | null }
): Promise<{
  notified: boolean;
  forwardedToUser?: boolean;
  forwardedAt?: string | null;
  reason?: string;
  detail?: string;
}> {
  const ticketId = String(ticket?.id || '').trim();
  if (!ticketId) {
    return { notified: false, reason: 'missing_ticket_id' };
  }

  const trimmedNumber = String(ticket.ticket_number || '').trim();
  const status = String(ticket.status || '').trim();
  const escalationReason = String(options?.escalationReason || '').trim();
  const isEscalationAlert = status === 'needs_admin' && escalationReason.length > 0;
  const isTerminalOrOutcome =
    status === 'ticket_issued' ||
    status === 'closed' ||
    status === 'failed' ||
    trimmedNumber.length > 0 ||
    isEscalationAlert;

  if (!isTerminalOrOutcome) {
    return { notified: false, reason: 'not_ready_for_reply' };
  }

  const sourceKey = getWaGroupTicketSourceKey(ticketId);
  const { data: sourceRow } = await supabase
    .from('ticketing_settings')
    .select('value')
    .eq('key', sourceKey)
    .maybeSingle();

  const sourceVal = (
    sourceRow?.value && typeof sourceRow.value === 'object' && !Array.isArray(sourceRow.value)
      ? sourceRow.value
      : null
  ) as WaGroupTicketSourceRecord | null;

  if (!sourceVal?.groupJid) {
    return { notified: false, reason: 'not_from_wa_group' };
  }

  const notifySignature = isEscalationAlert
    ? `needs_admin|${simpleTextHash(escalationReason)}`
    : `${status}|${trimmedNumber}`;
  if (sourceVal.lastNotifiedKey === notifySignature) {
    return { notified: false, reason: 'already_notified' };
  }

  const lockKey = `wa_group_notify_lock_${ticketId}_${simpleTextHash(notifySignature)}`;
  const lockClaim = await claimScheduledLock(supabase, lockKey, { ttlMs: 60_000 });
  if (!lockClaim.acquired) {
    return { notified: false, reason: 'notify_in_progress' };
  }

  try {
    const waSettings = await getPiketWaReminderSettings(supabase);
    const fonnteToken = (waSettings.fonnteToken || process.env.FONNTE_TOKEN || '').trim();
    if (!fonnteToken) {
      return { notified: false, reason: 'missing_fonnte_token' };
    }

    const rawCustName = String(ticket.name || sourceVal.name || '-').trim();
    const custName = rawCustName.replace(/\s*[:=-]+\s*$/, '').trim() || rawCustName;
    const custId = String(ticket.customer_id || sourceVal.customerId || '-').trim();
    const isOfficial = isOfficialTicketNumber(trimmedNumber);
    const customerInfoText = trimmedNumber && !isOfficial ? getCustomerForwardCopyText(trimmedNumber) : '';
    const needsOperatorMention = shouldMentionOperatorForOutcome(status, trimmedNumber, isEscalationAlert);
    const activeOperator = needsOperatorMention
      ? await resolveActiveBotOperator(supabase, {
          id: ticketId,
          runner_id: ticket.runner_id,
          runner_ig_id: ticket.runner_ig_id,
        })
      : null;
    const reviewLine = activeOperator
      ? `Tiket sedang ditinjau oleh *@${activeOperator.name}*`
      : null;

    let messageLines: string[];
    if (isEscalationAlert) {
      const compactReason =
        escalationReason.length > 300
          ? `${escalationReason.slice(0, 297).replace(/\s+\S*$/, '')}...`
          : escalationReason;
      messageLines = [
        `⚠️ *Perlu Pengecekan Petugas* — *${custName}* (\`${custId}\`)`,
        compactReason,
        reviewLine || 'Mohon menunggu tindak lanjut dari petugas piket ya 🙏',
      ];
    } else if (isOfficial) {
      messageLines = [
        `✅ *Tiket Terbit:* *${trimmedNumber}*`,
        `${custName} (\`${custId}\`)`,
      ];
    } else if (status === 'closed' || status === 'ticket_issued') {
      const summaryLabel = trimmedNumber || 'Selesai / Ditutup';
      messageLines = [
        `✅ *Selesai:* *${summaryLabel}*`,
        `${custName} (\`${custId}\`)`,
        ...(reviewLine ? [reviewLine] : []),
        ...(customerInfoText && customerInfoText !== trimmedNumber ? [`_${customerInfoText}_`] : []),
      ];
    } else if (status === 'failed') {
      messageLines = [
        `❌ *Tiket Gagal* — ${custName} (\`${custId}\`)`,
        ...(trimmedNumber ? [trimmedNumber] : []),
        ...(reviewLine ? [reviewLine] : []),
      ];
    } else {
      messageLines = [
        `📝 *Update (${getReadableTicketStatus(status)}):* *${trimmedNumber}*`,
        `${custName} (\`${custId}\`)`,
        ...(reviewLine ? [reviewLine] : []),
        ...(customerInfoText && customerInfoText !== trimmedNumber ? [`_${customerInfoText}_`] : []),
      ];
    }

    const sendRes = await sendFonnteWhatsApp({
      token: fonnteToken,
      target: sourceVal.groupJid,
      message: messageLines.join('\n'),
      inboxid: sourceVal.inboxId || undefined,
    });

    if (!sendRes.ok) {
      return { notified: false, reason: 'fonnte_failed', detail: sendRes.detail };
    }

    const nowIso = new Date().toISOString();
    let forwardedToUser = false;
    let forwardedAt: string | null = null;

    if (shouldAutoMarkForwardedOnWaSuccess({ status, ticket_number: trimmedNumber }, isEscalationAlert)) {
      try {
        if (!ticket.is_forwarded_to_user) {
          const { error: fwdErr } = await supabase
            .from('tickets')
            .update({
              is_forwarded_to_user: true,
              forwarded_at: nowIso,
              updated_at: nowIso,
            })
            .eq('id', ticketId);
          if (!fwdErr) {
            forwardedToUser = true;
            forwardedAt = nowIso;
          }
        }
      } catch {
        // Jangan gagalkan status WA terkirim bila update forward gagal
      }
    }

    try {
      await supabase.from('ticketing_settings').upsert({
        key: sourceKey,
        value: {
          ...sourceVal,
          customerId: custId,
          name: custName,
          lastNotifiedKey: notifySignature,
          lastNotifiedAt: nowIso,
        } satisfies WaGroupTicketSourceRecord,
        updated_at: nowIso,
      });
    } catch {
      // Abaikan jika gagal update metadata notifikasi
    }

    return {
      notified: true,
      ...(forwardedToUser ? { forwardedToUser: true, forwardedAt } : {}),
      detail: sendRes.detail,
    };
  } finally {
    await releaseScheduledLock(supabase, lockClaim);
  }
}
