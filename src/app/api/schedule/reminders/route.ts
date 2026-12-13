import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { toWhatsAppNumber } from '@/lib/phone';
import {
  evaluateTodayPiketReminders,
  getPiketWaReminderSettings,
  runPiketWaReminders,
  savePiketWaReminderSettings,
  sendFonnteWhatsApp,
  type PiketWaReminderSettings,
} from '@/lib/data/piket-reminder';

export const dynamic = 'force-dynamic';

function resolveSiteOrigin(request: Request): string {
  const url = new URL(request.url);
  const rawForwardedHost = request.headers.get('x-forwarded-host');
  const forwardedHost = rawForwardedHost ? rawForwardedHost.split(',')[0].trim() : null;
  if (forwardedHost && !forwardedHost.includes('localhost')) {
    return `https://${forwardedHost}`;
  }
  return url.origin;
}

export async function GET() {
  try {
    const profile = await getCurrentUserProfile();
    if (!profile.canManageSettings) {
      return NextResponse.json(
        { error: 'Hanya Owner atau Admin yang dapat mengakses pengaturan pengingat WA.' },
        { status: 403 }
      );
    }

    const supabase = await createClient();
    const settings = await getPiketWaReminderSettings(supabase);
    const evaluation = await evaluateTodayPiketReminders(supabase, settings);

    return NextResponse.json({
      settings,
      evaluation,
      hasEnvToken: Boolean((process.env.FONNTE_TOKEN || '').trim()),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal memuat data pengingat WA';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const profile = await getCurrentUserProfile();
    if (!profile.canManageSettings) {
      return NextResponse.json(
        { error: 'Hanya Owner atau Admin yang berhak mengubah atau mengirim pengingat WA.' },
        { status: 403 }
      );
    }

    const body = (await request.json()) as {
      action?: 'save_settings' | 'test_send' | 'send_now';
      settings?: Partial<PiketWaReminderSettings>;
      testPhone?: string;
      testMessage?: string;
      targetKeys?: string[];
    };

    const supabase = await createClient();
    const current = await getPiketWaReminderSettings(supabase);
    const siteOrigin = resolveSiteOrigin(request);

    if (body.action === 'save_settings') {
      const incoming = body.settings || {};
      const nextSettings: PiketWaReminderSettings = {
        ...current,
        enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : current.enabled,
        fonnteToken:
          typeof incoming.fonnteToken === 'string'
            ? incoming.fonnteToken.trim()
            : current.fonnteToken,
        senderPhone:
          typeof incoming.senderPhone === 'string'
            ? incoming.senderPhone.trim()
            : current.senderPhone,
        webhookAutoReplyEnabled:
          typeof incoming.webhookAutoReplyEnabled === 'boolean'
            ? incoming.webhookAutoReplyEnabled
            : current.webhookAutoReplyEnabled,
        pagiReminderTime:
          typeof incoming.pagiReminderTime === 'string'
            ? incoming.pagiReminderTime
            : current.pagiReminderTime,
        malamReminderTime:
          typeof incoming.malamReminderTime === 'string'
            ? incoming.malamReminderTime
            : current.malamReminderTime,
        skipDayOff:
          typeof incoming.skipDayOff === 'boolean' ? incoming.skipDayOff : current.skipDayOff,
        includeTicketWarning:
          typeof incoming.includeTicketWarning === 'boolean'
            ? incoming.includeTicketWarning
            : current.includeTicketWarning,
        messageTemplate:
          typeof incoming.messageTemplate === 'string'
            ? incoming.messageTemplate
            : current.messageTemplate,
        customPhones:
          incoming.customPhones && typeof incoming.customPhones === 'object'
            ? incoming.customPhones
            : current.customPhones,
      };

      const saved = await savePiketWaReminderSettings(nextSettings, supabase);
      if (!saved.success) {
        return NextResponse.json({ error: saved.error || 'Gagal menyimpan pengaturan.' }, { status: 500 });
      }
      const evaluation = await evaluateTodayPiketReminders(supabase, saved.settings);
      return NextResponse.json({
        success: true,
        message: 'Pengaturan pengingat WA Fonnte berhasil disimpan!',
        settings: saved.settings,
        evaluation,
      });
    }

    if (body.action === 'test_send') {
      const targetWa = toWhatsAppNumber(body.testPhone || '');
      if (!targetWa || !/^628[1-9][0-9]{7,12}$/.test(targetWa)) {
        return NextResponse.json(
          { error: 'Nomor WhatsApp tujuan tidak valid. Gunakan format 08... atau 628...' },
          { status: 400 }
        );
      }

      const token =
        (typeof body.settings?.fonnteToken === 'string' && body.settings.fonnteToken.trim()) ||
        current.fonnteToken ||
        (process.env.FONNTE_TOKEN || '').trim();

      if (!token) {
        return NextResponse.json(
          { error: 'Token Fonnte belum diisi. Masukkan token terlebih dahulu.' },
          { status: 400 }
        );
      }

      const msg =
        body.testMessage?.trim() ||
        `Tes koneksi WhatsApp *Fonnte* dari sistem Absensi & Jadwal ICONNET.\nWaktu server: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' })} WITA\nLink web: ${siteOrigin}/schedule`;

      const res = await sendFonnteWhatsApp({
        token,
        target: targetWa,
        message: msg,
      });

      if (!res.ok) {
        return NextResponse.json({ error: `Fonnte gagal mengirim: ${res.detail}` }, { status: 502 });
      }

      return NextResponse.json({
        success: true,
        message: `Pesan tes berhasil dikirim ke ${targetWa} (${res.detail})`,
      });
    }

    if (body.action === 'send_now') {
      const runResult = await runPiketWaReminders(supabase, {
        force: true,
        targetKeys: Array.isArray(body.targetKeys) ? body.targetKeys : undefined,
        baseUrl: siteOrigin,
      });

      const updatedSettings = await getPiketWaReminderSettings(supabase);
      const updatedEvaluation = await evaluateTodayPiketReminders(supabase, updatedSettings);

      return NextResponse.json({
        ...runResult,
        settings: updatedSettings,
        evaluation: updatedEvaluation,
      });
    }

    return NextResponse.json({ error: 'Aksi tidak dikenal.' }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal memproses permintaan pengingat WA';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
