import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { withNeonDataApi } from '@/lib/neon/data-client';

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

  return withNeonDataApi(client);
}
