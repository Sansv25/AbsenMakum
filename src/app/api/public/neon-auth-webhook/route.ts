import { NextResponse } from 'next/server';
import { createNeonSqlCronClient } from '@/lib/neon/cron-client';

export const dynamic = 'force-dynamic';

const DEFAULT_NEON_JWKS_URL =
  'https://ep-weathered-field-binuscti.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth/.well-known/jwks.json';

interface NeonJwk {
  kty: string;
  crv?: string;
  alg?: string;
  x?: string;
  kid?: string;
}

let cachedJwks: { keys: NeonJwk[]; fetchedAt: number } | null = null;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (b64.length % 4)) % 4;
  const full = b64 + '='.repeat(pad);
  if (typeof atob === 'function') {
    const bin = atob(full);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(full, 'base64'));
}

async function getNeonJwksKeys(forceRefresh = false): Promise<NeonJwk[]> {
  if (!forceRefresh && cachedJwks && Date.now() - cachedJwks.fetchedAt < 5 * 60_000) {
    return cachedJwks.keys;
  }
  const jwksUrl =
    process.env.NEON_AUTH_JWKS_URL ||
    (process.env.NEON_AUTH_BASE_URL
      ? `${process.env.NEON_AUTH_BASE_URL.replace(/\/+$/, '')}/.well-known/jwks.json`
      : DEFAULT_NEON_JWKS_URL);

  const res = await fetch(jwksUrl, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Gagal memuat JWKS Neon Auth (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { keys?: NeonJwk[] };
  const keys = Array.isArray(json?.keys) ? json.keys : [];
  cachedJwks = { keys, fetchedAt: Date.now() };
  return keys;
}

async function verifyNeonWebhookSignature(
  req: Request,
  rawBodyBytes: Uint8Array
): Promise<{ ok: boolean; reason?: string }> {
  const sigHeader =
    req.headers.get('x-neon-signature') ||
    req.headers.get('neon-better-auth-signature') ||
    '';
  const kidHeader =
    req.headers.get('x-neon-signature-kid') ||
    req.headers.get('neon-better-auth-signature-kid') ||
    '';
  const tsHeader =
    req.headers.get('x-neon-timestamp') ||
    req.headers.get('neon-better-auth-timestamp') ||
    '';

  if (!sigHeader || !tsHeader) {
    return { ok: false, reason: 'Header signature atau timestamp Neon tidak ditemukan.' };
  }

  const tsNum = Number(tsHeader);
  const tsMs = tsNum < 10_000_000_000 ? tsNum * 1000 : tsNum;
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 5 * 60_000) {
    return { ok: false, reason: 'Timestamp webhook sudah kedaluwarsa.' };
  }

  const parts = sigHeader.split('.');
  if (parts.length !== 3 || parts[1] !== '') {
    return { ok: false, reason: 'Format detached JWS tidak valid.' };
  }
  const [headerB64, , sigB64] = parts;

  let keys = await getNeonJwksKeys(false);
  let matchedKey = keys.find((k) => (!kidHeader || k.kid === kidHeader) && k.x && k.kty === 'OKP');
  if (!matchedKey) {
    keys = await getNeonJwksKeys(true);
    matchedKey = keys.find((k) => (!kidHeader || k.kid === kidHeader) && k.x && k.kty === 'OKP');
  }
  if (!matchedKey) {
    return { ok: false, reason: 'Public key JWKS Neon tidak ditemukan.' };
  }

  const bodyB64 = toBase64Url(rawBodyBytes);
  const enc = new TextEncoder();
  const payloadB64 = toBase64Url(enc.encode(`${tsHeader}.${bodyB64}`));
  const signingInput = enc.encode(`${headerB64}.${payloadB64}`);
  const sigBytes = fromBase64Url(sigB64);

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: matchedKey.kty,
      crv: matchedKey.crv || 'Ed25519',
      x: matchedKey.x,
    },
    { name: 'Ed25519' },
    false,
    ['verify']
  );

  const isValid = await crypto.subtle.verify(
    'Ed25519',
    cryptoKey,
    sigBytes as BufferSource,
    signingInput as BufferSource
  );
  return isValid ? { ok: true } : { ok: false, reason: 'Signature Ed25519 tidak cocok.' };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildOtpEmailContent(params: {
  otpCode: string;
  otpType: string;
  recipientName: string;
}) {
  const { otpCode, otpType, recipientName } = params;
  const safeName = escapeHtml(recipientName || 'Rekan ICONNET');
  const safeOtp = escapeHtml(otpCode);

  let title = 'Kode Verifikasi Login (OTP)';
  let subtitle = 'Gunakan kode OTP berikut untuk menyelesaikan proses masuk ke aplikasi Magang ICONNET:';
  let subject = `Kode Login OTP (${otpCode}) — Magang ICONNET`;

  if (otpType === 'email-verification') {
    title = 'Verifikasi Email Akun Anda';
    subtitle = 'Masukkan kode verifikasi 6 digit berikut untuk mengaktifkan akun Magang ICONNET Anda:';
    subject = `Kode Verifikasi Email (${otpCode}) — Magang ICONNET`;
  } else if (otpType === 'forget-password') {
    title = 'Kode Reset Password Akun';
    subtitle = 'Gunakan kode OTP berikut untuk mengatur ulang password akun Magang ICONNET Anda:';
    subject = `Kode Reset Password (${otpCode}) — Magang ICONNET`;
  }

  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background-color: #f1f5f9; padding: 28px 16px; color: #0f172a;">
    <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);">
      <div style="background: linear-gradient(135deg, #0284c7, #2563eb); padding: 20px 24px; color: #ffffff;">
        <div style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.9;">Magang ICONNET</div>
        <h1 style="margin: 6px 0 0; font-size: 19px; font-weight: 700;">${escapeHtml(title)}</h1>
      </div>
      <div style="padding: 24px;">
        <p style="margin: 0 0 12px; font-size: 14px; line-height: 1.6;">Halo <strong>${safeName}</strong>,</p>
        <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.6; color: #334155;">${escapeHtml(subtitle)}</p>
        <div style="background: #f8fafc; border: 1.5px dashed #38bdf8; border-radius: 12px; padding: 16px; text-align: center; margin-bottom: 20px;">
          <div style="font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #0369a1; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;">${safeOtp}</div>
        </div>
        <p style="margin: 0; font-size: 12px; line-height: 1.6; color: #64748b;">
          Kode ini bersifat rahasia dan berlaku terbatas. Jika Anda tidak merasa melakukan permintaan ini, abaikan email ini.
        </p>
      </div>
      <div style="background: #f8fafc; padding: 14px 24px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b; text-align: center;">
        Sistem Absensi &amp; Jadwal Magang ICONNET Bali &amp; Nusa Tenggara
      </div>
    </div>
  </div>`;

  return { subject, html };
}

function buildMagicLinkEmailContent(params: {
  magicLinkUrl: string;
  recipientName: string;
}) {
  const safeName = escapeHtml(params.recipientName || 'Rekan ICONNET');
  const safeUrl = escapeHtml(params.magicLinkUrl);
  const subject = 'Tautan Akses / Reset Akun — Magang ICONNET';
  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background-color: #f1f5f9; padding: 28px 16px; color: #0f172a;">
    <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden;">
      <div style="background: linear-gradient(135deg, #0284c7, #2563eb); padding: 20px 24px; color: #ffffff;">
        <div style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.9;">Magang ICONNET</div>
        <h1 style="margin: 6px 0 0; font-size: 19px; font-weight: 700;">Tautan Verifikasi Akun</h1>
      </div>
      <div style="padding: 24px;">
        <p style="margin: 0 0 12px; font-size: 14px;">Halo <strong>${safeName}</strong>,</p>
        <p style="margin: 0 0 20px; font-size: 14px; color: #334155;">Klik tombol di bawah ini untuk melanjutkan verifikasi akun Magang ICONNET Anda:</p>
        <div style="text-align: center; margin-bottom: 20px;">
          <a href="${safeUrl}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 14px; padding: 12px 24px; border-radius: 10px;">Lanjutkan Verifikasi</a>
        </div>
        <p style="margin: 0; font-size: 12px; color: #64748b; word-break: break-all;">Atau salin link berikut: ${safeUrl}</p>
      </div>
    </div>
  </div>`;

  return { subject, html };
}

export async function POST(req: Request) {
  try {
    const rawBuf = new Uint8Array(await req.arrayBuffer());
    const sigCheck = await verifyNeonWebhookSignature(req, rawBuf);
    if (!sigCheck.ok) {
      return NextResponse.json({ error: sigCheck.reason || 'Invalid signature' }, { status: 401 });
    }

    const rawText = new TextDecoder().decode(rawBuf);
    const payload = JSON.parse(rawText) as {
      type?: string;
      event_type?: string;
      event_data?: {
        otp_code?: string;
        otpCode?: string;
        otp?: string;
        otp_type?: string;
        otpType?: string;
        magic_link_url?: string;
        magicLinkUrl?: string;
        url?: string;
      };
      user?: {
        email?: string;
        name?: string;
      };
      email?: string;
    };

    const eventType = payload.type || payload.event_type || '';
    const recipientEmail = (payload.user?.email || payload.email || '').trim();
    const recipientName = (payload.user?.name || recipientEmail.split('@')[0] || 'Rekan ICONNET').trim();

    if (!recipientEmail) {
      return NextResponse.json({ error: 'Email penerima tidak tersedia dalam payload.' }, { status: 400 });
    }

    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      return NextResponse.json({ error: 'DATABASE_URL belum tersedia.' }, { status: 500 });
    }

    const neonDb = createNeonSqlCronClient(dbUrl);
    if (!neonDb) {
      return NextResponse.json({ error: 'Gagal inisialisasi koneksi Neon DB.' }, { status: 500 });
    }
    const { data: recapCfg } = await neonDb
      .from('email_recap_settings')
      .select('brevo_api_key, sender_email')
      .limit(1)
      .maybeSingle();

    const brevoApiKey = (
      (recapCfg as { brevo_api_key?: string } | null)?.brevo_api_key ||
      process.env.BREVO_API_KEY ||
      ''
    ).trim();
    const senderEmail = (
      (recapCfg as { sender_email?: string } | null)?.sender_email ||
      process.env.AUTH_SENDER_EMAIL ||
      'madesanjaya255@gmail.com'
    ).trim();

    if (!brevoApiKey) {
      return NextResponse.json({ error: 'Brevo API Key belum dikonfigurasi.' }, { status: 500 });
    }

    let emailData: { subject: string; html: string } | null = null;
    if (eventType === 'send.otp') {
      const otpCode = String(
        payload.event_data?.otp_code ||
          payload.event_data?.otpCode ||
          payload.event_data?.otp ||
          ''
      ).trim();
      const otpType = String(
        payload.event_data?.otp_type || payload.event_data?.otpType || 'sign-in'
      ).trim();
      if (!otpCode) {
        return NextResponse.json({ error: 'OTP code kosong pada event send.otp.' }, { status: 400 });
      }
      emailData = buildOtpEmailContent({ otpCode, otpType, recipientName });
    } else if (eventType === 'send.magic_link') {
      const magicLinkUrl = String(
        payload.event_data?.magic_link_url ||
          payload.event_data?.magicLinkUrl ||
          payload.event_data?.url ||
          ''
      ).trim();
      if (!magicLinkUrl) {
        return NextResponse.json({ error: 'URL magic link kosong.' }, { status: 400 });
      }
      emailData = buildMagicLinkEmailContent({ magicLinkUrl, recipientName });
    } else {
      return NextResponse.json({ ok: true, ignored: eventType });
    }

    const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevoApiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: {
          name: 'Magang ICONNET',
          email: senderEmail,
        },
        to: [{ email: recipientEmail, name: recipientName }],
        subject: emailData.subject,
        htmlContent: emailData.html,
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!brevoRes.ok) {
      const errBody = await brevoRes.text().catch(() => '');
      return NextResponse.json(
        { error: `Brevo error HTTP ${brevoRes.status}: ${errBody.slice(0, 200)}` },
        { status: 502 }
      );
    }

    return NextResponse.json({ ok: true, eventType, senderName: 'Magang ICONNET' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Gagal memproses webhook email Neon Auth';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
