import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createSignedEvidenceUrl,
  normalizeMediaBucket,
  sanitizeEvidencePath,
  saveEvidenceFileToNeon,
  toStoredMediaPath,
} from '@/lib/media/evidence-store';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

function isAdminLikeRole(role?: string | null): boolean {
  const normalized = String(role || '').toLowerCase();
  return normalized === 'owner' || normalized === 'admin' || normalized === 'master';
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Sesi login tidak valid. Silakan login ulang sebelum mengunggah foto.' },
        { status: 401 }
      );
    }

    const formData = await request.formData();
    const fileEntry = formData.get('file');
    const rawPath = String(formData.get('path') || '');
    const bucket = normalizeMediaBucket(String(formData.get('bucket') || 'evidence'));
    const explicitContentType = String(formData.get('contentType') || '').trim();

    if (!fileEntry || typeof fileEntry === 'string') {
      return NextResponse.json(
        { error: 'File foto tidak ditemukan pada permintaan upload.' },
        { status: 400 }
      );
    }

    const cleanPath = sanitizeEvidencePath(rawPath);
    if (!cleanPath) {
      return NextResponse.json(
        { error: 'Path penyimpanan foto tidak valid.' },
        { status: 400 }
      );
    }

    if (bucket === 'evidence') {
      // Izinkan folder milik user sendiri (`{user.id}/...` atau `daily/{user.id}/...`) atau admin/owner
      const ownsPath =
        cleanPath.startsWith(`${user.id}/`) || cleanPath.startsWith(`daily/${user.id}/`);

      if (!ownsPath) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('role')
          .eq('id', user.id)
          .maybeSingle();

        if (!isAdminLikeRole((profile as { role?: string | null } | null)?.role)) {
          return NextResponse.json(
            { error: 'Anda tidak memiliki izin menulis ke folder bukti tersebut.' },
            { status: 403 }
          );
        }
      }
    } else {
      // Bucket `ticket-images` dipakai oleh akun yang disetujui untuk unggah lampiran tiket
      const { data: profile } = await supabase
        .from('profiles')
        .select('role, is_approved')
        .eq('id', user.id)
        .maybeSingle();

      const p = profile as { role?: string | null; is_approved?: boolean | null } | null;
      if (!p?.is_approved && !isAdminLikeRole(p?.role)) {
        return NextResponse.json(
          { error: 'Akun belum disetujui untuk mengunggah lampiran tiket.' },
          { status: 403 }
        );
      }
    }

    const blob = fileEntry as Blob;
    if (blob.size <= 0) {
      return NextResponse.json(
        { error: 'Ukuran file foto kosong (0 byte).' },
        { status: 400 }
      );
    }

    if (blob.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: 'Ukuran file foto melebihi batas maksimal 5 MB.' },
        { status: 413 }
      );
    }

    const contentType = explicitContentType || blob.type || 'image/jpeg';
    if (!contentType.startsWith('image/')) {
      return NextResponse.json(
        { error: 'Format file tidak didukung. Hanya gambar yang diizinkan.' },
        { status: 400 }
      );
    }

    const arrayBuffer = await blob.arrayBuffer();
    const storedPath = toStoredMediaPath(bucket, cleanPath);
    const saved = await saveEvidenceFileToNeon({
      path: storedPath,
      userId: user.id,
      contentType,
      bytes: new Uint8Array(arrayBuffer),
    });

    const signedUrl = await createSignedEvidenceUrl(cleanPath, 3600, {
      relative: true,
      bucket,
    });

    return NextResponse.json({
      path: cleanPath,
      sizeBytes: saved.sizeBytes,
      signedUrl,
    });
  } catch (err) {
    console.error('[api/media/upload] error:', err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Gagal menyimpan foto ke server.',
      },
      { status: 500 }
    );
  }
}
