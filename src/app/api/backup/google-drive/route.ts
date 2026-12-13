import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import {
  backupDailyAttendancePhotosToDrive,
  backupPiketPhotosToDrive,
  buildGoogleAppsScriptCode,
  collectPiketPdfItems,
  getGoogleDriveBackupSettings,
  saveGoogleDriveBackupSettings,
  testGoogleDriveConnection,
  uploadBase64PdfToDrive,
  uploadPdfBufferToDrive,
} from '@/lib/data/drive-backup';
import { getDailyAttendanceRecap } from '@/lib/data/daily-attendance-recap';
import { formatIndonesia, todayWITA } from '@/lib/dates';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Tidak terautentikasi' }, { status: 401 });
    }

    const profile = await getCurrentUserProfile();
    const canViewStatus =
      profile.isMaster ||
      profile.isOwner ||
      profile.canAccessPiket ||
      profile.canAccessRekapHarian;

    if (!canViewStatus) {
      return NextResponse.json({ error: 'Akses ditolak' }, { status: 403 });
    }

    const settings = await getGoogleDriveBackupSettings(supabase);
    const configured = Boolean(settings.webhookUrl && settings.webhookUrl.trim());

    if (!profile.isMaster && !profile.isOwner) {
      return NextResponse.json({
        configured,
        rootFolderName: settings.rootFolderName,
        lastBackupAt: settings.lastBackupAt,
        lastBackupFileName: settings.lastBackupFileName,
        lastBackupFileUrl: settings.lastBackupFileUrl,
        lastBackupFolderUrl: settings.lastBackupFolderUrl,
        lastBackupStatus: settings.lastBackupStatus,
      });
    }

    return NextResponse.json({
      configured,
      settings,
      appsScriptCode: buildGoogleAppsScriptCode(
        settings.secretToken,
        settings.rootFolderName,
        settings.rootFolderId
      ),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal memuat pengaturan Drive' },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Tidak terautentikasi' }, { status: 401 });
    }

    const profile = await getCurrentUserProfile();
    const contentType = req.headers.get('content-type') || '';

    // 1. Multipart upload PDF dari halaman /export
    if (contentType.includes('multipart/form-data')) {
      if (
        !profile.isMaster &&
        !profile.isOwner &&
        !profile.canAccessPiket &&
        !profile.canAccessRekapHarian
      ) {
        return NextResponse.json({ error: 'Akses upload Drive ditolak' }, { status: 403 });
      }

      const form = await req.formData();
      const fileEntry = form.get('file');
      const filenameRaw = String(form.get('filename') || '').trim();
      const subFolderName = String(form.get('subFolderName') || '').trim();

      if (!(fileEntry instanceof Blob)) {
        return NextResponse.json({ error: 'File PDF tidak ditemukan.' }, { status: 400 });
      }

      if (fileEntry.size > 35 * 1024 * 1024) {
        return NextResponse.json(
          { error: 'Ukuran PDF melebihi 35 MB (batas aman Apps Script). Kurangi rentang tanggal ekspor.' },
          { status: 400 }
        );
      }

      const buffer = Buffer.from(await fileEntry.arrayBuffer());
      const filename = filenameRaw || `Backup_Absensi_${Date.now()}.pdf`;
      const uploadRes = await uploadPdfBufferToDrive(
        {
          pdfBuffer: buffer,
          filename,
          subFolderName,
        },
        supabase
      );

      if (!uploadRes.ok) {
        return NextResponse.json(
          { error: uploadRes.error || 'Gagal mengunggah PDF ke Google Drive.' },
          { status: 400 }
        );
      }

      return NextResponse.json({
        success: true,
        fileId: uploadRes.fileId,
        fileName: uploadRes.fileName || filename,
        fileUrl: uploadRes.fileUrl,
        folderUrl: uploadRes.folderUrl,
        message: `File ${uploadRes.fileName || filename} berhasil di-backup ke Google Drive!`,
      });
    }

    // 2. JSON Actions
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || '');

    // Upload base64 PDF langsung dari browser (/export) agar Worker tidak perlu encode binary
    if (action === 'upload_base64') {
      if (
        !profile.isMaster &&
        !profile.isOwner &&
        !profile.canAccessPiket &&
        !profile.canAccessRekapHarian
      ) {
        return NextResponse.json({ error: 'Akses upload Drive ditolak' }, { status: 403 });
      }
      const fileBase64 = String(body.fileBase64 || '').trim();
      const filename = String(body.filename || '').trim() || `Backup_Absensi_${Date.now()}.pdf`;
      const subFolderName = String(body.subFolderName || '').trim();
      if (!fileBase64) {
        return NextResponse.json({ error: 'Data PDF base64 kosong.' }, { status: 400 });
      }
      const uploadRes = await uploadBase64PdfToDrive(
        { fileBase64, filename, subFolderName },
        supabase
      );
      if (!uploadRes.ok) {
        return NextResponse.json(
          { error: uploadRes.error || 'Gagal mengunggah PDF ke Google Drive.' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        success: true,
        fileId: uploadRes.fileId,
        fileName: uploadRes.fileName || filename,
        fileUrl: uploadRes.fileUrl,
        folderUrl: uploadRes.folderUrl,
        message: `File ${uploadRes.fileName || filename} berhasil di-backup ke Google Drive!`,
      });
    }

    // Action konfigurasi & trigger server hanya untuk Admin/Owner/Master
    if (!profile.isMaster && !profile.isOwner) {
      return NextResponse.json(
        { error: 'Hanya Owner/Admin yang dapat mengatur atau menjalankan backup Drive.' },
        { status: 403 }
      );
    }

    if (action === 'save_settings') {
      const saveRes = await saveGoogleDriveBackupSettings(
        {
          webhookUrl: typeof body.webhookUrl === 'string' ? body.webhookUrl : undefined,
          secretToken: typeof body.secretToken === 'string' ? body.secretToken : undefined,
          rootFolderName:
            typeof body.rootFolderName === 'string' ? body.rootFolderName : undefined,
          rootFolderId: typeof body.rootFolderId === 'string' ? body.rootFolderId : undefined,
          autoBackupDailyEnabled:
            typeof body.autoBackupDailyEnabled === 'boolean'
              ? body.autoBackupDailyEnabled
              : undefined,
          autoBackupWeeklyPiketEnabled:
            typeof body.autoBackupWeeklyPiketEnabled === 'boolean'
              ? body.autoBackupWeeklyPiketEnabled
              : undefined,
        },
        supabase
      );
      if (!saveRes.success) {
        return NextResponse.json({ error: saveRes.error }, { status: 400 });
      }
      const nextSettings = saveRes.settings!;
      return NextResponse.json({
        success: true,
        settings: nextSettings,
        appsScriptCode: buildGoogleAppsScriptCode(
          nextSettings.secretToken,
          nextSettings.rootFolderName,
          nextSettings.rootFolderId
        ),
      });
    }

    if (action === 'test_connection') {
      const testRes = await testGoogleDriveConnection(
        {
          webhookUrl: typeof body.webhookUrl === 'string' ? body.webhookUrl : undefined,
          secretToken: typeof body.secretToken === 'string' ? body.secretToken : undefined,
          rootFolderName:
            typeof body.rootFolderName === 'string' ? body.rootFolderName : undefined,
          rootFolderId: typeof body.rootFolderId === 'string' ? body.rootFolderId : undefined,
        },
        supabase
      );
      if (!testRes.ok) {
        return NextResponse.json(
          { error: testRes.error || 'Tes koneksi Google Drive gagal.' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        success: true,
        version: testRes.version ?? 1,
        supportsPhotoPdf: Boolean(testRes.supportsPhotoPdf),
        message: testRes.message || 'Koneksi ke Google Drive berhasil!',
        folderUrl: testRes.folderUrl,
      });
    }

    if (action === 'get_daily_pdf_data') {
      const workDate =
        typeof body.workDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.workDate)
          ? body.workDate
          : todayWITA();
      const recap = await getDailyAttendanceRecap(workDate, supabase);
      if (recap.error) {
        return NextResponse.json({ error: recap.error }, { status: 400 });
      }
      return NextResponse.json({
        success: true,
        workDate,
        dateFormatted: formatIndonesia(workDate),
        recap,
      });
    }

    if (action === 'get_piket_pdf_data') {
      const startDate = String(body.startDate || '').trim();
      const endDate = String(body.endDate || '').trim();
      const filterMode =
        body.filterMode === 'complete_only' ? 'complete_only' : 'all_with_photos';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        return NextResponse.json({ error: 'Format tanggal tidak valid.' }, { status: 400 });
      }
      const { items, error } = await collectPiketPdfItems(
        startDate,
        endDate,
        filterMode,
        supabase
      );
      if (error) {
        return NextResponse.json({ error }, { status: 400 });
      }
      return NextResponse.json({
        success: true,
        startDate,
        endDate,
        items,
      });
    }

    if (action === 'backup_daily_now') {
      const workDate =
        typeof body.workDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.workDate)
          ? body.workDate
          : undefined;
      const res = await backupDailyAttendancePhotosToDrive(workDate, supabase, {
        skipAuthCheck: true,
      });
      if (!res.success) {
        return NextResponse.json({ error: res.error }, { status: 400 });
      }
      return NextResponse.json(res);
    }

    if (action === 'backup_piket_range') {
      const startDate = String(body.startDate || '').trim();
      const endDate = String(body.endDate || '').trim();
      const filterMode =
        body.filterMode === 'complete_only' ? 'complete_only' : 'all_with_photos';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        return NextResponse.json({ error: 'Format tanggal tidak valid.' }, { status: 400 });
      }
      const res = await backupPiketPhotosToDrive(startDate, endDate, filterMode, supabase, {
        skipAuthCheck: true,
      });
      if (!res.success) {
        return NextResponse.json({ error: res.error }, { status: 400 });
      }
      return NextResponse.json(res);
    }

    return NextResponse.json({ error: 'Action tidak dikenali.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal memproses backup Google Drive' },
      { status: 500 }
    );
  }
}
