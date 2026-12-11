import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getSafeRedirectPath } from '@/lib/url';

const SUPABASE_MIDDLEWARE_TIMEOUT_MS = 4500;

function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SUPABASE_MIDDLEWARE_TIMEOUT_MS);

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
  }).finally(() => clearTimeout(timeoutId));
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
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user) {
      user = data.user;
    } else if (error && (!error.status || error.status >= 500)) {
      // Fallback ke cookie sesi lokal bila server Supabase mengalami gangguan 5xx sementara
      const { data: sessionData } = await supabase.auth.getSession();
      user = sessionData.session?.user ?? null;
    }
  } catch {
    // Jika Supabase Auth timeout (> 4.5s) / jaringan Edge putus, hindari 504 dengan fallback sesi lokal
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      user = sessionData.session?.user ?? null;
    } catch {
      user = null;
    }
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
