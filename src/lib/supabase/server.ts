import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { withNeonAuthAndData } from '@/lib/neon/data-client';
import { getNeonAuth, getServerNeonJwt, getServerNeonSession } from '@/lib/auth/server';
import { createServerMediaBucketHandlers } from '@/lib/media/server-storage';

export async function createClient() {
  const cookieStore = await cookies();

  const client = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Server Component — cookie cannot be set; handled by middleware
          }
        },
      },
    }
  );

  let jwtPromise: Promise<string | null> | null = null;
  const getToken = () => {
    if (!jwtPromise) {
      jwtPromise = getServerNeonJwt().then((token) => {
        if (!token) jwtPromise = null;
        return token;
      });
    }
    return jwtPromise;
  };

  return withNeonAuthAndData(client, {
    getAccessToken: getToken,
    authFacade: {
      async getUser() {
        try {
          const { user } = await getServerNeonSession();
          return {
            data: { user: user as Record<string, unknown> | null },
            error: null,
          };
        } catch (err) {
          return {
            data: { user: null },
            error: { message: err instanceof Error ? err.message : 'Gagal membaca sesi Neon Auth' },
          };
        }
      },
      async getSession() {
        try {
          const { session, user } = await getServerNeonSession();
          if (!session || !user) {
            return { data: { session: null }, error: null };
          }
          const accessToken = await getToken();
          return {
            data: {
              session: {
                ...session,
                access_token: accessToken,
                user,
              } as Record<string, unknown>,
            },
            error: null,
          };
        } catch (err) {
          return {
            data: { session: null },
            error: { message: err instanceof Error ? err.message : 'Gagal membaca sesi Neon Auth' },
          };
        }
      },
      async signOut() {
        try {
          await getNeonAuth().signOut();
          return { error: null };
        } catch (err) {
          return {
            error: { message: err instanceof Error ? err.message : 'Gagal keluar' },
          };
        }
      },
    },
    createEvidenceStorage: (fallbackBucket, bucket) =>
      createServerMediaBucketHandlers(fallbackBucket, bucket, async () => {
        const { user } = await getServerNeonSession();
        return user?.id ?? null;
      }),
  });
}
