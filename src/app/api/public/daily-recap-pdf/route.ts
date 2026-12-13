import { NextResponse } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createNeonSqlCronClient } from '@/lib/neon/cron-client';
import { getDailyAttendanceRecap } from '@/lib/data/daily-attendance-recap';
import { verifyDailyRecapToken } from '@/lib/public-recap-link';
import { formatIndonesia } from '@/lib/dates';

export const dynamic = 'force-dynamic';

function notFoundResponse(reason: 'expired' | 'invalid') {
  const title = reason === 'expired' ? '404 — Link Rekapan Sudah Kedaluwarsa' : '404 — Halaman Tidak Ditemukan';
  const desc =
    reason === 'expired'
      ? 'Link PDF rekapan absensi harian ini hanya berlaku selama 3 hari dan sekarang sudah tidak tersedia.'
      : 'Link rekapan absensi tidak valid atau sudah tidak tersedia.';

  const html = `<!DOCTYPE html>
<html lang="id">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
      .card { max-width: 420px; background: #fff; border: 1px solid #e2e8f0; border-radius: 20px; padding: 28px; text-align: center; box-shadow: 0 10px 25px -10px rgba(15,23,42,0.1); }
      .code { font-size: 42px; font-weight: 800; color: #dc2626; margin: 0 0 8px; }
      h1 { font-size: 17px; margin: 0 0 10px; color: #0f172a; }
      p { font-size: 13px; color: #64748b; line-height: 1.6; margin: 0; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="code">404</div>
      <h1>${title}</h1>
      <p>${desc}</p>
    </div>
  </body>
</html>`;

  return new NextResponse(html, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const workDate = (searchParams.get('d') || '').trim();
    const expStr = (searchParams.get('exp') || '').trim();
    const sig = (searchParams.get('sig') || '').trim();

    const check = await verifyDailyRecapToken(workDate, expStr, sig);
    if (!check.valid) {
      return notFoundResponse(check.reason || 'invalid');
    }

    const dbUrl =
      (process.env.DATABASE_URL || '').trim() ||
      (process.env.DATABASE_URL_UNPOOLED || '').trim();
    const supabase = (dbUrl ? createNeonSqlCronClient(dbUrl) : null) || (await createServerClient());

    const recap = await getDailyAttendanceRecap(workDate, supabase);
    if (recap.error) {
      return NextResponse.json({ error: recap.error }, { status: 500 });
    }

    const { generateDailyAttendancePdf } = await import('@/lib/server-pdf');
    const pdfBuffer = generateDailyAttendancePdf({
      workDate,
      dateFormatted: formatIndonesia(workDate),
      recap,
    });

    const filename = `Rekap_Absen_Harian_${workDate}.pdf`;
    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal membuat rekapan PDF.' },
      { status: 500 }
    );
  }
}
