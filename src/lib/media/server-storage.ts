import {
  base64ToBytes,
  createSignedEvidenceUrl,
  deleteEvidenceFilesFromNeon,
  findExistingEvidencePathsInNeon,
  getEvidenceFileFromNeon,
  sanitizeEvidencePath,
  saveEvidenceFileToNeon,
  toStoredMediaPath,
  type SupportedMediaBucket,
} from '@/lib/media/evidence-store';
import type { EvidenceBucketHandlers } from '@/lib/neon/data-client';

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
  download?: (
    path: string
  ) => Promise<{ data: Blob | null; error: { message: string } | null }>;
  remove?: (paths: string[]) => Promise<unknown>;
};

export function createServerMediaBucketHandlers(
  fallbackBucket: Record<string, unknown> | null | undefined,
  bucket: SupportedMediaBucket,
  getUploadUserId?: () => Promise<string | null>
): EvidenceBucketHandlers {
  const legacy = (fallbackBucket || {}) as LegacyBucket;

  return {
    async upload(path, fileBody, fileOptions) {
      try {
        const cleanPath = sanitizeEvidencePath(path);
        if (!cleanPath) {
          return { data: null, error: { message: 'Path tidak valid.' } };
        }
        const userId = getUploadUserId ? await getUploadUserId() : null;
        if (!userId) {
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
        const storedPath = toStoredMediaPath(bucket, cleanPath);
        await saveEvidenceFileToNeon({
          path: storedPath,
          userId,
          contentType: fileOptions?.contentType || 'image/jpeg',
          bytes,
        });
        return {
          data: {
            path: cleanPath,
            id: storedPath,
            fullPath: `${bucket}/${cleanPath}`,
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
        const storedPath = toStoredMediaPath(bucket, cleanPath);
        const existing = await findExistingEvidencePathsInNeon([storedPath]);
        if (existing.has(storedPath)) {
          const signedUrl = await createSignedEvidenceUrl(cleanPath, expiresIn, { bucket });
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
        const storedPairs = paths.map((p) => {
          const clean = sanitizeEvidencePath(p);
          return {
            raw: p,
            clean,
            stored: clean ? toStoredMediaPath(bucket, clean) : null,
          };
        });
        const existing = await findExistingEvidencePathsInNeon(
          storedPairs.map((x) => x.stored).filter((x): x is string => Boolean(x))
        );

        const missingRawPaths = storedPairs
          .filter((x) => !x.stored || !existing.has(x.stored))
          .map((x) => x.raw);

        const legacyMap = new Map<string, string | null>();
        if (missingRawPaths.length > 0 && legacy.createSignedUrls) {
          const legacyRes = await legacy
            .createSignedUrls(missingRawPaths, expiresIn)
            .catch(() => null);
          for (const item of legacyRes?.data || []) {
            if (item?.path) {
              legacyMap.set(item.path, item.signedUrl || null);
            }
          }
        }

        const results = await Promise.all(
          storedPairs.map(async (item) => {
            if (item.clean && item.stored && existing.has(item.stored)) {
              const signedUrl = await createSignedEvidenceUrl(item.clean, expiresIn, { bucket });
              return { path: item.raw, signedUrl, error: null };
            }
            const legacyUrl = legacyMap.get(item.raw) || null;
            return {
              path: item.raw,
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

    async download(path) {
      try {
        const cleanPath = sanitizeEvidencePath(path);
        if (!cleanPath) {
          return { data: null, error: { message: 'Path tidak valid.' } };
        }
        const storedPath = toStoredMediaPath(bucket, cleanPath);
        const file = await getEvidenceFileFromNeon(storedPath);
        if (file) {
          const bytes = base64ToBytes(file.data_base64);
          return {
            data: new Blob([bytes.buffer as ArrayBuffer], {
              type: file.content_type || 'image/jpeg',
            }),
            error: null,
          };
        }
        if (legacy.download) {
          return await legacy.download(path);
        }
        return { data: null, error: { message: 'Media tidak ditemukan.' } };
      } catch (err) {
        return {
          data: null,
          error: {
            message: err instanceof Error ? err.message : 'Gagal mengunduh media.',
          },
        };
      }
    },

    async remove(paths) {
      try {
        const storedPaths = paths
          .map((p) => {
            const clean = sanitizeEvidencePath(p);
            return clean ? toStoredMediaPath(bucket, clean) : null;
          })
          .filter((p): p is string => Boolean(p));

        await deleteEvidenceFilesFromNeon(storedPaths);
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
}
