import { createBrowserClient } from '@supabase/ssr';
import { withNeonAuthAndData } from '@/lib/neon/data-client';
import { getAuthClient, normalizeClientNeonUser } from '@/lib/auth/client';

let cachedBrowserJwt: { token: string; expMs: number } | null = null;
let inflightJwtPromise: Promise<string | null> | null = null;

function parseJwtExpMs(token: string): number {
  try {
    const payloadPart = token.split('.')[1];
    if (!payloadPart) return 0;
    const json = JSON.parse(atob(payloadPart.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof json.exp === 'number' ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export function clearBrowserNeonJwtCache() {
  cachedBrowserJwt = null;
  inflightJwtPromise = null;
}

async function getBrowserNeonJwt(): Promise<string | null> {
  const now = Date.now();
  if (cachedBrowserJwt && cachedBrowserJwt.expMs - 30_000 > now) {
    return cachedBrowserJwt.token;
  }
  if (inflightJwtPromise) {
    return inflightJwtPromise;
  }

  inflightJwtPromise = (async () => {
    try {
      const authClient = await getAuthClient();
      const res = await authClient.token();
      const token = res?.data?.token ?? null;
      if (token) {
        const expMs = parseJwtExpMs(token) || Date.now() + 10 * 60_000;
        cachedBrowserJwt = { token, expMs };
        return token;
      }
      cachedBrowserJwt = null;
      const anonRes = await authClient.getAnonymousToken().catch(() => null);
      return anonRes?.data?.token ?? null;
    } catch {
      cachedBrowserJwt = null;
      try {
        const authClient = await getAuthClient();
        const anonRes = await authClient.getAnonymousToken();
        return anonRes?.data?.token ?? null;
      } catch {
        return null;
      }
    } finally {
      inflightJwtPromise = null;
    }
  })();

  return inflightJwtPromise;
}

export function createClient() {
  const client = createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );

  return withNeonAuthAndData(client, {
    getAccessToken: getBrowserNeonJwt,
    authFacade: {
      async getUser() {
        try {
          const authClient = await getAuthClient();
          const res = await authClient.getSession();
          const user = normalizeClientNeonUser(
            res?.data?.user as Parameters<typeof normalizeClientNeonUser>[0]
          );
          return {
            data: { user: user as Record<string, unknown> | null },
            error: res?.error ? { message: res.error.message || 'Gagal membaca sesi' } : null,
          };
        } catch (err) {
          return {
            data: { user: null },
            error: { message: err instanceof Error ? err.message : 'Gagal membaca sesi' },
          };
        }
      },
      async getSession() {
        try {
          const authClient = await getAuthClient();
          const res = await authClient.getSession();
          const data = res?.data;
          if (!data?.session || !data?.user) {
            return { data: { session: null }, error: null };
          }
          const token = await getBrowserNeonJwt();
          const user = normalizeClientNeonUser(
            data.user as Parameters<typeof normalizeClientNeonUser>[0]
          );
          return {
            data: {
              session: {
                ...data.session,
                access_token: token,
                user,
              } as Record<string, unknown>,
            },
            error: null,
          };
        } catch (err) {
          return {
            data: { session: null },
            error: { message: err instanceof Error ? err.message : 'Gagal membaca sesi' },
          };
        }
      },
      async signOut() {
        try {
          clearBrowserNeonJwtCache();
          const authClient = await getAuthClient();
          await authClient.signOut();
          return { error: null };
        } catch (err) {
          return {
            error: { message: err instanceof Error ? err.message : 'Gagal keluar' },
          };
        }
      },
    },
  });
}
