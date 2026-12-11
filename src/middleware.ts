import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getSafeRedirectPath } from '@/lib/url';

const SUPABASE_MIDDLEWARE_TIMEOUT_MS = 7000;

function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, SUPABASE_MIDDLEWARE_TIMEOUT_MS);

  const upstreamSignal = init?.signal;
  if (upstreamSignal) {
    if (upstreamSignal.aborted) {
      controller.abort();
    } else {
      upstreamSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  return fetch(input, {
    ...init,
    signal: controller.signal,
  })
    .catch((err: unknown) => {
      if (timedOut) {
        // Kembalikan HTTP 408 (bukan reject/5xx) agar @supabase/auth-js retryable() TIDAK mengulang loop 30 detik
        return new Response(JSON.stringify({ message: 'Auth check timeout', code: 'middleware_timeout' }), {
          status: 408,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw err;
    })
    .finally(() => clearTimeout(timeoutId));
}

function readLocalCookieUser(request: NextRequest): { id: string } | null {
  try {
    const authCookies = request.cookies
      .getAll()
      .filter((c) => c.name.startsWith('sb-') && c.name.includes('-auth-token'))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    if (authCookies.length === 0) return null;

    // Gabungkan cookie tunggal maupun chunked (.0, .1, ...)
    const baseCookie = authCookies.find((c) => c.name.endsWith('-auth-token'));
    const raw = baseCookie ? baseCookie.value : authCookies.map((c) => c.value).join('');
    if (!raw) return null;

    let jsonStr = raw;
    if (raw.startsWith('base64-')) {
      const b64 = raw.slice(7).replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
      jsonStr = new TextDecoder().decode(bytes);
    } else {
      try {
        jsonStr = decodeURIComponent(raw);
      } catch {
        jsonStr = raw;
      }
    }

    const parsed = JSON.parse(jsonStr) as {
      access_token?: string;
      user?: { id?: string };
    };
    if (parsed?.user?.id) {
      return { id: parsed.user.id };
    }
    if (parsed?.access_token) {
      return { id: 'cookie-session' };
    }
    return null;
  } catch {
    return null;
  }
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Endpoint cron dan route publik non-login tidak perlu roundtrip cek sesi Supabase di Edge
  const passthroughPaths = [
    '/api/cron',
    '/auth/callback',
    '/auth/approve',
    '/verify-otp',
    '/pending-approval',
    '/privacy',
    '/terms',
  ];
  if (passthroughPaths.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next({ request });
  }

  const isAuthEntryPage = pathname === '/login' || pathname === '/register';

  // Fast-path 0ms: jika belum ada cookie sesi Supabase sama sekali, tidak perlu memanggil server Supabase
  const hasAuthCookie = request.cookies
    .getAll()
    .some((c) => c.name.startsWith('sb-') && c.name.includes('-auth-token'));

  if (!hasAuthCookie) {
    if (isAuthEntryPage) {
      return NextResponse.next({ request });
    }
    const originalTarget = pathname + (request.nextUrl.search || '');
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    if (pathname !== '/') {
      url.searchParams.set('redirect_to', originalTarget);
    }
    return NextResponse.redirect(url);
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: {
        fetch: fetchWithTimeout,
      },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  let user: { id: string } | null = null;
  try {
    const authPromise = supabase.auth.getUser().then((res) => ({ kind: 'auth' as const, res }));
    const deadlinePromise = new Promise<{ kind: 'timeout' }>((resolve) =>
      setTimeout(() => resolve({ kind: 'timeout' }), SUPABASE_MIDDLEWARE_TIMEOUT_MS + 500)
    );
    const outcome = await Promise.race([authPromise, deadlinePromise]);

    if (outcome.kind === 'timeout') {
      user = readLocalCookieUser(request);
    } else {
      const { data, error } = outcome.res;
      if (!error && data.user) {
        user = data.user;
      } else if (error && (error.status === 408 || !error.status || error.status >= 500)) {
        // Hanya fallback lokal saat timeout (408) atau gangguan server Supabase (5xx), JANGAN memanggil getSession() lagi
        user = readLocalCookieUser(request);
      }
    }
  } catch {
    user = readLocalCookieUser(request);
  }

  // Jika belum login dan mengakses halaman yang dilindungi
  if (!user && !isAuthEntryPage) {
    const originalTarget = pathname + (request.nextUrl.search || '');
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    if (pathname !== '/') {
      url.searchParams.set('redirect_to', originalTarget);
    }
    return NextResponse.redirect(url);
  }

  // Jika sudah login dan mencoba mengakses halaman login/register
  if (user && isAuthEntryPage) {
    const redirectTo = getSafeRedirectPath(request.nextUrl.searchParams.get('redirect_to'), '/');
    const targetUrl = new URL(redirectTo, request.url);
    const url = request.nextUrl.clone();
    url.pathname = targetUrl.pathname;
    url.search = targetUrl.search;
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|manifest\\.webmanifest|robots\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
