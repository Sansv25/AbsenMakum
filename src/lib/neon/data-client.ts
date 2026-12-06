import { fetchWithToken, NeonPostgrestClient } from '@neon/postgrest-js';
import type { SupabaseClient } from '@supabase/supabase-js';

// RPC berikut tetap diarahkan ke Supabase (butuh akses anon saat register & membaca auth.users)
const SUPABASE_ONLY_RPCS = new Set(['check_email_registered']);

export function createNeonDataClient(
  authClient: Pick<SupabaseClient, 'auth'>,
  accessTokenOverride?: string | null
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
        fetch: fetchWithToken(async () => {
          if (accessTokenOverride) return accessTokenOverride;
          const { data, error } = await authClient.auth.getSession();
          if (error) return null;
          return data.session?.access_token ?? null;
        }),
      },
    },
  });
}

export function withNeonDataApi<T extends SupabaseClient>(
  client: T,
  accessTokenOverride?: string | null
): T {
  const dataClient = createNeonDataClient(client, accessTokenOverride);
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
        ) => {
          if (SUPABASE_ONLY_RPCS.has(fn)) {
            return target.rpc(fn, params, options);
          }
          return dataClient.rpc(fn, params, options);
        };
      }
      return Reflect.get(target, property, target);
    },
  });
}
