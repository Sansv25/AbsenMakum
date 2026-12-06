import { createBrowserClient } from '@supabase/ssr';
import { withNeonDataApi } from '@/lib/neon/data-client';

export function createClient() {
  const client = createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );

  return withNeonDataApi(client);
}
