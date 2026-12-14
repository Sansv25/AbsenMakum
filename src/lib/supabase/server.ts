import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { withNeonAuthAndData } from '@/lib/neon/data-client';
import { getNeonAuth, getServerNeonJwt, getServerNeonSession } from '@/lib/auth/server';
import {
  createSignedEvidenceUrl,
  deleteEvidenceFilesFromNeon,
  findExistingEvidencePathsInNeon,
  sanitizeEvidencePath,
  saveEvidenceFileToNeon,
} from '@/lib/media/evidence-store';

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
    createEvidenceStorage: (fallbackBucket) => {
      type LegacyBucket = {
        createSignedUrl?: (
          path: string,
          expiresIn: number
        ) => Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
        createSignedUrls?: (
          paths: string[],
          expiresIn: number
        ) => Promise<{
          data: Array<{ path: string; signedUrl: string | null; error: string | null }> | null;
          error: { message: string } | null;
        }>;
        remove?: (paths: string[]) => Promise<unknown>;
      };
      const legacy = fallbackBucket as LegacyBucket;

      return {
        async upload(path, fileBody, fileOptions) {
          try {
            const { user } = await getServerNeonSession();
            if (!user) {
              return { data: null, error: { message: 'Unauthorized' } };
            }
            let bytes: Uint8Array;
            if (fileBody instanceof Blob) {
              bytes = new Uint8Array(await fileBody.arrayBuffer());
            } else if (ArrayBuffer.isView(fileBody)) {
              bytes = new Uint8Array(
                fileBody.buffer,
                fileBody.byteOffset,
                fileBody.byteLength
              );
            } else {
              bytes = new Uint8Array(fileBody);
            }
            const saved = await saveEvidenceFileToNeon({
              path,
              userId: user.id,
              contentType: fileOptions?.contentType || 'image/jpeg',
              bytes,
            });
            return {
              data: {
                path: saved.path,
                id: saved.path,
                fullPath: `evidence/${saved.path}`,
              },
              error: null,
            };
          } catch (err) {
            return {
              data: null,
              error: {
                message: err instanceof Error ? err.message : 'Gagal menyimpan media.',
              },
            };
          }
        },
        async createSignedUrl(path, expiresIn) {
          try {
            const cleanPath = sanitizeEvidencePath(path);
            if (!cleanPath) {
              return { data: null, error: { message: 'Path tidak valid.' } };
            }
            const existing = await findExistingEvidencePathsInNeon([cleanPath]);
            if (existing.has(cleanPath)) {
              const signedUrl = await createSignedEvidenceUrl(cleanPath, expiresIn);
              return { data: { signedUrl }, error: null };
            }
            if (legacy.createSignedUrl) {
              return await legacy.createSignedUrl(path, expiresIn);
            }
            return { data: null, error: { message: 'Media tidak ditemukan.' } };
          } catch (err) {
            return {
              data: null,
              error: {
                message: err instanceof Error ? err.message : 'Gagal membuat signed URL.',
              },
            };
          }
        },
        async createSignedUrls(paths, expiresIn) {
          try {
            if (!paths || paths.length === 0) {
              return { data: [], error: null };
            }
            const existing = await findExistingEvidencePathsInNeon(paths);
            const missingPaths = paths.filter((p) => {
              const clean = sanitizeEvidencePath(p);
              return !clean || !existing.has(clean);
            });

            const legacyMap = new Map<string, string | null>();
            if (missingPaths.length > 0 && legacy.createSignedUrls) {
              const legacyRes = await legacy.createSignedUrls(missingPaths, expiresIn).catch(() => null);
              for (const item of legacyRes?.data || []) {
                if (item?.path) {
                  legacyMap.set(item.path, item.signedUrl || null);
                }
              }
            }

            const results = await Promise.all(
              paths.map(async (path) => {
                const clean = sanitizeEvidencePath(path);
                if (clean && existing.has(clean)) {
                  const signedUrl = await createSignedEvidenceUrl(clean, expiresIn);
                  return { path, signedUrl, error: null };
                }
                const legacyUrl = legacyMap.get(path) || null;
                return {
                  path,
                  signedUrl: legacyUrl,
                  error: legacyUrl ? null : 'Object not found',
                };
              })
            );

            return { data: results, error: null };
          } catch (err) {
            return {
              data: null,
              error: {
                message: err instanceof Error ? err.message : 'Gagal membuat signed URLs.',
              },
            };
          }
        },
        async remove(paths) {
          try {
            await deleteEvidenceFilesFromNeon(paths);
            if (legacy.remove) {
              await legacy.remove(paths).catch(() => {});
            }
            return {
              data: paths.map((name) => ({ name })),
              error: null,
            };
          } catch (err) {
            return {
              data: null,
              error: {
                message: err instanceof Error ? err.message : 'Gagal menghapus media.',
              },
            };
          }
        },
      };
    },
  });
}
