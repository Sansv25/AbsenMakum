import { createNeonAuth, type NeonAuth } from '@neon/auth/next/server';

let cachedAuth: NeonAuth | null = null;

export function getNeonAuth(): NeonAuth {
  if (cachedAuth) return cachedAuth;

  const baseUrl = process.env.NEON_AUTH_BASE_URL;
  const secret = process.env.NEON_AUTH_COOKIE_SECRET;

  if (!baseUrl) {
    throw new Error('NEON_AUTH_BASE_URL belum dikonfigurasi.');
  }
  if (!secret || secret.length < 32) {
    throw new Error('NEON_AUTH_COOKIE_SECRET belum dikonfigurasi (minimal 32 karakter).');
  }

  cachedAuth = createNeonAuth({
    baseUrl,
    cookies: {
      secret,
      sessionDataTtl: 300,
    },
  });

  return cachedAuth;
}

export const auth = {
  handler: () => {
    const getHandler = () => getNeonAuth().handler();
    return {
      GET: (req: Request, ctx: { params: Promise<{ path: string[] }> }) =>
        getHandler().GET(req, ctx),
      POST: (req: Request, ctx: { params: Promise<{ path: string[] }> }) =>
        getHandler().POST(req, ctx),
      PUT: (req: Request, ctx: { params: Promise<{ path: string[] }> }) =>
        getHandler().PUT(req, ctx),
      DELETE: (req: Request, ctx: { params: Promise<{ path: string[] }> }) =>
        getHandler().DELETE(req, ctx),
      PATCH: (req: Request, ctx: { params: Promise<{ path: string[] }> }) =>
        getHandler().PATCH(req, ctx),
    };
  },
};

export interface CompatibleAuthUser {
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

export function normalizeNeonUser(
  rawUser: {
    id: string;
    email: string;
    emailVerified?: boolean;
    name?: string | null;
    image?: string | null;
    role?: string | null;
  } | null | undefined
): CompatibleAuthUser | null {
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function getServerNeonSession() {
  const neonAuth = getNeonAuth();
  let res = await neonAuth.getSession();

  if (res?.error) {
    await sleep(150);
    res = await neonAuth.getSession();
  }

  if (res?.error) {
    throw new Error(res.error.message || 'Gagal membaca sesi Neon Auth');
  }

  const data = res?.data;
  if (!data?.session || !data?.user) {
    return { session: null, user: null };
  }
  return {
    session: data.session,
    user: normalizeNeonUser(data.user),
  };
}

export async function getServerNeonJwt(): Promise<string | null> {
  try {
    const neonAuth = getNeonAuth();
    let res = await neonAuth.token();
    if (res?.data?.token) {
      return res.data.token;
    }

    // Pastikan apakah user sebenarnya punya sesi aktif; JANGAN pernah fallback ke token anonymous saat user sudah login
    let hasActiveSession = false;
    try {
      const sessionRes = await neonAuth.getSession();
      hasActiveSession = Boolean(sessionRes?.data?.session && sessionRes?.data?.user);
    } catch {
      // Jika getSession gagal sementara, anggap berpotensi punya sesi dan coba retry token dulu
      hasActiveSession = true;
    }

    if (res?.error || hasActiveSession) {
      await sleep(150);
      res = await neonAuth.token();
      if (res?.data?.token) {
        return res.data.token;
      }
      // Saat user sedang login / terjadi error token sementara, kembalikan null agar cache token direset & error DB tertangkap
      return null;
    }

    const anonRes = await neonAuth.getAnonymousToken();
    return anonRes?.data?.token ?? null;
  } catch {
    return null;
  }
}
