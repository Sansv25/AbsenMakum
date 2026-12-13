const CLOUDFLARE_APP_URL = 'https://absen-icnt.madesanjaya255.workers.dev';

export function isUsablePublicHost(host: string | null | undefined): host is string {
  return Boolean(
    host &&
      !host.includes('localhost') &&
      !host.includes('127.0.0.1') &&
      !host.endsWith('.vercel.app') &&
      !host.includes('magang-iconnet.online')
  );
}

function sanitizeConfiguredSiteUrl(raw?: string | null): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return isUsablePublicHost(parsed.host) ? parsed.origin : '';
  } catch {
    return '';
  }
}

export const CANONICAL_APP_URL =
  sanitizeConfiguredSiteUrl(process.env.NEXT_PUBLIC_SITE_URL) || CLOUDFLARE_APP_URL;

export function pickSafePublicBaseUrl(rawUrl?: string | null): string {
  return sanitizeConfiguredSiteUrl(rawUrl) || CANONICAL_APP_URL;
}

/**
 * Mengembalikan base URL resmi aplikasi untuk tautan eksternal (QR Code, WhatsApp, dll.).
 * Memastikan link mengarah ke domain Cloudflare aktif (bukan domain Vercel lama atau localhost).
 */
export function getCanonicalAppOrigin(): string {
  if (typeof window !== 'undefined') {
    const { hostname, origin } = window.location;
    const isLanIp = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
    if (isLanIp || isUsablePublicHost(hostname)) {
      return origin;
    }
  }
  return CANONICAL_APP_URL;
}

/**
 * Menentukan base URL publik dari header HTTP request masuk (Route Handler / Server Action)
 * dengan fallback aman ke domain Cloudflare Workers (`CANONICAL_APP_URL`).
 */
export function resolveOriginFromHeaders(
  headerStore: { get(name: string): string | null },
  requestUrl?: string
): string {
  const rawFwdHost = headerStore.get('x-forwarded-host');
  const fwdHost = rawFwdHost ? rawFwdHost.split(',')[0].trim() : null;
  if (isUsablePublicHost(fwdHost)) {
    const proto = (headerStore.get('x-forwarded-proto') || 'https').split(',')[0].trim();
    return `${proto === 'http' ? 'http' : 'https'}://${fwdHost}`;
  }

  const host = headerStore.get('host')?.trim();
  if (isUsablePublicHost(host)) {
    return `https://${host}`;
  }

  const originHeader = headerStore.get('origin')?.trim();
  const safeOriginHeader = sanitizeConfiguredSiteUrl(originHeader);
  if (safeOriginHeader) {
    return safeOriginHeader;
  }

  const safeReqUrl = sanitizeConfiguredSiteUrl(requestUrl);
  if (safeReqUrl) {
    return safeReqUrl;
  }

  return CANONICAL_APP_URL;
}

/**
 * Memvalidasi path redirect internal agar aman dan mencegah open-redirect ke domain luar.
 */
export function getSafeRedirectPath(rawPath?: string | null, fallback = '/'): string {
  if (!rawPath || typeof rawPath !== 'string') return fallback;
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return fallback;
  }
  return trimmed;
}
