'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SingleUpload } from '@/components/upload/single-upload';
import { ActivityUpload } from '@/components/upload/activity-upload';
import { NoteAutosave } from '@/components/attendance/note-autosave';
import {
  CheckCircle2,
  Lock,
  Unlock,
  Crown,
  Calendar,
  Loader2,
  ShieldAlert,
  FileDown,
  Eye,
  ArrowLeftRight,
  CalendarDays,
  CloudUpload,
} from 'lucide-react';
import { isWithin48Hours } from '@/lib/dates';
import { showAlert, showConfirm, showToast } from '@/lib/swal';
import {
  unlockAttendanceAction,
  getSingleFormExportData,
} from '@/app/(app)/absen/[date]/[shift]/actions';
import { blobToBase64, generateSingleFormPdf } from '@/lib/pdf';
import { buildPiketDriveSubFolder } from '@/lib/shifts';
import { ImageLightbox } from '@/components/ui/image-lightbox';
import type { AttendanceDetail, AttachmentWithUrl } from '@/lib/data/attendance';
import type { ScheduleSlotAccess } from '@/lib/schedule/attendance-lock';
import type { ShiftType } from '@/lib/supabase/types';

interface AttendanceFormClientProps {
  attendance: AttendanceDetail;
  userId: string;
  userName?: string;
  workDate: string;
  shiftType: ShiftType;
  isMaster: boolean;
  isOwner?: boolean;
  today: string;
  scheduleAccess?: ScheduleSlotAccess;
}

export function AttendanceFormClient({
  attendance,
  userId,
  userName,
  workDate,
  shiftType,
  isMaster,
  isOwner = false,
  today,
  scheduleAccess,
}: AttendanceFormClientProps) {
  const router = useRouter();

  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const [currentAttachments, setCurrentAttachments] = useState<AttachmentWithUrl[]>(attendance.attachments);
  const [activeAttendanceId, setActiveAttendanceId] = useState<string>(attendance.id);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  useEffect(() => {
    setCurrentAttachments(attendance.attachments);
  }, [attendance.attachments]);

  useEffect(() => {
    if (attendance.id) setActiveAttendanceId(attendance.id);
  }, [attendance.id]);

  const mulaiAttachment = currentAttachments.find((a) => a.kind === 'mulai') ?? null;
  const selesaiAttachment = currentAttachments.find((a) => a.kind === 'selesai') ?? null;

  // Evaluasi hak akses edit: Penguncian Berbasis Akun
  const isWithin48 = isWithin48Hours(workDate);
  const isFuture = workDate > today;
  const isLocked = !!attendance.is_locked;
  const isAuthor = !attendance.user_id || attendance.user_id === userId;
  const hasExistingData =
    attendance.attachments.length > 0 ||
    Boolean(attendance.note && attendance.note.trim().length > 0);

  // Aturan baru: Petugas hanya bisa lihat absensi di hari itu. Foto absen kemarin atau sebelumnya diburamkan 70%.
  const isPastShift = workDate < today;
  const isPhotoRestricted = !isMaster && isPastShift;

  let canEdit = true;
  let lockReason: 'locked' | 'expired' | 'future' | 'other_user' | 'not_scheduled' | null = null;

  if (!isMaster) {
    if (isFuture) {
      canEdit = false;
      lockReason = 'future';
    } else if (!isWithin48) {
      canEdit = false;
      lockReason = 'expired';
    } else if (isLocked) {
      canEdit = false;
      lockReason = 'locked';
    } else if (scheduleAccess && scheduleAccess.hasScheduleAssignment && !scheduleAccess.isAssignedUser) {
      canEdit = false;
      lockReason = 'not_scheduled';
    } else if (!isAuthor && hasExistingData) {
      canEdit = false;
      lockReason = 'other_user';
    }
  }

  function handleRefresh() {
    router.refresh();
  }

  function handleMulaiSaved(newAtt?: AttachmentWithUrl | null) {
    if (newAtt) {
      setCurrentAttachments((prev) => {
        const rest = prev.filter((a) => a.kind !== 'mulai');
        return [...rest, newAtt];
      });
    } else if (newAtt === null) {
      setCurrentAttachments((prev) => prev.filter((a) => a.kind !== 'mulai'));
    }
    handleRefresh();
  }

  function handleSelesaiSaved(newAtt?: AttachmentWithUrl | null) {
    if (newAtt) {
      setCurrentAttachments((prev) => {
        const rest = prev.filter((a) => a.kind !== 'selesai');
        return [...rest, newAtt];
      });
    } else if (newAtt === null) {
      setCurrentAttachments((prev) => prev.filter((a) => a.kind !== 'selesai'));
    }
    handleRefresh();
  }

  function handleAktivitasSaved(newItems?: AttachmentWithUrl[]) {
    if (newItems) {
      setCurrentAttachments((prev) => {
        const nonAktivitas = prev.filter((a) => a.kind !== 'aktivitas');
        return [...nonAktivitas, ...newItems];
      });
    }
    handleRefresh();
  }

  // Galeri foto terpadu seluruh form: Mulai -> Selesai -> Aktivitas #1, #2, dst.
  const unifiedSlides: { src: string; title: string; fileSize?: number }[] = [];

  if (mulaiAttachment?.signedUrl) {
    unifiedSlides.push({
      src: mulaiAttachment.signedUrl,
      title: '1. Bukti Piket — Mulai Kerja',
      fileSize: mulaiAttachment.fileSize ?? undefined,
    });
  }

  if (selesaiAttachment?.signedUrl) {
    unifiedSlides.push({
      src: selesaiAttachment.signedUrl,
      title: '2. Bukti Piket — Selesai Kerja',
      fileSize: selesaiAttachment.fileSize ?? undefined,
    });
  }

  const activityItems = currentAttachments
    .filter((a) => a.kind === 'aktivitas' && !!a.signedUrl)
    .sort((a, b) => a.sort_order - b.sort_order);

  activityItems.forEach((a, idx) => {
    unifiedSlides.push({
      src: a.signedUrl!,
      title: `3. Bukti Aktivitas Piket #${idx + 1}`,
      fileSize: a.fileSize ?? undefined,
    });
  });

  function handleOpenLightbox(url: string) {
    if (isPhotoRestricted) return;
    const idx = unifiedSlides.findIndex((s) => s.src === url);
    if (idx !== -1) {
      setLightboxIndex(idx);
    } else {
      setLightboxIndex(0);
    }
    setLightboxOpen(true);
  }

  async function handleUnlockAttendance() {
    const confirmed = await showConfirm(
      'Buka Kunci Absensi?',
      'Petugas piket yang bersangkutan akan dapat mengedit absensi ini kembali.',
      'Ya, Buka Kunci'
    );
    if (!confirmed) return;

    try {
      setIsProcessing(true);
      const res = await unlockAttendanceAction(activeAttendanceId || attendance.id, workDate, shiftType);
      if (res && !res.success) {
        showAlert('Gagal', res.error || 'Terjadi kesalahan sistem.', 'error');
        return;
      }
      showToast('Kunci absensi berhasil dibuka!', 'success');
      router.refresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal membuka kunci.';
      showAlert('Gagal', msg, 'error');
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleExportForm(backupToDrive = false) {
    if (isPhotoRestricted) {
      showAlert('Akses Dibatasi', 'Petugas hanya dapat melihat dan mengekspor absensi di hari itu.', 'warning');
      return;
    }
    try {
      setIsExporting(true);
      setExportMsg('Mengambil data form...');
      const exportId = activeAttendanceId || attendance.id;
      if (!exportId) {
        showAlert('Tidak Dapat Export', 'Data absensi pada form ini belum ada.', 'info');
        return;
      }
      const res = await getSingleFormExportData(exportId);
      if (res.error || !res.data) {
        showAlert('Tidak Dapat Export', res.error || 'Data absensi pada form ini belum ada.', 'info');
        return;
      }

      setExportMsg('Memproses foto...');
      const { blob, filename } = await generateSingleFormPdf(
        res.data,
        (_cur, _tot, msg) => {
          setExportMsg(msg);
        },
        { skipDownload: backupToDrive }
      );

      if (backupToDrive) {
        setExportMsg('Mengunggah ke Google Drive...');
        const fileBase64 = await blobToBase64(blob);
        const subFolderName = buildPiketDriveSubFolder(
          res.data.work_date,
          res.data.author_name || 'Petugas'
        );

        const uploadRes = await fetch('/api/backup/google-drive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'upload_base64',
            filename,
            subFolderName,
            fileBase64,
          }),
        });
        const uploadJson = await uploadRes.json().catch(() => ({}));
        if (!uploadRes.ok || !uploadJson.success) {
          showAlert(
            'Backup Drive Gagal',
            uploadJson.error || 'Pastikan URL Google Apps Script sudah diatur di Pengaturan -> Monitoring.',
            'error'
          );
          return;
        }
        showAlert(
          'Backup Piket Berhasil!',
          `PDF khusus piket ${res.data.author_name || 'petugas ini'} (${uploadJson.fileName || filename}) berhasil tersimpan di Google Drive.`,
          'success'
        );
      } else {
        showToast('PDF Form Absensi berhasil diunduh!', 'success');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat dokumen PDF.';
      showAlert('Gagal Export', msg, 'error');
    } finally {
      setIsExporting(false);
      setExportMsg(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* 1. Status / Banner Keamanan */}
      {isMaster && (
        <div className="bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/40 dark:to-orange-950/30 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-amber-950 dark:text-amber-200 text-xs shadow-sm">
          <div className="flex items-start gap-2.5">
            <Crown className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-amber-900 dark:text-amber-300 text-sm">Mode Akun Master (Akses Penuh)</p>
              <p className="text-amber-800 dark:text-amber-400 text-xs mt-0.5">
                Anda dapat mengedit absensi kapan pun tanpa batas waktu atau batasan akun.
              </p>
            </div>
          </div>

          {isLocked && (
            <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={handleUnlockAttendance}
                disabled={isProcessing}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 shadow-sm min-h-[36px]"
              >
                {isProcessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unlock className="h-3.5 w-3.5" />}
                Buka Kunci
              </button>
            </div>
          )}
        </div>
      )}

      {isPhotoRestricted && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-4 flex items-start gap-3 text-amber-900 dark:text-amber-300 text-xs shadow-sm">
          <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 flex-shrink-0 mt-0.5">
            <Eye className="h-5 w-5" />
          </div>
          <div>
            <p className="font-bold text-amber-900 dark:text-amber-200 text-sm">Privasi Foto Absensi Aktif</p>
            <p className="text-amber-800 dark:text-amber-300 mt-0.5 leading-relaxed">
              Petugas hanya bisa lihat absensi di hari itu. Foto absen kemarin atau sebelumnya diburamkan 70% dan tidak dapat diperbesar.
            </p>
          </div>
        </div>
      )}

      {scheduleAccess?.hasScheduleAssignment && canEdit && (
        <div className="bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/60 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-blue-900 dark:text-blue-200">
          <div className="flex items-center gap-2.5">
            <CalendarDays className="h-4 w-4 text-blue-600 dark:text-blue-400 flex-shrink-0" />
            <div>
              <span className="font-bold">Petugas Terjadwal (Jadwal Piket): </span>
              <span className="font-semibold">
                {scheduleAccess.assignedOfficers
                  .map((o) => `${o.memberName} (${o.shiftCode})`)
                  .join(', ')}
              </span>
            </div>
          </div>
          <Link
            href={`/schedule?swapDate=${workDate}&swapShift=${shiftType}&swapJob=${attendance.job_type || 'marketer'}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-700 text-blue-700 dark:text-blue-300 font-semibold hover:bg-blue-50 dark:hover:bg-slate-800 transition self-start sm:self-auto"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>Tukar / Ganti Jadwal</span>
          </Link>
        </div>
      )}

      {!isMaster && !canEdit && (
        <>
          {lockReason === 'not_scheduled' && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-amber-900 dark:text-amber-300 text-xs shadow-sm">
              <div className="flex items-start gap-3">
                <Lock className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-amber-900 dark:text-amber-200 text-sm">
                    Absensi Terkunci Sesuai Jadwal Piket
                  </p>
                  <p className="text-amber-800 dark:text-amber-300 mt-0.5 leading-relaxed">
                    Slot piket ini dijadwalkan untuk{' '}
                    <strong>
                      {scheduleAccess?.assignedOfficers
                        .map((o) => `${o.memberName} (${o.shiftCode})`)
                        .join(', ') || 'petugas terjadwal'}
                    </strong>
                    . Hanya petugas yang terjadwal atau Akun Master yang dapat mengisi absensi ini.
                  </p>
                </div>
              </div>
              <Link
                href={`/schedule?swapDate=${workDate}&swapShift=${shiftType}&swapJob=${attendance.job_type || 'marketer'}&mode=replace`}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-xs transition w-full sm:w-auto shrink-0"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>Ajukan Tukar / Ganti</span>
              </Link>
            </div>
          )}

          {lockReason === 'other_user' && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-4 flex items-start gap-3 text-amber-900 dark:text-amber-300 text-xs shadow-sm">
              <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-amber-900 dark:text-amber-300 text-sm">Absensi Diisi Oleh Petugas Lain</p>
                <p className="text-amber-800 dark:text-amber-400 mt-0.5">
                  Absensi shift ini sudah diisi oleh rekan petugas Anda. Penguncian berbasis akun aktif — hanya akun petugas pengisi atau Akun Master yang dapat mengedit absensi ini.
                </p>
              </div>
            </div>
          )}

          {lockReason === 'locked' && (
            <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-2xl p-4 flex items-start gap-3 text-red-800 dark:text-red-300 text-xs shadow-sm">
              <Lock className="h-5 w-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-red-900 dark:text-red-200 text-sm">Absensi Selesai & Terkunci</p>
                <p className="text-red-700 dark:text-red-300 mt-0.5">
                  Absensi shift ini telah difinalisasi dan dikunci. Perubahan tidak dapat dilakukan oleh akun user biasa. Hubungi Akun Master jika membutuhkan koreksi.
                </p>
              </div>
            </div>
          )}

          {lockReason === 'expired' && (
            <div className="bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 rounded-2xl p-4 flex items-start gap-3 text-blue-900 dark:text-blue-300 text-xs shadow-sm">
              <Calendar className="h-5 w-5 text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-blue-900 dark:text-blue-200 text-sm">Batas Waktu Pengisian Berakhir (48 Jam)</p>
                <p className="text-blue-800 dark:text-blue-300 mt-0.5">
                  Absensi shift ini telah melewati batas toleransi pengisian (48 jam) dan otomatis terkunci dalam mode <em>baca (read-only)</em>. Hubungi Akun Master jika membutuhkan koreksi data.
                </p>
              </div>
            </div>
          )}

          {lockReason === 'future' && (
            <div className="bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-4 flex items-start gap-3 text-gray-700 dark:text-slate-300 text-xs shadow-sm">
              <Calendar className="h-5 w-5 text-gray-500 dark:text-slate-400 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-gray-900 dark:text-slate-100 text-sm">Absensi Belum Dimulai</p>
                <p className="text-gray-600 dark:text-slate-400 mt-0.5">
                  Tanggal shift ini berada di masa depan. Pengisian absensi baru dapat dilakukan pada saat hari piket tiba.
                </p>
              </div>
            </div>
          )}
        </>
      )}

      {/* 2. Bukti Piket 1: Mulai Kerja */}
      <SingleUpload
        key={`${attendance.job_type}-mulai`}
        title="1. Bukti Piket — Mulai Kerja"
        kind="mulai"
        attendanceId={activeAttendanceId}
        userId={userId}
        userName={userName}
        workDate={workDate}
        shiftType={shiftType}
        jobType={attendance.job_type}
        initialAttachment={mulaiAttachment}
        onSaved={handleMulaiSaved}
        onAttendanceCreated={setActiveAttendanceId}
        canEdit={canEdit}
        isOwner={isOwner}
        onOpenLightbox={handleOpenLightbox}
        isPhotoRestricted={isPhotoRestricted}
      />

      {/* 3. Bukti Piket 2: Selesai Kerja */}
      <SingleUpload
        key={`${attendance.job_type}-selesai`}
        title="2. Bukti Piket — Selesai Kerja"
        kind="selesai"
        attendanceId={activeAttendanceId}
        userId={userId}
        userName={userName}
        workDate={workDate}
        shiftType={shiftType}
        jobType={attendance.job_type}
        initialAttachment={selesaiAttachment}
        onSaved={handleSelesaiSaved}
        onAttendanceCreated={setActiveAttendanceId}
        canEdit={canEdit}
        isOwner={isOwner}
        onOpenLightbox={handleOpenLightbox}
        isPhotoRestricted={isPhotoRestricted}
      />

      {/* 4. Bukti Aktivitas Piket (Minimal 2 Gambar) */}
      <ActivityUpload
        key={`${attendance.job_type}-aktivitas`}
        attendanceId={activeAttendanceId}
        userId={userId}
        userName={userName}
        workDate={workDate}
        shiftType={shiftType}
        jobType={attendance.job_type}
        initialAttachments={currentAttachments}
        onSaved={handleAktivitasSaved}
        onAttendanceCreated={setActiveAttendanceId}
        canEdit={canEdit}
        isOwner={isOwner}
        onOpenLightbox={handleOpenLightbox}
        isPhotoRestricted={isPhotoRestricted}
      />

      {/* 5. Catatan Piket */}
      <NoteAutosave
        key={`${attendance.job_type}-note`}
        attendanceId={activeAttendanceId}
        initialNote={attendance.note}
        canEdit={canEdit}
        workDate={workDate}
        shiftType={shiftType}
        jobType={attendance.job_type}
        onAttendanceCreated={setActiveAttendanceId}
      />

      {/* 6. Export Laporan Form Ini (PDF) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border border-gray-100 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 transition-colors">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-100 dark:border-blue-900 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0 mt-0.5">
            <FileDown className="h-5 w-5" />
          </div>
          <div>
            <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100">
              Export PDF Form Ini
            </h4>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              Download dokumen laporan PDF khusus bukti piket &amp; aktivitas pada shift dan pekerjaan ini.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => handleExportForm(false)}
            disabled={isExporting}
            className="w-full sm:w-auto px-4 py-2.5 bg-blue-50 dark:bg-blue-950/50 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded-xl text-xs font-semibold shadow-xs transition-colors flex items-center justify-center gap-2 min-h-[44px] cursor-pointer"
          >
            {isExporting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400" />
                <span>{exportMsg || 'Membuat PDF...'}</span>
              </>
            ) : (
              <>
                <FileDown className="h-4 w-4" />
                <span>Download PDF Form Ini</span>
              </>
            )}
          </button>

          {isOwner && (
            <button
              type="button"
              onClick={() => handleExportForm(true)}
              disabled={isExporting}
              className="w-full sm:w-auto px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold shadow-xs transition-colors flex items-center justify-center gap-2 min-h-[44px] cursor-pointer"
              title="Simpan PDF khusus shift & petugas ini langsung ke folder Google Drive"
            >
              <CloudUpload className="h-4 w-4" />
              <span>Backup ke Drive</span>
            </button>
          )}
        </div>
      </div>

      {/* 7. Aksi Bawah & Tombol Selesai */}
      <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-slate-900 p-4 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm">
        <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-300">
          <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400 flex-shrink-0" />
          <span>Semua foto dan catatan <strong>tersimpan otomatis</strong>.</span>
        </div>

        <Link
          href="/"
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold transition-colors min-h-[44px]"
        >
          Selesai & Kembali ke Dashboard
        </Link>
      </div>

      {/* 8. Lightbox Terpadu Seluruh Form Absensi: Mulai -> Selesai -> Aktivitas */}
      <ImageLightbox
        open={lightboxOpen}
        close={() => setLightboxOpen(false)}
        slides={unifiedSlides}
        index={lightboxIndex}
      />
    </div>
  );
}
