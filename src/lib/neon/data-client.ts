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

export function createNeonDataClient(
  getAccessToken: NeonTokenProvider
): NeonPostgrestClient | null {
  const dataApiUrl = process.env.NEXT_PUBLIC_NEON_DATA_API_URL;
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

export function withNeonAuthAndData<T extends SupabaseClient>(
  client: T,
  options: {
    getAccessToken: NeonTokenProvider;
    authFacade: NeonAuthFacade;
  }
): T {
  const dataClient = createNeonDataClient(options.getAccessToken);

  return new Proxy(client, {
    get(target, property) {
      if (property === 'auth') return options.authFacade;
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
  accessTokenOverride?: string | null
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

  return new Proxy(client, {
    get(target, property) {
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
