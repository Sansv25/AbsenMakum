import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { getDailyAttendanceRecap } from '@/lib/data/daily-attendance-recap';
import { formatIndonesia, todayWITA } from '@/lib/dates';
import type { PdfAttendanceItem } from '@/lib/pdf';
import type { AppRole, ShiftType } from '@/lib/supabase/types';

export const GOOGLE_DRIVE_BACKUP_SETTINGS_KEY = 'google_drive_backup_settings';

export interface GoogleDriveBackupSettings {
  webhookUrl: string;
  secretToken: string;
  rootFolderName: string;
  rootFolderId: string;
  autoBackupDailyEnabled: boolean;
  autoBackupWeeklyPiketEnabled: boolean;
  lastBackupAt?: string | null;
  lastBackupFileName?: string | null;
  lastBackupFileUrl?: string | null;
  lastBackupFolderUrl?: string | null;
  lastBackupStatus?: string | null;
  autoDailyLastBackupDate?: string | null;
  autoWeeklyLastBackupWeek?: string | null;
}

const DEFAULT_DRIVE_SETTINGS: GoogleDriveBackupSettings = {
  webhookUrl: (process.env.GOOGLE_APPS_SCRIPT_DRIVE_URL || '').trim(),
  secretToken: (process.env.GOOGLE_APPS_SCRIPT_DRIVE_SECRET || 'icnt-drive-2026').trim(),
  rootFolderName: 'Backup Foto Absen ICONNET',
  rootFolderId: '',
  autoBackupDailyEnabled: false,
  autoBackupWeeklyPiketEnabled: false,
  lastBackupAt: null,
  lastBackupFileName: null,
  lastBackupFileUrl: null,
  lastBackupFolderUrl: null,
  lastBackupStatus: null,
  autoDailyLastBackupDate: null,
  autoWeeklyLastBackupWeek: null,
};

export function buildGoogleAppsScriptCode(
  secretToken: string,
  rootFolderName = 'Backup Foto Absen ICONNET',
  rootFolderId = ''
): string {
  const safeSecret = (secretToken || 'icnt-drive-2026').replace(/'/g, "\\'");
  const safeRootName = (rootFolderName || 'Backup Foto Absen ICONNET').replace(/'/g, "\\'");
  const safeRootId = (rootFolderId || '').trim().replace(/'/g, "\\'");

  return `// =========================================================================
// GOOGLE APPS SCRIPT — BACKUP PDF FOTO ABSEN KE GOOGLE DRIVE
// 1. Buka https://script.google.com -> Proyek Baru -> tempel kode ini.
// 2. Klik "Deploy" -> "New deployment" -> Type: "Web app".
// 3. Execute as: "Me" | Who has access: "Anyone" -> klik Deploy & Authorize.
// 4. Salin URL Web App (/exec) ke halaman Monitoring Web Absen.
// =========================================================================

var SECRET_TOKEN = '${safeSecret}';
var DEFAULT_FOLDER_NAME = '${safeRootName}';
var FIXED_FOLDER_ID = '${safeRootId}';

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateFolder(parent, name) {
  var it = parent.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent.createFolder(name);
}

function resolveTargetFolder(data) {
  var rootFolder = null;
  var requestedId = (data.folderId || FIXED_FOLDER_ID || '').trim();
  if (requestedId) {
    rootFolder = DriveApp.getFolderById(requestedId);
  } else {
    var rName = (data.folderName || DEFAULT_FOLDER_NAME || 'Backup Foto Absen ICONNET').trim();
    rootFolder = getOrCreateFolder(DriveApp.getRootFolder(), rName);
  }

  var sub = (data.subFolderName || '').trim();
  if (!sub) return rootFolder;

  var parts = sub.split('/');
  var current = rootFolder;
  for (var i = 0; i < parts.length; i++) {
    var seg = parts[i].trim();
    if (seg) {
      current = getOrCreateFolder(current, seg);
    }
  }
  return current;
}

function replaceAndSaveFile(folder, filename, blob) {
  var existing = folder.getFilesByName(filename);
  while (existing.hasNext()) {
    existing.next().setTrashed(true);
  }
  return folder.createFile(blob);
}

function buildPhotoPdfDocument(folder, data) {
  var filename = data.filename || ('Backup_Foto_' + Date.now() + '.pdf');
  var doc = DocumentApp.create(filename.replace(/\\.pdf$/i, ''));
  var docId = doc.getId();

  try {
    var body = doc.getBody();
    body.setMarginTop(36);
    body.setMarginBottom(36);
    body.setMarginLeft(40);
    body.setMarginRight(40);

    var titlePara = body.appendParagraph(data.docTitle || 'BACKUP FOTO ABSENSI ICONNET');
    titlePara.setHeading(DocumentApp.ParagraphHeading.HEADING1);

    if (data.subtitle) {
      var subPara = body.appendParagraph(data.subtitle);
      subPara.setHeading(DocumentApp.ParagraphHeading.SUBTITLE);
    }

    var summaryLines = Array.isArray(data.summaryLines) ? data.summaryLines : [];
    for (var s = 0; s < summaryLines.length; s++) {
      body.appendParagraph(String(summaryLines[s]));
    }

    var entries = Array.isArray(data.entries) ? data.entries : [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      body.appendHorizontalRule();
      var h = body.appendParagraph(entry.heading || ('Data #' + (i + 1)));
      h.setHeading(DocumentApp.ParagraphHeading.HEADING2);

      if (entry.subline) {
        body.appendParagraph(entry.subline);
      }
      if (entry.note) {
        body.appendParagraph('Catatan: ' + entry.note);
      }

      var photos = Array.isArray(entry.photos) ? entry.photos : [];
      for (var p = 0; p < photos.length; p++) {
        var ph = photos[p];
        if (ph.label) {
          var lbl = body.appendParagraph('• ' + ph.label);
          lbl.setBold(true);
        }
        if (ph.url) {
          try {
            var imgResp = UrlFetchApp.fetch(ph.url, { muteHttpExceptions: true });
            if (imgResp.getResponseCode() === 200) {
              var imgBlob = imgResp.getBlob();
              var inserted = body.appendImage(imgBlob);
              var origW = inserted.getWidth();
              var origH = inserted.getHeight();
              if (origW > 420) {
                var ratio = 420 / origW;
                inserted.setWidth(420);
                inserted.setHeight(Math.round(origH * ratio));
              }
            } else {
              body.appendParagraph('[Foto gagal diunduh: HTTP ' + imgResp.getResponseCode() + ']');
            }
          } catch (imgErr) {
            body.appendParagraph('[Foto tidak dapat dimuat]');
          }
        }
      }
    }

    doc.saveAndClose();

    var docFile = DriveApp.getFileById(docId);
    var pdfBlob = docFile.getAs(MimeType.PDF).setName(filename);
    var createdPdf = replaceAndSaveFile(folder, filename, pdfBlob);
    docFile.setTrashed(true);

    return createdPdf;
  } catch (err) {
    try {
      DriveApp.getFileById(docId).setTrashed(true);
    } catch (cleanupErr) {}
    throw err;
  }
}

function doGet() {
  return jsonOut({
    ok: true,
    service: 'ICONNET Drive PDF Backup',
    message: 'Google Apps Script Web App aktif dan siap menerima backup PDF.'
  });
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var data = JSON.parse(raw);

    if (SECRET_TOKEN && data.secret !== SECRET_TOKEN) {
      return jsonOut({ ok: false, error: 'Secret token tidak cocok.' });
    }

    var folder = resolveTargetFolder(data);

    if (data.action === 'ping') {
      return jsonOut({
        ok: true,
        version: 2,
        supportsPhotoPdf: true,
        message: 'Koneksi Google Drive berhasil! (Apps Script v2 siap)',
        folderName: folder.getName(),
        folderUrl: folder.getUrl()
      });
    }

    if (data.action === 'create_photo_pdf') {
      var createdPdf = buildPhotoPdfDocument(folder, data);
      return jsonOut({
        ok: true,
        fileId: createdPdf.getId(),
        fileName: createdPdf.getName(),
        fileUrl: createdPdf.getUrl(),
        folderUrl: folder.getUrl()
      });
    }

    if (!data.fileBase64 || !data.filename) {
      return jsonOut({ ok: false, error: 'Parameter fileBase64 atau filename kosong.' });
    }

    var bytes = Utilities.base64Decode(data.fileBase64);
    var mimeType = data.mimeType || 'application/pdf';
    var blob = Utilities.newBlob(bytes, mimeType, data.filename);
    var created = replaceAndSaveFile(folder, data.filename, blob);

    return jsonOut({
      ok: true,
      fileId: created.getId(),
      fileName: created.getName(),
      fileUrl: created.getUrl(),
      folderUrl: folder.getUrl()
    });
  } catch (err) {
    return jsonOut({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}`;
}

export async function getGoogleDriveBackupSettings(
  customClient?: SupabaseClient | null
): Promise<GoogleDriveBackupSettings> {
  try {
    const supabase = customClient || (await createClient());
    const { data } = await supabase
      .from('ticketing_settings')
      .select('value')
      .eq('key', GOOGLE_DRIVE_BACKUP_SETTINGS_KEY)
      .maybeSingle();

    const val = (data?.value && typeof data.value === 'object' && !Array.isArray(data.value)
      ? data.value
      : {}) as Record<string, unknown>;

    return {
      webhookUrl:
        typeof val.webhookUrl === 'string' && val.webhookUrl.trim()
          ? val.webhookUrl.trim()
          : DEFAULT_DRIVE_SETTINGS.webhookUrl,
      secretToken:
        typeof val.secretToken === 'string' && val.secretToken.trim()
          ? val.secretToken.trim()
          : DEFAULT_DRIVE_SETTINGS.secretToken,
      rootFolderName:
        typeof val.rootFolderName === 'string' && val.rootFolderName.trim()
          ? val.rootFolderName.trim()
          : DEFAULT_DRIVE_SETTINGS.rootFolderName,
      rootFolderId: typeof val.rootFolderId === 'string' ? val.rootFolderId.trim() : '',
      autoBackupDailyEnabled:
        typeof val.autoBackupDailyEnabled === 'boolean' ? val.autoBackupDailyEnabled : false,
      autoBackupWeeklyPiketEnabled:
        typeof val.autoBackupWeeklyPiketEnabled === 'boolean'
          ? val.autoBackupWeeklyPiketEnabled
          : false,
      lastBackupAt: typeof val.lastBackupAt === 'string' ? val.lastBackupAt : null,
      lastBackupFileName: typeof val.lastBackupFileName === 'string' ? val.lastBackupFileName : null,
      lastBackupFileUrl: typeof val.lastBackupFileUrl === 'string' ? val.lastBackupFileUrl : null,
      lastBackupFolderUrl:
        typeof val.lastBackupFolderUrl === 'string' ? val.lastBackupFolderUrl : null,
      lastBackupStatus: typeof val.lastBackupStatus === 'string' ? val.lastBackupStatus : null,
      autoDailyLastBackupDate:
        typeof val.autoDailyLastBackupDate === 'string' ? val.autoDailyLastBackupDate : null,
      autoWeeklyLastBackupWeek:
        typeof val.autoWeeklyLastBackupWeek === 'string' ? val.autoWeeklyLastBackupWeek : null,
    };
  } catch {
    return { ...DEFAULT_DRIVE_SETTINGS };
  }
}

export async function saveGoogleDriveBackupSettings(
  updates: Partial<GoogleDriveBackupSettings>,
  customClient?: SupabaseClient | null
): Promise<{ success: boolean; settings?: GoogleDriveBackupSettings; error?: string }> {
  try {
    const supabase = customClient || (await createClient());
    const current = await getGoogleDriveBackupSettings(supabase);

    const next: GoogleDriveBackupSettings = {
      ...current,
      ...updates,
      webhookUrl:
        updates.webhookUrl !== undefined ? updates.webhookUrl.trim() : current.webhookUrl,
      secretToken:
        updates.secretToken !== undefined
          ? updates.secretToken.trim() || DEFAULT_DRIVE_SETTINGS.secretToken
          : current.secretToken,
      rootFolderName:
        updates.rootFolderName !== undefined
          ? updates.rootFolderName.trim() || DEFAULT_DRIVE_SETTINGS.rootFolderName
          : current.rootFolderName,
      rootFolderId:
        updates.rootFolderId !== undefined ? updates.rootFolderId.trim() : current.rootFolderId,
    };

    const { error } = await supabase.from('ticketing_settings').upsert({
      key: GOOGLE_DRIVE_BACKUP_SETTINGS_KEY,
      value: next,
      updated_at: new Date().toISOString(),
    });

    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true, settings: next };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan Google Drive.',
    };
  }
}

async function postToAppsScript(
  settings: GoogleDriveBackupSettings,
  payload: Record<string, unknown>,
  timeoutMs = 28000
): Promise<{
  ok: boolean;
  version?: number;
  supportsPhotoPdf?: boolean;
  message?: string;
  fileId?: string;
  fileName?: string;
  fileUrl?: string;
  folderUrl?: string;
  error?: string;
}> {
  const url = (settings.webhookUrl || '').trim();
  if (!url) {
    return {
      ok: false,
      error: 'URL Web App Google Apps Script belum diisi.',
    };
  }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(url)) {
    return {
      ok: false,
      error: 'URL Apps Script harus berupa URL deployment Web App berakhiran /exec.',
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: settings.secretToken,
        folderId: settings.rootFolderId,
        folderName: settings.rootFolderName,
        ...payload,
      }),
      redirect: 'follow',
      signal: controller.signal,
    });

    const rawText = await res.text();
    const looksLikeHtml = /^\s*</.test(rawText) || rawText.includes('<html');
    if (looksLikeHtml) {
      return {
        ok: false,
        error:
          'Google Apps Script mengembalikan halaman HTML/Login. Pastikan saat Deploy Web App pilihan "Who has access" diset ke "Anyone" (Siapa saja), dan jika script baru diupdate pilih "New deployment" atau "Manage deployments -> New version".',
      };
    }

    const json = JSON.parse(rawText) as {
      ok?: boolean;
      version?: number;
      supportsPhotoPdf?: boolean;
      message?: string;
      fileId?: string;
      fileName?: string;
      fileUrl?: string;
      folderUrl?: string;
      error?: string;
    };

    if (!res.ok || !json.ok) {
      let errMsg = json.error || `HTTP ${res.status} dari Google Apps Script`;
      if (
        payload.action === 'create_photo_pdf' &&
        errMsg.includes('fileBase64')
      ) {
        errMsg =
          'Apps Script di URL /exec Anda masih versi lama (v1) sehingga belum mendukung create_photo_pdf untuk cron otomatis. Salin ulang Code.gs terbaru lalu klik Deploy -> Manage deployments -> Edit -> Version: New version -> Deploy.';
      }
      return {
        ok: false,
        error: errMsg,
      };
    }

    return {
      ...json,
      ok: true,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'Waktu unggah ke Google Apps Script habis.'
            : err.message
          : 'Gagal terhubung ke Google Apps Script.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function testGoogleDriveConnection(
  overrideSettings?: Partial<GoogleDriveBackupSettings>,
  customClient?: SupabaseClient | null
) {
  const base = await getGoogleDriveBackupSettings(customClient);
  const merged: GoogleDriveBackupSettings = { ...base, ...overrideSettings };
  return postToAppsScript(merged, { action: 'ping' }, 15000);
}

export async function uploadBase64PdfToDrive(
  params: {
    fileBase64: string;
    filename: string;
    subFolderName?: string;
  },
  customClient?: SupabaseClient | null
) {
  const supabase = customClient || (await createClient());
  const settings = await getGoogleDriveBackupSettings(supabase);

  const res = await postToAppsScript(settings, {
    action: 'upload_pdf',
    filename: params.filename,
    subFolderName: params.subFolderName || '',
    mimeType: 'application/pdf',
    fileBase64: params.fileBase64,
  });

  const nowIso = new Date().toISOString();
  if (res.ok) {
    await saveGoogleDriveBackupSettings(
      {
        lastBackupAt: nowIso,
        lastBackupFileName: res.fileName || params.filename,
        lastBackupFileUrl: res.fileUrl || null,
        lastBackupFolderUrl: res.folderUrl || null,
        lastBackupStatus: `Berhasil upload ${res.fileName || params.filename}`,
      },
      supabase
    );
  } else {
    await saveGoogleDriveBackupSettings(
      {
        lastBackupAt: nowIso,
        lastBackupStatus: `Gagal: ${res.error || 'Error upload'}`,
      },
      supabase
    );
  }

  return res;
}

export async function uploadPdfBufferToDrive(
  params: {
    pdfBuffer: Buffer | Uint8Array;
    filename: string;
    subFolderName?: string;
  },
  customClient?: SupabaseClient | null
) {
  const bytes = Buffer.isBuffer(params.pdfBuffer)
    ? params.pdfBuffer
    : Buffer.from(params.pdfBuffer);
  return uploadBase64PdfToDrive(
    {
      fileBase64: bytes.toString('base64'),
      filename: params.filename,
      subFolderName: params.subFolderName,
    },
    customClient
  );
}

export async function backupDailyAttendancePhotosToDrive(
  targetDate?: string,
  customClient?: SupabaseClient | null,
  options?: { isScheduledAuto?: boolean; skipAuthCheck?: boolean }
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  fileUrl?: string;
  folderUrl?: string;
  fileName?: string;
  alreadyBackedUp?: boolean;
}> {
  if (!options?.skipAuthCheck) {
    const { isMaster } = await getCurrentUserProfile();
    if (!isMaster) {
      return { success: false, error: 'Hanya Admin/Owner yang dapat menjalankan backup Drive.' };
    }
  }

  const supabase = customClient || (await createClient());
  const workDate = targetDate || todayWITA();
  const settings = await getGoogleDriveBackupSettings(supabase);

  if (!settings.webhookUrl) {
    return {
      success: false,
      error: 'URL Web App Google Apps Script belum diatur.',
    };
  }

  if (options?.isScheduledAuto && settings.autoDailyLastBackupDate === workDate) {
    return {
      success: true,
      alreadyBackedUp: true,
      message: `Backup PDF foto absen harian ${workDate} sudah dijalankan hari ini.`,
    };
  }

  const recap = await getDailyAttendanceRecap(workDate, supabase);
  if (recap.error) {
    return { success: false, error: recap.error };
  }

  const dateFormatted = formatIndonesia(workDate);
  const hadirList = recap.records.filter((r) => r.isHadir);
  const tidakHadirList = recap.records.filter((r) => !r.isHadir);

  const summaryLines = [
    `Total Anak Magang: ${recap.totalInterns} orang`,
    `Hadir: ${recap.totalHadir} (${recap.persentaseHadir}%)`,
    `Tidak Hadir / Belum Absen: ${recap.totalTidakHadir}`,
    tidakHadirList.length > 0
      ? `Belum Hadir: ${tidakHadirList.map((r) => r.user.full_name).join(', ')}`
      : 'Semua anak magang hadir lengkap.',
  ];

  const entries = hadirList.map((rec, idx) => {
    const timeStr = rec.attendanceTime
      ? rec.attendanceTime.includes('WITA')
        ? rec.attendanceTime
        : `${rec.attendanceTime} WITA`
      : '-';
    return {
      heading: `${idx + 1}. ${rec.user.full_name || 'Anak Magang'}`,
      subline: `Jam Masuk: ${timeStr} • Metode: ${rec.methodLabel || 'Absen Foto'}`,
      note: rec.message || '',
      photos: rec.photoUrl ? [{ label: 'Foto Bukti Kehadiran', url: rec.photoUrl }] : [],
    };
  });

  const monthFolder = workDate.slice(0, 7);
  const filename = `Backup_Foto_Absen_Harian_${workDate}.pdf`;
  const uploadRes = await postToAppsScript(
    settings,
    {
      action: 'create_photo_pdf',
      filename,
      subFolderName: `Absen Harian/${monthFolder}`,
      docTitle: 'DOKUMENTASI FOTO ABSEN HARIAN ICONNET',
      subtitle: `Tanggal: ${dateFormatted} (${workDate})`,
      summaryLines,
      entries,
    },
    55000
  );

  const nowIso = new Date().toISOString();
  if (!uploadRes.ok) {
    await saveGoogleDriveBackupSettings(
      {
        lastBackupAt: nowIso,
        lastBackupStatus: `Gagal: ${uploadRes.error || 'Error backup harian'}`,
      },
      supabase
    );
    return { success: false, error: uploadRes.error };
  }

  await saveGoogleDriveBackupSettings(
    {
      lastBackupAt: nowIso,
      lastBackupFileName: uploadRes.fileName || filename,
      lastBackupFileUrl: uploadRes.fileUrl || null,
      lastBackupFolderUrl: uploadRes.folderUrl || null,
      lastBackupStatus: `Berhasil upload ${uploadRes.fileName || filename}`,
      ...(options?.isScheduledAuto ? { autoDailyLastBackupDate: workDate } : {}),
    },
    supabase
  );

  return {
    success: true,
    fileName: uploadRes.fileName || filename,
    fileUrl: uploadRes.fileUrl,
    folderUrl: uploadRes.folderUrl,
    message: `Backup PDF foto harian (${filename}) berhasil disimpan ke Google Drive.`,
  };
}

export async function collectPiketPdfItems(
  startDate: string,
  endDate: string,
  filterMode: 'complete_only' | 'all_with_photos' = 'all_with_photos',
  customClient?: SupabaseClient | null
): Promise<{ items: PdfAttendanceItem[]; error?: string }> {
  const supabase = customClient || (await createClient());

  const { data: attendances, error: attErr } = await supabase
    .from('attendances')
    .select('*')
    .gte('work_date', startDate)
    .lte('work_date', endDate)
    .order('work_date', { ascending: true });

  if (attErr) {
    return { items: [], error: attErr.message };
  }

  const attList = attendances || [];
  if (attList.length === 0) {
    return { items: [] };
  }

  const attendanceIds = attList.map((a) => a.id);
  const { data: attachments, error: attachErr } = await supabase
    .from('attachments')
    .select('*')
    .in('attendance_id', attendanceIds)
    .order('sort_order', { ascending: true });

  if (attachErr) {
    return { items: [], error: attachErr.message };
  }

  const signedUrlMap = new Map<string, string>();
  const paths = (attachments ?? []).map((a) => a.storage_path).filter(Boolean);
  if (paths.length > 0) {
    const { data: signedData } = await supabase.storage
      .from('evidence')
      .createSignedUrls(paths, 3600);
    for (const row of signedData ?? []) {
      if (row.path && row.signedUrl) {
        signedUrlMap.set(row.path, row.signedUrl);
      }
    }
  }

  const attachByAtt = new Map<string, typeof attachments>();
  for (const att of attachments ?? []) {
    if (!attachByAtt.has(att.attendance_id)) attachByAtt.set(att.attendance_id, []);
    attachByAtt.get(att.attendance_id)!.push(att);
  }

  const userIds = Array.from(
    new Set([
      ...attList.map((a) => a.user_id).filter((id): id is string => Boolean(id)),
      ...(attachments ?? []).map((a) => a.user_id).filter((id): id is string => Boolean(id)),
    ])
  );

  const profileMap = new Map<string, { name: string; roles: AppRole[] }>();
  if (userIds.length > 0) {
    const { data: profs } = await supabase
      .from('profiles')
      .select('id, full_name, email, role, roles')
      .in('id', userIds);

    for (const p of profs ?? []) {
      const roles: AppRole[] =
        Array.isArray(p.roles) && p.roles.length > 0
          ? (p.roles as AppRole[])
          : p.role === 'master'
          ? ['admin']
          : ['magang'];
      profileMap.set(p.id, {
        name: p.full_name?.trim() || p.email || 'Petugas Piket',
        roles,
      });
    }
  }

  const sorted = [...attList].sort((a, b) => {
    if (a.work_date !== b.work_date) return a.work_date.localeCompare(b.work_date);
    return a.shift_type === 'pagi' ? -1 : 1;
  });

  const items: PdfAttendanceItem[] = [];
  for (const att of sorted) {
    const list = attachByAtt.get(att.id) ?? [];
    const mulai = list.find((a) => a.kind === 'mulai');
    const selesai = list.find((a) => a.kind === 'selesai');
    const aktivitas = list.filter((a) => a.kind === 'aktivitas');
    const tickets = list.filter((a) => a.kind === 'ticket');

    const mulaiUrl = mulai ? signedUrlMap.get(mulai.storage_path) ?? null : null;
    const selesaiUrl = selesai ? signedUrlMap.get(selesai.storage_path) ?? null : null;
    const aktivitasUrls = aktivitas
      .map((a) => signedUrlMap.get(a.storage_path) ?? null)
      .filter((u): u is string => Boolean(u));
    const ticketUrls = tickets
      .map((t) => signedUrlMap.get(t.storage_path) ?? null)
      .filter((u): u is string => Boolean(u));

    const hasAny = Boolean(mulaiUrl || selesaiUrl || aktivitasUrls.length > 0 || ticketUrls.length > 0);
    const isComplete = Boolean(mulaiUrl && selesaiUrl && aktivitasUrls.length > 0);
    if (filterMode === 'complete_only' && !isComplete) continue;
    if (filterMode === 'all_with_photos' && !hasAny) continue;

    const firstUploader = list.find((a) => a.user_id)?.user_id || att.user_id;
    const prof = firstUploader ? profileMap.get(firstUploader) : undefined;

    items.push({
      work_date: att.work_date,
      shift_type: att.shift_type as ShiftType,
      job_type: att.job_type || 'marketer',
      author_id: firstUploader || undefined,
      author_name: prof?.name || 'Petugas Piket',
      author_roles: prof?.roles || [],
      note: att.note || null,
      mulaiUrl,
      selesaiUrl,
      aktivitasUrls,
      ticketUrls,
    });
  }

  return { items };
}

export async function backupPiketPhotosToDrive(
  startDate: string,
  endDate: string,
  filterMode: 'complete_only' | 'all_with_photos' = 'all_with_photos',
  customClient?: SupabaseClient | null,
  options?: { isScheduledAuto?: boolean; weekKey?: string; skipAuthCheck?: boolean }
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  fileUrl?: string;
  folderUrl?: string;
  fileName?: string;
  alreadyBackedUp?: boolean;
}> {
  if (!options?.skipAuthCheck) {
    const { isMaster, canAccessPiket } = await getCurrentUserProfile();
    if (!isMaster && !canAccessPiket) {
      return { success: false, error: 'Akses backup piket ditolak.' };
    }
  }

  const supabase = customClient || (await createClient());
  const settings = await getGoogleDriveBackupSettings(supabase);

  if (!settings.webhookUrl) {
    return {
      success: false,
      error: 'URL Web App Google Apps Script belum diatur.',
    };
  }

  if (options?.isScheduledAuto && options.weekKey && settings.autoWeeklyLastBackupWeek === options.weekKey) {
    return {
      success: true,
      alreadyBackedUp: true,
      message: `Backup PDF foto piket ${options.weekKey} sudah tersimpan.`,
    };
  }

  const { items, error: collectErr } = await collectPiketPdfItems(
    startDate,
    endDate,
    filterMode,
    supabase
  );
  if (collectErr) {
    return { success: false, error: collectErr };
  }

  const entries = items.map((item) => {
    const shiftText = item.shift_type === 'pagi' ? 'Shift 1 (Pagi)' : 'Shift 2 (Malam)';
    const jobText = String(item.job_type || 'marketer').toUpperCase();
    const photos: Array<{ label: string; url: string }> = [];
    if (item.mulaiUrl) photos.push({ label: 'Foto Mulai Kerja', url: item.mulaiUrl });
    if (item.selesaiUrl) photos.push({ label: 'Foto Selesai Kerja', url: item.selesaiUrl });
    (item.aktivitasUrls || []).forEach((u, idx) =>
      photos.push({ label: `Aktivitas #${idx + 1}`, url: u })
    );
    (item.ticketUrls || []).forEach((u, idx) =>
      photos.push({ label: `Tiket #${idx + 1}`, url: u })
    );

    return {
      heading: `${item.work_date} • ${shiftText} • ${jobText}`,
      subline: `Petugas: ${item.author_name || 'Petugas Piket'}`,
      note: item.note || '',
      photos,
    };
  });

  if (entries.length === 0) {
    return {
      success: false,
      error: `Tidak ada foto piket (${filterMode === 'complete_only' ? 'shift lengkap' : 'semua foto'}) pada ${startDate} s/d ${endDate}.`,
    };
  }

  const monthFolder = startDate.slice(0, 7);
  const filename = `Backup_Foto_Piket_${startDate}_sd_${endDate}.pdf`;
  const uploadRes = await postToAppsScript(
    settings,
    {
      action: 'create_photo_pdf',
      filename,
      subFolderName: `Absen Piket/${monthFolder}`,
      docTitle: 'BACKUP DOKUMENTASI FOTO PIKET ICONNET',
      subtitle: `Periode: ${startDate} s/d ${endDate}`,
      summaryLines: [`Total Sesi Piket Terdokumentasi: ${entries.length}`],
      entries,
    },
    58000
  );

  const nowIso = new Date().toISOString();
  if (!uploadRes.ok) {
    await saveGoogleDriveBackupSettings(
      {
        lastBackupAt: nowIso,
        lastBackupStatus: `Gagal: ${uploadRes.error || 'Error backup piket'}`,
      },
      supabase
    );
    return { success: false, error: uploadRes.error };
  }

  await saveGoogleDriveBackupSettings(
    {
      lastBackupAt: nowIso,
      lastBackupFileName: uploadRes.fileName || filename,
      lastBackupFileUrl: uploadRes.fileUrl || null,
      lastBackupFolderUrl: uploadRes.folderUrl || null,
      lastBackupStatus: `Berhasil upload ${uploadRes.fileName || filename}`,
      ...(options?.isScheduledAuto && options.weekKey
        ? { autoWeeklyLastBackupWeek: options.weekKey }
        : {}),
    },
    supabase
  );

  return {
    success: true,
    fileName: uploadRes.fileName || filename,
    fileUrl: uploadRes.fileUrl,
    folderUrl: uploadRes.folderUrl,
    message: `Backup PDF foto piket (${filename}) berhasil disimpan ke Google Drive.`,
  };
}
