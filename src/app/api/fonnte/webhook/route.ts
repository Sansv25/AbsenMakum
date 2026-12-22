import { NextRequest, NextResponse } from 'next/server';
import { createNeonSqlCronClient } from '@/lib/neon/cron-client';
import { toWhatsAppNumber } from '@/lib/phone';
import { resolveOriginFromHeaders } from '@/lib/url';
import {
  getPiketWaReminderSettings,
  isUsableWaNumber,
  savePiketWaReminderSettings,
  sendFonnteWhatsApp,
} from '@/lib/data/piket-reminder';
import { processWaGroupTicketWebhook } from '@/lib/ticketing/wa-group-ticket';
import { tryHandleWaSlashCommand } from '@/lib/ticketing/wa-slash-commands';

export const dynamic = 'force-dynamic';

function resolvePublicOrigin(req: NextRequest): string {
  return resolveOriginFromHeaders(req.headers, req.url);
}

function shouldSendAutoReply(message: string, wasActivated: boolean, lastActivatedIso?: string): boolean {
  // Hindari spam reply berulang bila baru saja membalas dalam 5 menit terakhir
  if (lastActivatedIso) {
    const lastMs = Date.parse(lastActivatedIso);
    if (Number.isFinite(lastMs) && Date.now() - lastMs < 5 * 60 * 1000) {
      return false;
    }
  }

  if (!wasActivated) return true;

  const lower = message.trim().toLowerCase();
  if (!lower) return false;
  return /\b(halo|hai|hi|aktif|aktivasi|piket|bot|start|simpan|save|kontak|vcard|tes|test|daftar)\b/.test(
    lower
  );
}

export async function GET() {
  return NextResponse.json({ ok: true, service: 'fonnte-webhook' });
}

export async function POST(req: NextRequest) {
  try {
    let payload: Record<string, unknown> = {};
    const contentType = req.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      payload = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    } else if (
      contentType.includes('application/x-www-form-urlencoded') ||
      contentType.includes('multipart/form-data')
    ) {
      const fd = await req.formData().catch(() => null);
      if (fd) {
        for (const [k, v] of fd.entries()) {
          if (typeof v === 'string') payload[k] = v;
        }
      }
    } else {
      const rawText = await req.text().catch(() => '');
      if (rawText.trim().startsWith('{')) {
        payload = JSON.parse(rawText) as Record<string, unknown>;
      }
    }

    const rawSender = typeof payload.sender === 'string' ? payload.sender.trim() : '';
    const rawMsgField = typeof payload.message === 'string' ? payload.message.trim() : '';
    const rawPesanField = typeof payload.pesan === 'string' ? payload.pesan.trim() : '';
    const rawCaptionField = typeof payload.caption === 'string' ? payload.caption.trim() : '';
    const isNonTextMarker = (val: string) => val.trim().toLowerCase() === 'non-text message';
    const rawMessage =
      [rawMsgField, rawPesanField, rawCaptionField].find(
        (v) => v && !isNonTextMarker(v)
      ) || rawMsgField || rawPesanField;
    const rawSenderName = typeof payload.name === 'string' ? payload.name.trim() : '';
    const rawParticipant =
      typeof payload.member === 'string'
        ? payload.member.trim()
        : typeof payload.pengirim === 'string'
        ? payload.pengirim.trim()
        : typeof payload.participant === 'string'
        ? payload.participant.trim()
        : typeof payload.author === 'string'
        ? payload.author.trim()
        : '';
    const rawMediaUrl =
      typeof payload.url === 'string'
        ? payload.url.trim()
        : typeof payload.file === 'string'
        ? payload.file.trim()
        : '';
    const rawPollName =
      typeof payload.pollname === 'string' ? payload.pollname.trim() : '';
    const rawPollChoices = Array.isArray(payload.choices)
      ? payload.choices.map((c) => String(c || '').trim()).filter(Boolean).join(',')
      : typeof payload.choices === 'string'
      ? payload.choices.trim()
      : '';
    const isUnsupportedNonTextMedia =
      !rawMediaUrl &&
      !rawPollName &&
      (!rawMessage || isNonTextMarker(rawMessage)) &&
      (isNonTextMarker(rawMsgField) || isNonTextMarker(rawPesanField));
    const rawInboxId =
      typeof payload.inboxid === 'string' || typeof payload.inboxid === 'number'
        ? String(payload.inboxid).trim()
        : '';
    const inboxId = rawInboxId && rawInboxId !== '0' ? rawInboxId : undefined;

    const dbUrl = (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || '').trim();
    const sqlClient = dbUrl ? createNeonSqlCronClient(dbUrl) : null;
    if (!sqlClient) {
      return NextResponse.json({ ok: true, skipped: 'Database cron client not configured' });
    }

    const recordDebugHit = async (outcome: Record<string, unknown>) => {
      try {
        await sqlClient.from('ticketing_settings').upsert({
          key: 'fonnte_webhook_last_hit',
          value: {
            receivedAt: new Date().toISOString(),
            sender: rawSender.slice(0, 80),
            member: rawParticipant.slice(0, 40),
            name: rawSenderName.slice(0, 60),
            keys: Object.keys(payload).slice(0, 20),
            messagePreview: rawMessage.slice(0, 120),
            pesanPreview: rawPesanField.slice(0, 120),
            pollname: rawPollName.slice(0, 120),
            choices: rawPollChoices.slice(0, 120),
            hasMediaUrl: Boolean(rawMediaUrl),
            outcome,
          },
          updated_at: new Date().toISOString(),
        });
      } catch {
        // Abaikan error log debug webhook
      }
    };

    if (!rawSender) {
      await recordDebugHit({ ignored: 'empty_sender' });
      return NextResponse.json({ ok: true, ignored: true });
    }

    const settings = await getPiketWaReminderSettings(sqlClient);
    const effectiveToken = settings.fonnteToken || (process.env.FONNTE_TOKEN || '').trim();

    // Tangani pesan dari Grup WA (@g.us): cek slash command dulu, lalu formulir Auto Tiket
    if (rawSender.includes('@g.us')) {
      const botWa = settings.senderPhone ? toWhatsAppNumber(settings.senderPhone) : '';
      const participantWa = rawParticipant ? toWhatsAppNumber(rawParticipant.split('@')[0]) : '';
      if (botWa && participantWa && botWa === participantWa) {
        return NextResponse.json({ ok: true, group: true, ignored: 'self_message' });
      }

      const cmdRes = await tryHandleWaSlashCommand({
        supabase: sqlClient,
        fonnteToken: effectiveToken,
        settings,
        replyTarget: rawSender,
        isGroup: true,
        senderName: rawSenderName,
        message: rawMessage,
        inboxId,
      });
      if (cmdRes.matched) {
        await recordDebugHit({ group: true, ...cmdRes });
        return NextResponse.json({ ok: true, group: true, ...cmdRes });
      }

      const publicOrigin = resolvePublicOrigin(req);
      const groupResult = await processWaGroupTicketWebhook({
        supabase: sqlClient,
        fonnteToken: effectiveToken,
        botSenderPhone: settings.senderPhone,
        groupJid: rawSender,
        participantPhone: rawParticipant,
        senderName: rawSenderName,
        message: rawMessage,
        mediaUrl: rawMediaUrl,
        pollName: rawPollName,
        pollChoices: rawPollChoices,
        isUnsupportedNonTextMedia,
        publicBaseUrl: publicOrigin,
        inboxId,
      });
      await recordDebugHit(groupResult);
      return NextResponse.json(groupResult);
    }

    const senderWa = toWhatsAppNumber(rawSender.split('@')[0]);
    if (!isUsableWaNumber(senderWa)) {
      return NextResponse.json({ ok: true, ignored: true });
    }

    const previousActivatedIso = settings.waActivatedPhones[senderWa];
    const wasActivated = Boolean(previousActivatedIso);
    const nowIso = new Date().toISOString();

    // Simpan status bahwa nomor ini sudah pernah chat duluan ke bot (mengurangi risiko Error 463)
    const needsActivationUpdate =
      !previousActivatedIso ||
      Date.now() - Date.parse(previousActivatedIso) > 6 * 60 * 60 * 1000;

    if (needsActivationUpdate) {
      await savePiketWaReminderSettings(
        {
          ...settings,
          waActivatedPhones: {
            ...settings.waActivatedPhones,
            [senderWa]: nowIso,
          },
        },
        sqlClient
      );
    }

    const privateCmdRes = await tryHandleWaSlashCommand({
      supabase: sqlClient,
      fonnteToken: effectiveToken,
      settings,
      replyTarget: senderWa,
      isGroup: false,
      senderName: rawSenderName,
      message: rawMessage,
      inboxId,
    });
    if (privateCmdRes.matched) {
      await recordDebugHit({ group: false, ...privateCmdRes });
      return NextResponse.json({ ok: true, recorded: true, ...privateCmdRes });
    }

    if (
      !settings.webhookAutoReplyEnabled ||
      !effectiveToken ||
      !shouldSendAutoReply(rawMessage, wasActivated, previousActivatedIso)
    ) {
      return NextResponse.json({ ok: true, recorded: true, replied: false });
    }

    const { data: profilesData } = await sqlClient
      .from('profiles')
      .select('id, full_name, email, phone');

    let matchedName: string | null = null;
    for (const p of (profilesData || []) as Array<{
      full_name?: string | null;
      email?: string | null;
      phone?: string | null;
    }>) {
      if (toWhatsAppNumber(p.phone) === senderWa) {
        matchedName = (p.full_name || p.email || '').trim() || null;
        break;
      }
    }

    const origin = resolvePublicOrigin(req).replace(/\/+$/, '');
    const vcardUrl = `${origin}/api/schedule/reminders/bot-vcard`;
    const profilUrl = `${origin}/profil`;

    const replyMessage = matchedName
      ? `Halo *${matchedName}* 👋\n\nNomor WhatsApp Anda (*+${senderWa}*) sudah aktif terhubung dengan *Bot Pengingat Piket ICONNET*.\n\nMohon *simpan nomor ini* agar notifikasi jadwal piket & tiket selalu masuk lancar tanpa terblokir WhatsApp.\n📇 Simpan kontak 1-klik: ${vcardUrl}`
      : `Halo *${rawSenderName || `+${senderWa}`}* 👋\n\nTerima kasih sudah menghubungi *Bot Pengingat Piket ICONNET*.\nNomor Anda belum cocok dengan data profil di web. Silakan pastikan nomor WhatsApp di menu Profil (*${profilUrl}*) sudah diisi *+${senderWa}*, lalu simpan nomor bot ini:\n📇 ${vcardUrl}`;

    const sendRes = await sendFonnteWhatsApp({
      token: effectiveToken,
      target: senderWa,
      message: replyMessage,
      inboxid: inboxId,
    });

    return NextResponse.json({
      ok: true,
      recorded: true,
      replied: sendRes.ok,
      detail: sendRes.detail,
    });
  } catch (err: unknown) {
    // Fonnte mewajibkan HTTP 200 agar tidak retry berulang
    return NextResponse.json({
      ok: true,
      error: err instanceof Error ? err.message : 'Webhook processing error',
    });
  }
}
