import { NextResponse } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createDirectClient, type SupabaseClient } from '@supabase/supabase-js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { withNeonDataApi } from '@/lib/neon/data-client';
import { getEmailRecapSettings, sendRecapEmailNow, sendDailyRecapEmailNow } from '@/lib/data/email-recap';
import { cleanupOldChatMessages } from '@/lib/data/attendance-feed';
import { runPiketWaReminders } from '@/lib/data/piket-reminder';

export const dynamic = 'force-dynamic';

async function verifyNeonBearerJwt(token: string): Promise<{ sub: string; email?: string } | null> {
  const jwksUrl =
    process.env.NEON_AUTH_JWKS_URL ||
    (process.env.NEON_AUTH_BASE_URL
      ? `${process.env.NEON_AUTH_BASE_URL.replace(/\/+$/, '')}/.well-known/jwks.json`
      : null);
  if (!jwksUrl) return null;
  try {
    const jwks = createRemoteJWKSet(new URL(jwksUrl));
    const { payload } = await jwtVerify(token, jwks);
    if (!payload.sub) return null;
    return {
      sub: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
    };
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const forceType = searchParams.get('force') as 'mingguan' | 'bulanan' | 'harian' | null;

    // Proteksi Cron Secret (opsional di env Vercel)
    const authHeader = req.headers.get('authorization');
    const secret = searchParams.get('secret');
    const cronSecret = process.env.CRON_SECRET;

    // Ekstraksi Bearer Token atau ?token= (jika dipanggil oleh Bot Runner / Admin)
    const tokenParam = searchParams.get('token');
    let bearerToken: string | null = null;
    if (authHeader?.startsWith('Bearer ')) {
      bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
    } else if (tokenParam) {
      bearerToken = tokenParam.trim();
    }

    const hasCronAuthorization = Boolean(
      cronSecret && (authHeader === `Bearer ${cronSecret}` || secret === cronSecret)
    );

    // Jika bearerToken sama dengan cronSecret, jangan gunakan sebagai token Supabase
    if (bearerToken && cronSecret && bearerToken === cronSecret) {
      bearerToken = null;
    }

    let supabase: SupabaseClient;
    if (cronSecret && !hasCronAuthorization) {
      let userId: string | null = null;
      let userEmail: string | undefined;

      if (bearerToken) {
        const claims = await verifyNeonBearerJwt(bearerToken);
        if (!claims) {
          return NextResponse.json({ error: 'Unauthorized cron request.' }, { status: 401 });
        }
        userId = claims.sub;
        userEmail = claims.email;
        supabase = withNeonDataApi(
          createDirectClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
            { global: { headers: { Authorization: `Bearer ${bearerToken}` } } }
          ),
          bearerToken
        );
      } else {
        supabase = await createServerClient();
        const {
          data: { user },
          error: authError,
        } = await supabase.auth.getUser();
        if (authError || !user) {
          return NextResponse.json({ error: 'Unauthorized cron request.' }, { status: 401 });
        }
        userId = user.id;
        userEmail = user.email;
      }

      const { data: profile } = await supabase
        .from('profiles')
        .select('role, roles')
        .eq('id', userId)
        .maybeSingle();
      const roles = Array.isArray(profile?.roles) ? profile.roles : [];
      const isOwner = userEmail?.toLowerCase() === 'madesanjaya255@gmail.com' || roles.includes('owner');
      const isAdmin = profile?.role === 'master' || roles.includes('admin');

      if (!isOwner && !isAdmin) {
        return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
      }
    } else {
      // Inisialisasi client:
      // 1. bearerToken (misal Bot Runner akun Master) -> arahkan ke Neon Data API
      // 2. SUPABASE_SERVICE_ROLE_KEY jika diset di server
      // 3. Fallback ke createServerClient (cookies + Neon Data API)
      if (bearerToken) {
        supabase = withNeonDataApi(
          createDirectClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
            {
              global: { headers: { Authorization: `Bearer ${bearerToken}` } },
            }
          ),
          bearerToken
        );
      } else if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
        supabase = withNeonDataApi(
          createDirectClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.SUPABASE_SERVICE_ROLE_KEY
          ),
          process.env.SUPABASE_SERVICE_ROLE_KEY
        );
      } else {
        supabase = await createServerClient();
      }
    }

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

    if (triggerWeekly) {
      const res = await sendRecapEmailNow('mingguan', undefined, supabase);
      results.push({ type: 'mingguan', ...res });
    }

    if (triggerMonthly) {
      const res = await sendRecapEmailNow('bulanan', undefined, supabase);
      results.push({ type: 'bulanan', ...res });
    }

    // Pembersihan otomatis pesan obrolan (feed_type = 'chat') yang lebih lama dari 168 jam (7 hari)
    const cleanupResult = await cleanupOldChatMessages(168, supabase);
    results.push({ type: 'cleanup_chat_168h', ...cleanupResult });

    // Evaluasi & kirim pengingat WhatsApp (Fonnte) otomatis untuk petugas piket jadwal hari ini yang belum absen
    try {
      const reqUrl = new URL(req.url);
      const rawFwd = req.headers.get('x-forwarded-host');
      const fwdHost = rawFwd ? rawFwd.split(',')[0].trim() : null;
      const baseOrigin =
        fwdHost && !fwdHost.includes('localhost')
          ? `https://${fwdHost}`
          : process.env.NEXT_PUBLIC_SITE_URL || reqUrl.origin;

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

    if (!triggerDaily && !triggerWeekly && !triggerMonthly) {
      return NextResponse.json({
        message: 'No recap email scheduled for right now. Old chat cleanup completed.',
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

    return NextResponse.json({ success: true, results });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Cron execution failed.';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
