import { NextResponse, type NextRequest } from 'next/server';
import { getNeonAuth } from '@/lib/auth/server';
import { getSafeRedirectPath } from '@/lib/url';

const PUBLIC_ROUTES = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-otp',
  '/auth/callback',
  '/pending-approval',
  '/auth/approve',
  '/privacy',
  '/terms',
  '/api/cron',
  '/api/fonnte/webhook',
  '/api/public',
  '/api/schedule/reminders/bot-vcard',
  '/upload-foto',
];

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Endpoint cron, webhook Fonnte, vCard bot, file HTML verifikasi statis, dan proxy auth tidak perlu diproses ulang oleh auth middleware
  if (
    pathname === '/favicon.ico' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname.startsWith('/icons/') ||
    pathname.endsWith('.html') ||
    pathname.startsWith('/api/cron') ||
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/api/media') ||
    pathname.startsWith('/api/fonnte/webhook') ||
    pathname.startsWith('/api/public') ||
    pathname.startsWith('/api/schedule/reminders/bot-vcard') ||
    pathname.startsWith('/upload-foto') ||
    pathname === '/api/ticketing/bot-gate' ||
    (pathname.startsWith('/api/ticketing/') && pathname.endsWith('/notify-wa'))
  ) {
    return NextResponse.next({ request });
  }

  const neonAuth = getNeonAuth();

  // Jika user sudah login dan membuka /login atau /register, arahkan ke dashboard/redirect_to
  if ((pathname === '/login' || pathname === '/register') && !request.nextUrl.searchParams.has('neon_auth_session_verifier')) {
    try {
      const { data } = await neonAuth.getSession();
      if (data?.session && data?.user) {
        const redirectTo = getSafeRedirectPath(request.nextUrl.searchParams.get('redirect_to'), '/');
        const targetUrl = new URL(redirectTo, request.url);
        const url = request.nextUrl.clone();
        url.pathname = targetUrl.pathname;
        url.search = targetUrl.search;
        return NextResponse.redirect(url);
      }
    } catch {
      // Lanjutkan ke middleware standar bila gagal cek sesi
    }
  }

  const authMiddleware = neonAuth.middleware({
    loginUrl: '/login',
    publicRoutes: PUBLIC_ROUTES,
  });

  const response = await authMiddleware(request);

  // Jika middleware me-redirect ke /login dari halaman terproteksi, sertakan redirect_to
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location');
    if (location) {
      try {
        const locUrl = new URL(location, request.url);
        if (
          locUrl.pathname === '/login' &&
          pathname !== '/' &&
          !locUrl.searchParams.has('redirect_to') &&
          !request.nextUrl.searchParams.has('neon_auth_session_verifier')
        ) {
          const originalTarget = pathname + (request.nextUrl.search || '');
          locUrl.searchParams.set('redirect_to', originalTarget);
          const redirectResp = NextResponse.redirect(locUrl);
          response.headers.getSetCookie?.().forEach((cookie) => {
            redirectResp.headers.append('Set-Cookie', cookie);
          });
          return redirectResp;
        }
      } catch {
        // Biarkan redirect asli bila URL gagal diparse
      }
    }
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|manifest\\.webmanifest|sw\\.js|icons/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|html)$).*)',
  ],
};
