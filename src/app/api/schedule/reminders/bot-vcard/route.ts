import { NextResponse } from 'next/server';
import { createNeonSqlCronClient } from '@/lib/neon/cron-client';
import {
  DEFAULT_BOT_SENDER_PHONE,
  buildBotVcardContent,
  getPiketWaReminderSettings,
} from '@/lib/data/piket-reminder';

export const dynamic = 'force-dynamic';

export async function GET() {
  let senderPhone = DEFAULT_BOT_SENDER_PHONE;

  try {
    const dbUrl = (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || '').trim();
    const sqlClient = dbUrl ? createNeonSqlCronClient(dbUrl) : null;
    if (sqlClient) {
      const settings = await getPiketWaReminderSettings(sqlClient);
      if (settings.senderPhone) {
        senderPhone = settings.senderPhone;
      }
    }
  } catch {
    // Gunakan nomor default jika gagal membaca settings
  }

  const vcard = buildBotVcardContent(senderPhone);
  return new NextResponse(vcard, {
    status: 200,
    headers: {
      'Content-Type': 'text/vcard; charset=utf-8',
      'Content-Disposition': 'attachment; filename="Bot-Pengingat-Piket-ICONNET.vcf"',
      'Cache-Control': 'no-store',
    },
  });
}
