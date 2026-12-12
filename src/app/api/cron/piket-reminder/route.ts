import { NextResponse } from 'next/server';
import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createDirectClient, type SupabaseClient } from '@supabase/supabase-js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { withNeonDataApi } from '@/lib/neon/data-client';
import { runPiketWaReminders } from '@/lib/data/piket-reminder';

export const dynamic = 'force-dynamic';

async function verifyNeonBearerJwt(token: string): Promise<{ sub: string; email?: string } | null> {
  const jwksUrl =
    process.env.NEON_AUTH_JWKS_URL ||
    (process.env.NEON_AUTH_BASE_URL
      ? `${process.env.NEON_AUTH_BASE_URL.replace(/\/+$/, '')}/.well-known/jwks.json`
      : null);
  if (!jwksUrl) return null;
  try {
    const jwks = createRemoteJWKSet(new URL(jwksUrl));
    const { payload } = await jwtVerify(token, jwks);
    if (!payload.sub) return null;
    return {
      sub: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
    };
  } catch {
    return null;
  }
}

function resolveBaseUrl(req: Request): string {
  const url = new URL(req.url);
  const rawForwardedHost = req.headers.get('x-forwarded-host');
  const forwardedHost = rawForwardedHost ? rawForwardedHost.split(',')[0].trim() : null;
  if (forwardedHost && !forwardedHost.includes('localhost')) {
    return `https://${forwardedHost}`;
  }
  return process.env.NEXT_PUBLIC_SITE_URL || url.origin;
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const force = searchParams.get('force') === '1' || searchParams.get('force') === 'true';

    const authHeader = req.headers.get('authorization');
    const secret = searchParams.get('secret');
    const cronSecret = process.env.CRON_SECRET;

    const tokenParam = searchParams.get('token');
    let bearerToken: string | null = null;
    if (authHeader?.startsWith('Bearer ')) {
      bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
    } else if (tokenParam) {
      bearerToken = tokenParam.trim();
    }

    const hasCronAuthorization = Boolean(
      cronSecret && (authHeader === `Bearer ${cronSecret}` || secret === cronSecret)
    );

    if (bearerToken && cronSecret && bearerToken === cronSecret) {
      bearerToken = null;
    }

    let supabase: SupabaseClient;
    if (cronSecret && !hasCronAuthorization) {
      let userId: string | null = null;
      let userEmail: string | undefined;

      if (bearerToken) {
        const claims = await verifyNeonBearerJwt(bearerToken);
        if (!claims) {
          return NextResponse.json({ error: 'Unauthorized cron request.' }, { status: 401 });
        }
        userId = claims.sub;
        userEmail = claims.email;
        supabase = withNeonDataApi(
          createDirectClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
            { global: { headers: { Authorization: `Bearer ${bearerToken}` } } }
          ),
          bearerToken
        );
      } else {
        supabase = await createServerClient();
        const {
          data: { user },
          error: authError,
        } = await supabase.auth.getUser();
        if (authError || !user) {
          return NextResponse.json({ error: 'Unauthorized cron request.' }, { status: 401 });
        }
        userId = user.id;
        userEmail = user.email;
      }

      const { data: profile } = await supabase
        .from('profiles')
        .select('role, roles')
        .eq('id', userId)
        .maybeSingle();
      const roles = Array.isArray(profile?.roles) ? profile.roles : [];
      const isOwner = userEmail?.toLowerCase() === 'madesanjaya255@gmail.com' || roles.includes('owner');
      const isAdmin = profile?.role === 'master' || roles.includes('admin');
      if (!isOwner && !isAdmin) {
        return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
      }
    } else if (bearerToken) {
      supabase = withNeonDataApi(
        createDirectClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          { global: { headers: { Authorization: `Bearer ${bearerToken}` } } }
        ),
        bearerToken
      );
    } else if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
      supabase = withNeonDataApi(
        createDirectClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.SUPABASE_SERVICE_ROLE_KEY
        ),
        process.env.SUPABASE_SERVICE_ROLE_KEY
      );
    } else {
      supabase = await createServerClient();
    }

    const result = await runPiketWaReminders(supabase, {
      force,
      baseUrl: resolveBaseUrl(req),
    });

    return NextResponse.json({
      ...result,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error running piket WA reminder cron';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
