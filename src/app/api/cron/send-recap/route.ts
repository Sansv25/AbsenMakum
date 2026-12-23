import { NextResponse } from 'next/server';
import { resolveCronRequestClient } from '@/lib/neon/cron-client';
import { getEmailRecapSettings, sendRecapEmailNow, sendDailyRecapEmailNow } from '@/lib/data/email-recap';
import { sendDailyRecapWaNow } from '@/lib/data/daily-wa-recap';
import {
  backupPiketPerShiftToDrive,
  getGoogleDriveBackupSettings,
} from '@/lib/data/drive-backup';
import { cleanupOldChatMessages, cleanupOldDailyPhotos } from '@/lib/data/attendance-feed';
import { cleanupOldTickets } from '@/lib/ticketing/cleanup';
import { runPiketWaReminders } from '@/lib/data/piket-reminder';
import { resolveOriginFromHeaders } from '@/lib/url';
import { checkCronGateSlot, wakeBotGate } from '@/lib/cloudflare/bot-gate-client';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const forceType = searchParams.get('force') as 'mingguan' | 'bulanan' | 'harian' | null;
    const isWatcherPing = searchParams.get('watcher') === '1';

    let watcherSlotKey: string | null = null;
    if (!forceType && isWatcherPing) {
      const witaNow = new Date(Date.now() + 8 * 3600_000);
      const witaDayStr = witaNow.toISOString().slice(0, 10);
      const witaMinutes = witaNow.getUTCHours() * 60 + witaNow.getUTCMinutes();
      watcherSlotKey = `${witaDayStr}_s${Math.floor(witaMinutes / 30)}`;
      const gate = await checkCronGateSlot(watcherSlotKey, 10 * 60 * 1000);
      if (!gate.shouldRun) {
        return NextResponse.json({
          skipped: true,
          reason: gate.reason || 'cron_slot_cooldown',
          slotKey: watcherSlotKey,
        });
      }
    }

    const authResult = await resolveCronRequestClient(req);
    if (!authResult.ok) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }
    const supabase = authResult.supabase;

    const settings = await getEmailRecapSettings(supabase);

    // Waktu WITA (UTC+8)
    const now = new Date();
    const nowUtc = now.getTime() + now.getTimezoneOffset() * 60000;
    const wita = new Date(nowUtc + 8 * 3600000);
    const dayOfWeek = wita.getDay() === 0 ? 7 : wita.getDay(); // 1 = Senin, 7 = Minggu
    const dayOfMonth = wita.getDate();
    const currentHour = wita.getHours();

    const yyyy = wita.getFullYear();
    const mm = String(wita.getMonth() + 1).padStart(2, '0');
    const dd = String(wita.getDate()).padStart(2, '0');
    const todayWitaStr = `${yyyy}-${mm}-${dd}`;

    // Cek apakah hari ini terdaftar di setting hari libur (tabel holidays)
    const { data: holidayData } = await supabase
      .from('holidays')
      .select('id, name')
      .eq('holiday_date', todayWitaStr)
      .maybeSingle();

    const isHoliday = Boolean(holidayData);
    const isWeekend = dayOfWeek === 6 || dayOfWeek === 7;
    const isDayOff = isHoliday || isWeekend;

    let triggerWeekly = false;
    let triggerMonthly = false;
    let triggerDaily = false;
    let triggerDailyWa = false;

    if (forceType === 'harian') {
      triggerDaily = true;
    } else if (forceType === 'mingguan') {
      triggerWeekly = true;
    } else if (forceType === 'bulanan') {
      triggerMonthly = true;
    } else {
      // 1. Cek Rekapan Harian Anak Magang
      // Gunakan dailyAutoLastSentDate agar uji coba ("Kirim Tes") tidak membatalkan pengiriman terjadwal sebenarnya
      const isDailyAlreadySentToday = Boolean(
        settings.dailyAutoLastSentDate && settings.dailyAutoLastSentDate === todayWitaStr
      );

      const currentMinutes = currentHour * 60 + wita.getMinutes();

      if (settings.dailyIsActive && !isDailyAlreadySentToday) {
        const [targetHour, targetMin] = (settings.dailySendTime || '18:00').split(':').map(Number);
        const targetMinutes = targetHour * 60 + (targetMin || 0);

        // Kirim jika waktu saat ini sudah mencapai atau melewati jam target (WITA)
        if (currentMinutes >= targetMinutes) {
          if (!isDayOff) {
            triggerDaily = true;
          } else {
            console.log(
              `Cron: Lewati pengiriman rekapan harian karena hari ini libur (${holidayData?.name ? `Tanggal Merah: ${holidayData.name}` : 'Akhir Pekan'}).`
            );
          }
        }
      }

      // 1b. Cek Rekapan Harian Anak Magang ke WhatsApp (Fonnte)
      const isDailyWaAlreadySentToday = Boolean(
        settings.dailyWaAutoLastSentDate && settings.dailyWaAutoLastSentDate === todayWitaStr
      );
      if (settings.dailyWaIsActive && !isDailyWaAlreadySentToday && (settings.dailyWaTargets || []).length > 0) {
        const [targetHour, targetMin] = (settings.dailySendTime || '18:00').split(':').map(Number);
        const targetMinutes = targetHour * 60 + (targetMin || 0);
        if (currentMinutes >= targetMinutes && !isDayOff) {
          triggerDailyWa = true;
        }
      }

      // 2. Cek jadwal mingguan & bulanan Piket (hanya kirim 1x sehari setelah mencapai jam target)
      const isPiketAlreadySentToday = Boolean(
        settings.lastSentAt &&
          new Date(settings.lastSentAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Makassar' }) === todayWitaStr
      );
      const [piketTargetHour, piketTargetMin] = (settings.sendTime || '08:00').split(':').map(Number);
      const isPiketTimeReached = currentMinutes >= piketTargetHour * 60 + (piketTargetMin || 0);

      if (
        settings.isActive &&
        !isPiketAlreadySentToday &&
        isPiketTimeReached &&
        (settings.frequency === 'mingguan' || settings.frequency === 'keduanya') &&
        dayOfWeek === settings.sendDayWeekly
      ) {
        triggerWeekly = true;
      }

      // 3. Cek jadwal bulanan (setiap tanggal 1)
      if (
        settings.isActive &&
        !isPiketAlreadySentToday &&
        isPiketTimeReached &&
        (settings.frequency === 'bulanan' || settings.frequency === 'keduanya') &&
        dayOfMonth === 1
      ) {
        triggerMonthly = true;
      }
    }

    const results: Array<Record<string, unknown>> = [];

    if (triggerDaily) {
      const res = await sendDailyRecapEmailNow(todayWitaStr, undefined, forceType === 'harian', true, supabase, {
        isScheduledAuto: forceType !== 'harian',
      });
      results.push({ type: 'harian', ...res });
      if (res.success) {
        await wakeBotGate({ dailyRecapDateDone: todayWitaStr, reason: 'daily_recap_done' }).catch(() => {});
      }
    } else if (settings.dailyAutoLastSentDate === todayWitaStr) {
      await wakeBotGate({ dailyRecapDateDone: todayWitaStr, reason: 'daily_recap_already_sent' }).catch(() => {});
    } else if (settings.dailyIsActive && isDayOff) {
      const [targetHour] = (settings.dailySendTime || '18:00').split(':').map(Number);
      if (currentHour === targetHour) {
        results.push({
          type: 'harian_skipped',
          holidayName: holidayData?.name || (isWeekend ? 'Akhir Pekan' : 'Hari Libur'),
          reason: `Pengiriman rekapan absen harian dilewati karena hari ini adalah hari libur (${holidayData?.name ? `Tanggal Merah: ${holidayData.name}` : 'Akhir Pekan'}).`,
        });
      }
    }

    if (triggerDailyWa) {
      const baseOrigin = resolveOriginFromHeaders(req.headers, req.url);

      const waRecapRes = await sendDailyRecapWaNow(todayWitaStr, undefined, false, true, supabase, {
        isScheduledAuto: true,
        baseUrl: baseOrigin,
      });
      results.push({ type: 'harian_wa', ...waRecapRes });
    }

    if (triggerWeekly) {
      const res = await sendRecapEmailNow('mingguan', undefined, supabase, {
        isScheduledAuto: forceType !== 'mingguan',
        scheduleDateKey: todayWitaStr,
      });
      results.push({ type: 'mingguan', ...res });
    }

    if (triggerMonthly) {
      const res = await sendRecapEmailNow('bulanan', undefined, supabase, {
        isScheduledAuto: forceType !== 'bulanan',
        scheduleDateKey: todayWitaStr,
      });
      results.push({ type: 'bulanan', ...res });
    }

    // Pembersihan otomatis pesan obrolan (feed_type = 'chat') yang lebih lama dari 168 jam (7 hari)
    const cleanupResult = await cleanupOldChatMessages(168, supabase);
    results.push({ type: 'cleanup_chat_168h', ...cleanupResult });

    // Pembersihan otomatis file foto absen harian (> 14 hari) tanpa menghapus catatan kehadiran
    const dailyPhotoCleanupResult = await cleanupOldDailyPhotos(14, supabase);
    results.push({ type: 'cleanup_daily_photos_14d', ...dailyPhotoCleanupResult });

    // Pembersihan otomatis data tiket selesai: foto & chat > 14 hari, baris tiket > 30 hari
    const ticketCleanupResult = await cleanupOldTickets({ mediaDays: 14, ticketDays: 30 }, supabase);
    results.push({ type: 'cleanup_tickets_14d_30d', ...ticketCleanupResult });

    // Evaluasi & kirim pengingat WhatsApp (Fonnte) otomatis untuk petugas piket jadwal hari ini yang belum absen
    try {
      const baseOrigin = resolveOriginFromHeaders(req.headers, req.url);

      const waReminderResult = await runPiketWaReminders(supabase, {
        force: false,
        baseUrl: baseOrigin,
      });
      results.push({ type: 'piket_wa_reminder', ...waReminderResult });
    } catch (waErr: unknown) {
      results.push({
        type: 'piket_wa_reminder',
        success: false,
        error: waErr instanceof Error ? waErr.message : 'Gagal menjalankan pengingat WA',
      });
    }

    if (!triggerDaily && !triggerDailyWa && !triggerWeekly && !triggerMonthly) {
      // Tetap cek backup otomatis Google Drive jika aktif
    }

    // Backup otomatis PDF foto absen ke Google Drive (Google Apps Script) jika diaktifkan
    let triggeredDriveBackup = false;
    try {
      const driveSettings = await getGoogleDriveBackupSettings(supabase);
      if (driveSettings.webhookUrl) {
        const currentMinutes = currentHour * 60 + wita.getMinutes();

        if (driveSettings.autoBackupDailyEnabled) {
          const yesterdayWitaStr = new Date(
            Date.UTC(yyyy, wita.getMonth(), wita.getDate() - 1)
          )
            .toISOString()
            .slice(0, 10);

          if (
            !driveSettings.autoDailyLastBackupDate ||
            driveSettings.autoDailyLastBackupDate < yesterdayWitaStr
          ) {
            // Catch-up otomatis jika backup piket kemarin gagal atau terlewat
            triggeredDriveBackup = true;
            const driveCatchupRes = await backupPiketPerShiftToDrive(
              yesterdayWitaStr,
              yesterdayWitaStr,
              'all_with_photos',
              supabase,
              {
                isScheduledAuto: true,
                autoKind: 'daily',
                autoKey: yesterdayWitaStr,
                skipAuthCheck: true,
                markEmptyDayDone: true,
              }
            );
            results.push({ type: 'drive_backup_piket_catchup', ...driveCatchupRes });
          } else if (
            driveSettings.autoDailyLastBackupDate !== todayWitaStr &&
            currentMinutes >= 22 * 60 + 15
          ) {
            // Jalankan backup per shift piket hari ini pada malam hari (>= 22:15 WITA setelah shift 1 & 2 selesai)
            triggeredDriveBackup = true;
            const driveDailyRes = await backupPiketPerShiftToDrive(
              todayWitaStr,
              todayWitaStr,
              'all_with_photos',
              supabase,
              {
                isScheduledAuto: true,
                autoKind: 'daily',
                autoKey: todayWitaStr,
                skipAuthCheck: true,
              }
            );
            results.push({ type: 'drive_backup_piket_daily', ...driveDailyRes });
          }
        }

        if (driveSettings.autoBackupWeeklyPiketEnabled && dayOfWeek === 1) {
          const [pHour, pMin] = (settings.sendTime || '08:00').split(':').map(Number);
          if (currentMinutes >= pHour * 60 + (pMin || 0)) {
            const baseDate = new Date(Date.UTC(yyyy, wita.getMonth(), wita.getDate()));
            const prevSun = new Date(baseDate.getTime() - 1 * 86400000);
            const prevMon = new Date(baseDate.getTime() - 7 * 86400000);
            const lastMonStr = prevMon.toISOString().slice(0, 10);
            const lastSunStr = prevSun.toISOString().slice(0, 10);
            const weekKey = `${lastMonStr}_sd_${lastSunStr}`;

            if (driveSettings.autoWeeklyLastBackupWeek !== weekKey) {
              triggeredDriveBackup = true;
              const driveWeeklyRes = await backupPiketPerShiftToDrive(
                lastMonStr,
                lastSunStr,
                'all_with_photos',
                supabase,
                {
                  isScheduledAuto: true,
                  autoKind: 'weekly',
                  autoKey: weekKey,
                  skipAuthCheck: true,
                }
              );
              results.push({ type: 'drive_backup_weekly_piket', ...driveWeeklyRes });
            }
          }
        }
      }
    } catch (driveErr: unknown) {
      results.push({
        type: 'drive_backup_error',
        success: false,
        error: driveErr instanceof Error ? driveErr.message : 'Gagal backup Google Drive',
      });
    }

    if (!triggerDaily && !triggerDailyWa && !triggerWeekly && !triggerMonthly && !triggeredDriveBackup) {
      if (watcherSlotKey) {
        await wakeBotGate({ cronSlotKey: watcherSlotKey, reason: 'cron_slot_noop' }).catch(() => {});
      }
      return NextResponse.json({
        message: 'No recap scheduled for right now. Old chat cleanup completed.',
        dayOfWeek,
        dayOfMonth,
        currentHour,
        todayWitaStr,
        isDayOff,
        holidayName: holidayData?.name || null,
        cleanupResult,
        settings: {
          dailyIsActive: settings.dailyIsActive,
          dailySendTime: settings.dailySendTime,
          dailyAutoLastSentDate: settings.dailyAutoLastSentDate || null,
          piketIsActive: settings.isActive,
          frequency: settings.frequency,
        },
      });
    }

    const emailErrors = results
      .filter(
        (r) =>
          (r.type === 'harian' || r.type === 'mingguan' || r.type === 'bulanan') &&
          r.success === false
      )
      .map((r) => `${r.type}: ${r.error || 'Unknown error'}`);

    if (emailErrors.length > 0) {
      return NextResponse.json(
        {
          success: false,
          error: emailErrors.join('; '),
          results,
        },
        { status: 500 }
      );
    }

    if (watcherSlotKey) {
      await wakeBotGate({ cronSlotKey: watcherSlotKey, reason: 'cron_slot_done' }).catch(() => {});
    }

    return NextResponse.json({ success: true, results });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Cron execution failed.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
