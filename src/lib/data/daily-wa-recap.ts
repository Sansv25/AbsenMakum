import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { getDailyAttendanceRecap, type DailyAttendanceRecapResult } from '@/lib/data/daily-attendance-recap';
import { getEmailRecapSettings } from '@/lib/data/email-recap';
import { getPiketWaReminderSettings, isUsableWaNumber, sendFonnteWhatsApp } from '@/lib/data/piket-reminder';
import { createSignedDailyRecapPdfUrl } from '@/lib/public-recap-link';
import { toWhatsAppNumber } from '@/lib/phone';
import { formatIndonesia, todayWITA } from '@/lib/dates';
import { CANONICAL_APP_URL } from '@/lib/url';

/**
 * Normalisasi input target WhatsApp Fonnte:
 * - Mendukung nomor HP Indonesia (`08...`, `+628...`, `628...`) -> `628...`
 * - Mendukung ID Grup WhatsApp (`120363...@g.us`)
 */
export function normalizeDailyWaTarget(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('@g.us')) {
    return trimmed.replace(/\s+/g, '');
  }
  const wa = toWhatsAppNumber(trimmed);
  return isUsableWaNumber(wa) ? wa : '';
}

/**
 * Susun teks ringkasan rekapan absensi harian untuk WhatsApp (rapi & mudah dibaca tanpa login)
 */
export function formatDailyAttendanceWaText(
  workDate: string,
  recap: DailyAttendanceRecapResult,
  pdfLinkUrl?: string
): string {
  const dateLabel = formatIndonesia(workDate);
  const hadirList = recap.records.filter((r) => r.isHadir);
  const tidakHadirList = recap.records.filter((r) => !r.isHadir);

  const lines: string[] = [
    '*REKAP ABSENSI HARIAN ANAK MAGANG*',
    `Tanggal: *${dateLabel}*`,
    '',
    '*Ringkasan Kehadiran:*',
    `• Total Anak Magang: *${recap.totalInterns}* orang`,
    `• Hadir: *${recap.totalHadir}* (${recap.persentaseHadir}%)`,
    `• Tidak Hadir / Belum Absen: *${recap.totalTidakHadir}*`,
    '',
    `✅ *Daftar Hadir (${hadirList.length}):*`,
  ];

  if (hadirList.length === 0) {
    lines.push('_Belum ada anak magang yang tercatat hadir._');
  } else {
    hadirList.forEach((rec, idx) => {
      const name = rec.user.full_name?.trim() || '-';
      const rawTime = rec.attendanceTime ? rec.attendanceTime.replace(/\s*WITA$/i, '').trim() : '';
      const timeStr = rawTime ? `${rawTime} WITA` : '-';
      const methodStr = rec.methodLabel ? ` — ${rec.methodLabel}` : '';
      lines.push(`${idx + 1}. *${name}* (${timeStr}${methodStr})`);
    });
  }

  lines.push('');
  lines.push(`❌ *Tidak Hadir / Belum Absen (${tidakHadirList.length}):*`);

  if (tidakHadirList.length === 0) {
    lines.push('_Semua anak magang hadir lengkap (100%)._');
  } else {
    tidakHadirList.forEach((rec, idx) => {
      const name = rec.user.full_name?.trim() || '-';
      lines.push(`${idx + 1}. ${name}`);
    });
  }

  if (pdfLinkUrl) {
    lines.push('');
    lines.push('📄 *Download / Lihat Versi PDF (tanpa login, berlaku 3 hari):*');
    lines.push(pdfLinkUrl);
  }

  lines.push('');
  lines.push('_Dikirim otomatis oleh Sistem Absensi ICONNET_');

  return lines.join('\n');
}

async function sendFonntePdfAttachment(params: {
  token: string;
  target: string;
  caption: string;
  pdfBuffer: Buffer;
  filename: string;
}): Promise<{ ok: boolean; detail: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const form = new FormData();
    form.set('target', params.target);
    form.set('message', params.caption);
    form.set('countryCode', '62');
    form.set('filename', params.filename);
    const pdfBlob = new Blob([new Uint8Array(params.pdfBuffer)], {
      type: 'application/pdf',
    });
    form.set('file', pdfBlob, params.filename);

    const res = await fetch('https://api.fonnte.com/send', {
      method: 'POST',
      headers: {
        Authorization: params.token.trim(),
      },
      body: form,
      signal: controller.signal,
    });

    const json = (await res.json().catch(() => null)) as
      | { status?: boolean; reason?: string; detail?: string }
      | null;

    if (!res.ok || json?.status === false) {
      return {
        ok: false,
        detail: json?.reason || json?.detail || `HTTP ${res.status} dari Fonnte`,
      };
    }

    return {
      ok: true,
      detail: json?.detail || 'Lampiran PDF terkirim via Fonnte',
    };
  } catch (err: unknown) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : 'Gagal upload PDF ke Fonnte',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function sendDailyRecapWaNow(
  targetDate?: string,
  overrideTargets?: string[],
  forceSendOnHoliday = false,
  skipAuthCheck = false,
  customSupabaseClient?: SupabaseClient | null,
  options?: { isTest?: boolean; isScheduledAuto?: boolean; includePdf?: boolean; baseUrl?: string }
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  isHolidaySkipped?: boolean;
  alreadySent?: boolean;
  sentCount?: number;
  failedCount?: number;
}> {
  if (!skipAuthCheck) {
    const { isMaster } = await getCurrentUserProfile();
    if (!isMaster) {
      return { success: false, error: 'Hanya Akun Master/Owner yang diizinkan mengirim rekapan WhatsApp.' };
    }
  }

  const isTest = Boolean(options?.isTest);
  const isScheduledAuto = Boolean(options?.isScheduledAuto);
  const workDate = targetDate || todayWITA();
  const supabase = customSupabaseClient || (await createClient());

  // Cek hari libur (tabel holidays + akhir pekan)
  const { data: holidayData } = await supabase
    .from('holidays')
    .select('id, name')
    .eq('holiday_date', workDate)
    .maybeSingle();

  const [y, m, d] = workDate.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const isWeekend = dow === 0 || dow === 6;
  const isHoliday = Boolean(holidayData) || isWeekend;

  if (isHoliday && !forceSendOnHoliday) {
    const holidayName = holidayData?.name
      ? `Tanggal Merah (${holidayData.name})`
      : isWeekend
      ? 'Akhir Pekan (Sabtu/Minggu)'
      : 'Hari Libur';
    return {
      success: false,
      isHolidaySkipped: true,
      error: `Tanggal ${formatIndonesia(workDate)} adalah ${holidayName}. Pengiriman otomatis WA dilewati pada hari libur.`,
    };
  }

  const settings = await getEmailRecapSettings(supabase);

  // Deduplikasi & lock khusus pengiriman terjadwal otomatis
  if (isScheduledAuto && !isTest) {
    if (settings.dailyWaAutoLastSentDate === workDate) {
      return {
        success: true,
        alreadySent: true,
        message: `Rekapan WA harian tanggal ${workDate} sudah terkirim otomatis hari ini.`,
      };
    }

    if (settings.dailyWaLastAttemptAt) {
      const elapsedMs = Date.now() - new Date(settings.dailyWaLastAttemptAt).getTime();
      if (!Number.isNaN(elapsedMs) && elapsedMs >= 0 && elapsedMs < 90000) {
        return {
          success: true,
          alreadySent: true,
          message: 'Pengiriman rekapan WA harian sedang diproses oleh proses terjadwal lain.',
        };
      }
    }

    try {
      const { data: bData } = await supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', 'daily_recap_email_settings')
        .maybeSingle();

      const curVal = (bData?.value && typeof bData.value === 'object' ? bData.value : {}) as Record<string, unknown>;
      await supabase.from('ticketing_settings').upsert({
        key: 'daily_recap_email_settings',
        value: {
          ...curVal,
          dailyWaLastAttemptAt: new Date().toISOString(),
        },
        updated_at: new Date().toISOString(),
      });
    } catch {
      // Abaikan jika gagal update lock sementara
    }
  }

  const rawTargets =
    Array.isArray(overrideTargets) && overrideTargets.length > 0
      ? overrideTargets
      : settings.dailyWaTargets || [];

  const targets = Array.from(
    new Set(rawTargets.map((t) => normalizeDailyWaTarget(t)).filter(Boolean))
  );

  if (targets.length === 0) {
    return {
      success: false,
      error: 'Belum ada nomor WhatsApp target yang valid. Masukkan minimal 1 nomor WA (contoh: 0812xxxx) di Pengaturan Rekapan.',
    };
  }

  const waSettings = await getPiketWaReminderSettings(supabase);
  const fonnteToken = (waSettings.fonnteToken || process.env.FONNTE_TOKEN || '').trim();
  if (!fonnteToken) {
    return {
      success: false,
      error: 'Token Fonnte belum diisi. Atur Token Fonnte di menu Pengingat WA atau env FONNTE_TOKEN.',
    };
  }

  const recap = await getDailyAttendanceRecap(workDate, supabase);
  if (recap.error) {
    return { success: false, error: recap.error };
  }

  const baseUrl =
    options?.baseUrl ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    CANONICAL_APP_URL ||
    'https://absen-icnt.madesanjaya255.workers.dev';
  const pdfLinkUrl = await createSignedDailyRecapPdfUrl(workDate, baseUrl, 3);
  const messageText = formatDailyAttendanceWaText(workDate, recap, pdfLinkUrl);
  const shouldIncludePdf =
    options?.includePdf !== undefined ? options.includePdf : Boolean(settings.dailyWaSendPdf);

  let pdfBuffer: Buffer | null = null;
  const pdfFilename = `Rekap_Absen_Harian_${workDate}.pdf`;
  if (shouldIncludePdf) {
    try {
      const { generateDailyAttendancePdf } = await import('@/lib/server-pdf');
      pdfBuffer = generateDailyAttendancePdf({
        workDate,
        dateFormatted: formatIndonesia(workDate),
        recap,
      });
    } catch {
      pdfBuffer = null;
    }
  }

  let sentCount = 0;
  let failedCount = 0;
  let pdfFailedNote = '';
  const failureDetails: string[] = [];

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (i > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }

    const textRes = await sendFonnteWhatsApp({
      token: fonnteToken,
      target,
      message: messageText,
      delay: targets.length > 1 ? '3-6' : undefined,
    });

    if (textRes.ok) {
      sentCount++;
      if (pdfBuffer) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const fileRes = await sendFonntePdfAttachment({
          token: fonnteToken,
          target,
          caption: `Lampiran PDF Rekap Absensi Harian (${formatIndonesia(workDate)})`,
          pdfBuffer,
          filename: pdfFilename,
        });
        if (!fileRes.ok && !pdfFailedNote) {
          pdfFailedNote = ` (catatan: lampiran PDF gagal: ${fileRes.detail})`;
        }
      }
    } else {
      failedCount++;
      failureDetails.push(`${target}: ${textRes.detail}`);
    }
  }

  if (sentCount === 0) {
    return {
      success: false,
      sentCount,
      failedCount,
      error: `Gagal mengirim rekap ke WhatsApp: ${failureDetails.join('; ') || 'Error Fonnte'}`,
    };
  }

  const successMsg = `Rekap WA harian terkirim ke ${sentCount}/${targets.length} tujuan (${targets.join(', ')})${pdfFailedNote}`;
  const sentAtIso = new Date().toISOString();
  const nextAutoSentDate = isTest ? (settings.dailyWaAutoLastSentDate || null) : workDate;

  try {
    const { data: bData } = await supabase
      .from('ticketing_settings')
      .select('value')
      .eq('key', 'daily_recap_email_settings')
      .maybeSingle();

    const curVal = (bData?.value && typeof bData.value === 'object' ? bData.value : {}) as Record<string, unknown>;
    await supabase.from('ticketing_settings').upsert({
      key: 'daily_recap_email_settings',
      value: {
        ...curVal,
        dailyWaLastSentAt: sentAtIso,
        dailyWaLastStatus: successMsg,
        dailyWaAutoLastSentDate: nextAutoSentDate,
        dailyWaLastAttemptAt: sentAtIso,
      },
      updated_at: sentAtIso,
    });
  } catch {
    // Abaikan jika gagal update status
  }

  return {
    success: true,
    sentCount,
    failedCount,
    message: successMsg,
  };
}
