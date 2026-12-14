import { createServerClient } from '@supabase/ssr';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { verifyNeonBearerJwt } from '@/lib/neon/cron-client';
import {
  base64ToBytes,
  createSignedEvidenceUrl,
  deleteEvidenceFilesFromNeon,
  getEvidenceFileFromNeon,
  normalizeMediaBucket,
  sanitizeEvidencePath,
  toStoredMediaPath,
  verifyEvidenceToken,
} from '@/lib/media/evidence-store';

function isAdminLikeRole(role?: string | null): boolean {
  const normalized = String(role || '').toLowerCase();
  return normalized === 'owner' || normalized === 'admin' || normalized === 'master';
}

function createLegacySupabaseStorageClient(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) return null;

  return createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll() {},
    },
  });
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const rawPath = searchParams.get('p') || '';
    const bucket = normalizeMediaBucket(searchParams.get('b'));
    const cleanPath = sanitizeEvidencePath(rawPath);

    if (!cleanPath) {
      return NextResponse.json({ error: 'Parameter path tidak valid.' }, { status: 400 });
    }

    const exp = searchParams.get('exp');
    const sig = searchParams.get('sig');
    const hasValidToken = await verifyEvidenceToken(cleanPath, exp, sig, bucket);

    if (!hasValidToken) {
      const authHeader = request.headers.get('authorization');
      const bearer = authHeader?.startsWith('Bearer ')
        ? authHeader.replace(/^Bearer\s+/i, '').trim()
        : '';
      const bearerClaims = bearer ? await verifyNeonBearerJwt(bearer) : null;

      if (!bearerClaims) {
        const supabase = await createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
      }
    }

    // Jika diminta dalam format JSON signed URL oleh browser
    if (searchParams.get('sign') === '1') {
      const ttl = Number(searchParams.get('expiresIn') || 3600);
      const signedUrl = await createSignedEvidenceUrl(cleanPath, ttl, {
        relative: true,
        bucket,
      });
      return NextResponse.json({ signedUrl });
    }

    const storedPath = toStoredMediaPath(bucket, cleanPath);
    const file = await getEvidenceFileFromNeon(storedPath);
    if (file) {
      const bytes = base64ToBytes(file.data_base64);
      const headers = new Headers({
        'Content-Type': file.content_type || 'image/jpeg',
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
      if (hasValidToken) {
        headers.set('Access-Control-Allow-Origin', '*');
      }
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers,
      });
    }

    // Fallback untuk file lama yang masih berada di Supabase Storage
    const legacyClient = createLegacySupabaseStorageClient(request);
    if (legacyClient) {
      const { data } = await legacyClient.storage
        .from(bucket)
        .createSignedUrl(cleanPath, 300);
      if (data?.signedUrl) {
        return NextResponse.redirect(data.signedUrl, 302);
      }
    }

    return NextResponse.json({ error: 'File media tidak ditemukan.' }, { status: 404 });
  } catch (err) {
    console.error('[api/media] GET error:', err);
    return NextResponse.json({ error: 'Gagal memuat file media.' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as {
      paths?: unknown;
      bucket?: string;
    } | null;
    const bucket = normalizeMediaBucket(body?.bucket);
    const rawPaths = Array.isArray(body?.paths)
      ? body.paths.filter((p): p is string => typeof p === 'string').slice(0, 50)
      : [];

    const cleanPaths = rawPaths
      .map((p) => sanitizeEvidencePath(p))
      .filter((p): p is string => Boolean(p));

    if (cleanPaths.length === 0) {
      return NextResponse.json({ deletedCount: 0 });
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    const adminLike = isAdminLikeRole((profile as { role?: string | null } | null)?.role);
    const storedPaths = cleanPaths.map((p) => toStoredMediaPath(bucket, p));
    const deletedCount = await deleteEvidenceFilesFromNeon(
      storedPaths,
      adminLike ? null : user.id
    );

    // Best-effort hapus dari Supabase Storage bila file merupakan file lama
    const legacyClient = createLegacySupabaseStorageClient(request);
    if (legacyClient) {
      await legacyClient.storage.from(bucket).remove(cleanPaths).catch(() => {});
    }

    return NextResponse.json({ deletedCount });
  } catch (err) {
    console.error('[api/media] DELETE error:', err);
    return NextResponse.json({ error: 'Gagal menghapus file media.' }, { status: 500 });
  }
}
