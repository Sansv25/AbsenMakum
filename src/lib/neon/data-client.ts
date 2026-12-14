import { fetchWithToken, NeonPostgrestClient } from '@neon/postgrest-js';
import type { SupabaseClient } from '@supabase/supabase-js';

export type NeonTokenProvider = () => Promise<string | null>;

export interface NeonAuthFacade {
  getUser: () => Promise<{
    data: { user: Record<string, unknown> | null };
    error: { message: string } | null;
  }>;
  getSession: () => Promise<{
    data: { session: Record<string, unknown> | null };
    error: { message: string } | null;
  }>;
  signOut: () => Promise<{ error: { message: string } | null }>;
}

const DEFAULT_NEON_DATA_API_URL =
  'https://ep-weathered-field-binuscti.apirest.c-5.ap-southeast-1.aws.neon.tech/neondb/rest/v1';

function resolveNeonDataApiUrl(): string {
  const fromPublicEnv = process.env.NEXT_PUBLIC_NEON_DATA_API_URL;
  if (fromPublicEnv) {
    return fromPublicEnv;
  }

  // Fallback ke runtime env server bila build env Cloudflare CI belum diset
  if (typeof process !== 'undefined' && process.env) {
    const runtimeKey = ['NEON', 'DATA', 'API', 'URL'].join('_');
    const fromRuntime = process.env[runtimeKey];
    if (fromRuntime) {
      return fromRuntime;
    }
  }

  return DEFAULT_NEON_DATA_API_URL;
}

export function createNeonDataClient(
  getAccessToken: NeonTokenProvider
): NeonPostgrestClient | null {
  const dataApiUrl = resolveNeonDataApiUrl();
  if (!dataApiUrl) {
    return null;
  }

  return new NeonPostgrestClient({
    dataApiUrl,
    options: {
      db: { schema: 'public' },
      global: {
        fetch: fetchWithToken(getAccessToken),
      },
    },
  });
}

export type ManagedMediaBucket = 'evidence' | 'ticket-images';

export interface EvidenceBucketHandlers {
  upload(
    path: string,
    fileBody: Blob | ArrayBuffer | ArrayBufferView | File,
    fileOptions?: { contentType?: string; upsert?: boolean }
  ): Promise<{
    data: { path: string; id?: string; fullPath?: string } | null;
    error: { message: string } | null;
  }>;
  createSignedUrl(
    path: string,
    expiresIn: number
  ): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
  createSignedUrls(
    paths: string[],
    expiresIn: number
  ): Promise<{
    data: Array<{ path: string; signedUrl: string | null; error: string | null }> | null;
    error: { message: string } | null;
  }>;
  download?: (
    path: string
  ) => Promise<{ data: Blob | null; error: { message: string } | null }>;
  remove(
    paths: string[]
  ): Promise<{ data: Array<{ name: string }> | null; error: { message: string } | null }>;
}

export function createStorageFacadeProxy<S extends object>(
  fallbackStorage: S,
  createHandlers: (
    bucketStorage: Record<string, unknown>,
    bucket: ManagedMediaBucket
  ) => EvidenceBucketHandlers
): S {
  const storageObj = fallbackStorage as S & {
    from: (bucket: string) => Record<string, unknown>;
  };

  return new Proxy(storageObj, {
    get(target, property) {
      if (property === 'from') {
        return (bucket: string) => {
          const originalBucket = target.from(bucket);
          if (bucket !== 'evidence' && bucket !== 'ticket-images') {
            return originalBucket;
          }

          const handlers = createHandlers(originalBucket, bucket);
          return new Proxy(originalBucket, {
            get(bucketTarget, method) {
              if (method === 'upload') return handlers.upload;
              if (method === 'createSignedUrl') return handlers.createSignedUrl;
              if (method === 'createSignedUrls') return handlers.createSignedUrls;
              if (method === 'download' && handlers.download) return handlers.download;
              if (method === 'remove') return handlers.remove;
              return Reflect.get(bucketTarget, method, bucketTarget);
            },
          });
        };
      }
      return Reflect.get(target, property, target);
    },
  });
}

export function withNeonAuthAndData<T extends SupabaseClient>(
  client: T,
  options: {
    getAccessToken: NeonTokenProvider;
    authFacade: NeonAuthFacade;
    createEvidenceStorage?: (
      fallbackBucket: Record<string, unknown>,
      bucket: ManagedMediaBucket
    ) => EvidenceBucketHandlers;
  }
): T {
  const dataClient = createNeonDataClient(options.getAccessToken);
  const storageFacade = options.createEvidenceStorage
    ? createStorageFacadeProxy(client.storage, options.createEvidenceStorage)
    : null;

  return new Proxy(client, {
    get(target, property) {
      if (property === 'auth') return options.authFacade;
      if (storageFacade && property === 'storage') return storageFacade;
      if (dataClient && property === 'from') return dataClient.from.bind(dataClient);
      if (dataClient && property === 'rpc') {
        return (
          fn: string,
          params?: Record<string, unknown>,
          rpcOptions?: Parameters<SupabaseClient['rpc']>[2]
        ) => dataClient.rpc(fn, params, rpcOptions);
      }
      return Reflect.get(target, property, target);
    },
  });
}

export function withNeonDataApi<T extends SupabaseClient>(
  client: T,
  accessTokenOverride?: string | null,
  createEvidenceStorage?: (
    fallbackBucket: Record<string, unknown>,
    bucket: ManagedMediaBucket
  ) => EvidenceBucketHandlers
): T {
  const dataClient = createNeonDataClient(async () => {
    if (accessTokenOverride) return accessTokenOverride;
    const { data, error } = await client.auth.getSession();
    if (error) return null;
    return data.session?.access_token ?? null;
  });
  if (!dataClient) {
    return client;
  }

  const storageFacade = createEvidenceStorage
    ? createStorageFacadeProxy(client.storage, createEvidenceStorage)
    : null;

  return new Proxy(client, {
    get(target, property) {
      if (storageFacade && property === 'storage') return storageFacade;
      if (property === 'from') return dataClient.from.bind(dataClient);
      if (property === 'rpc') {
        return (
          fn: string,
          params?: Record<string, unknown>,
          options?: Parameters<SupabaseClient['rpc']>[2]
        ) => dataClient.rpc(fn, params, options);
      }
      return Reflect.get(target, property, target);
    },
  });
}
