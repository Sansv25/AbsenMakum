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
      const res = await authClient.token().catch(() => null);
      let token = res?.data?.token ?? null;

      if (!token) {
        const sessionRes = await authClient.getSession().catch(() => null);
        if (sessionRes?.data?.session) {
          // Sesi masih aktif: coba ambil ulang token terautentikasi tanpa fallback ke anonymous
          const retryRes = await authClient.token().catch(() => null);
          token = retryRes?.data?.token ?? null;
        }
      }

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
        const sessionRes = await authClient.getSession().catch(() => null);
        if (sessionRes?.data?.session) {
          const retryRes = await authClient.token().catch(() => null);
          if (retryRes?.data?.token) {
            return retryRes.data.token;
          }
          return null;
        }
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
    createEvidenceStorage: (_fallbackBucket, bucket) => {
      const buildMediaUrl = (path: string) =>
        bucket === 'ticket-images'
          ? `/api/media?p=${encodeURIComponent(path)}&b=ticket-images`
          : `/api/media?p=${encodeURIComponent(path)}`;

      return {
        async upload(path, fileBody, fileOptions) {
          try {
            const formData = new FormData();
            const blob =
              fileBody instanceof Blob
                ? fileBody
                : new Blob([fileBody as BlobPart], {
                    type: fileOptions?.contentType || 'image/jpeg',
                  });
            formData.append('file', blob, 'evidence.jpg');
            formData.append('path', path);
            formData.append('bucket', bucket);
            if (fileOptions?.contentType) {
              formData.append('contentType', fileOptions.contentType);
            }

            const res = await fetch('/api/media/upload', {
              method: 'POST',
              body: formData,
              credentials: 'same-origin',
            });
            const json = (await res.json().catch(() => ({}))) as {
              path?: string;
              error?: string;
            };
            if (!res.ok || !json.path) {
              return {
                data: null,
                error: { message: json.error || `Upload gagal (${res.status}).` },
              };
            }
            return {
              data: {
                path: json.path,
                id: json.path,
                fullPath: `${bucket}/${json.path}`,
              },
              error: null,
            };
          } catch (err) {
            return {
              data: null,
              error: {
                message: err instanceof Error ? err.message : 'Gagal mengunggah foto ke server.',
              },
            };
          }
        },
        async createSignedUrl(path) {
          return {
            data: { signedUrl: buildMediaUrl(path) },
            error: null,
          };
        },
        async createSignedUrls(paths) {
          return {
            data: paths.map((path) => ({
              path,
              signedUrl: buildMediaUrl(path),
              error: null,
            })),
            error: null,
          };
        },
        async download(path) {
          try {
            const res = await fetch(buildMediaUrl(path), { credentials: 'same-origin' });
            if (!res.ok) {
              return { data: null, error: { message: `Unduh gagal (${res.status}).` } };
            }
            return { data: await res.blob(), error: null };
          } catch (err) {
            return {
              data: null,
              error: {
                message: err instanceof Error ? err.message : 'Gagal mengunduh file media.',
              },
            };
          }
        },
        async remove(paths) {
          try {
            const res = await fetch('/api/media', {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ paths, bucket }),
              credentials: 'same-origin',
            });
            if (!res.ok) {
              const json = (await res.json().catch(() => ({}))) as { error?: string };
              return {
                data: null,
                error: { message: json.error || `Gagal menghapus foto (${res.status}).` },
              };
            }
            return {
              data: paths.map((name) => ({ name })),
              error: null,
            };
          } catch (err) {
            return {
              data: null,
              error: {
                message: err instanceof Error ? err.message : 'Gagal menghapus foto.',
              },
            };
          }
        },
      };
    },
  });
}
