type CreateAuthClientFn = typeof import('@neon/auth/next')['createAuthClient'];
type NeonBrowserAuthClient = ReturnType<CreateAuthClientFn>;

let clientPromise: Promise<NeonBrowserAuthClient> | null = null;

export async function getAuthClient(): Promise<NeonBrowserAuthClient> {
  if (!clientPromise) {
    clientPromise = import('@neon/auth/next').then((mod) => mod.createAuthClient());
  }
  return clientPromise;
}

export interface CompatibleClientUser {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
  image?: string | null;
  role?: string | null;
  user_metadata: {
    full_name?: string;
    name?: string;
    avatar_url?: string | null;
  };
}

export function normalizeClientNeonUser(
  rawUser: {
    id: string;
    email: string;
    emailVerified?: boolean;
    name?: string | null;
    image?: string | null;
    role?: string | null;
  } | null | undefined
): CompatibleClientUser | null {
  if (!rawUser?.id || !rawUser?.email) return null;
  return {
    id: rawUser.id,
    email: rawUser.email,
    emailVerified: Boolean(rawUser.emailVerified),
    name: rawUser.name || '',
    image: rawUser.image ?? null,
    role: rawUser.role ?? null,
    user_metadata: {
      full_name: rawUser.name || undefined,
      name: rawUser.name || undefined,
      avatar_url: rawUser.image ?? null,
    },
  };
}
