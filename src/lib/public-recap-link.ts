function getSigningSecret(): string {
  const candidates = [
    process.env.CRON_SECRET,
    process.env.NEON_AUTH_COOKIE_SECRET,
    process.env.DATABASE_URL,
    'icnt-public-daily-recap-signing-key-2026',
  ];
  for (const val of candidates) {
    if (val && val.trim()) return val.trim();
  }
  return 'icnt-public-daily-recap-signing-key-2026';
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function computeHmacSignature(payload: string): Promise<string> {
  const secret = getSigningSecret();
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return toBase64Url(new Uint8Array(sigBuf));
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function createSignedDailyRecapPdfUrl(
  workDate: string,
  baseUrl: string,
  ttlDays = 3
): Promise<string> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const expMs = Date.now() + ttlDays * 24 * 60 * 60 * 1000;
  const sig = await computeHmacSignature(`daily-pdf:${workDate}:${expMs}`);
  return `${cleanBase}/api/public/daily-recap-pdf?d=${encodeURIComponent(workDate)}&exp=${expMs}&sig=${encodeURIComponent(sig)}`;
}

export async function verifyDailyRecapToken(
  workDate: string,
  expStr: string,
  sig: string
): Promise<{ valid: boolean; reason?: 'invalid' | 'expired' }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate) || !/^\d+$/.test(expStr) || !sig) {
    return { valid: false, reason: 'invalid' };
  }

  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || Date.now() > expMs) {
    return { valid: false, reason: 'expired' };
  }

  const expected = await computeHmacSignature(`daily-pdf:${workDate}:${expMs}`);
  if (!constantTimeEquals(expected, sig)) {
    return { valid: false, reason: 'invalid' };
  }

  return { valid: true };
}
