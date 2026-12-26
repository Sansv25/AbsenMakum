'use client';

import { useRef, useState, useEffect } from 'react';
import { Camera, Upload, Trash2, Loader2, CheckCircle2, Lock, ZoomIn, HardDrive, Eye, Clipboard } from 'lucide-react';
import { CameraModal } from './camera-modal';
import { ImageLightbox, formatFileSize, fetchImageMeta } from '@/components/ui/image-lightbox';
import { compressImage, isImageFile } from '@/lib/image';
import { createClient } from '@/lib/supabase/client';
import { showAlert, showConfirm, showToast } from '@/lib/swal';
import { claimDeviceAction, ensureAttendanceAction } from '@/app/(app)/absen/[date]/[shift]/actions';
import type { AttachmentWithUrl } from '@/lib/data/attendance';
import type { AttachmentKind, ShiftType, JobType } from '@/lib/supabase/types';

interface SingleUploadProps {
  title: string;
  kind: AttachmentKind; // 'mulai' | 'selesai'
  attendanceId: string;
  userId: string;
  userName?: string;
  workDate: string;
  shiftType: ShiftType;
  jobType?: JobType;
  initialAttachment?: AttachmentWithUrl | null;
  onSaved: (attachment?: AttachmentWithUrl | null) => void;
  onAttendanceCreated?: (id: string) => void;
  canEdit?: boolean;
  isOwner?: boolean;
  onOpenLightbox?: (url: string) => void;
  isPhotoRestricted?: boolean;
}

export function SingleUpload({
  title,
  kind,
  attendanceId,
  userId,
  userName,
  workDate,
  shiftType,
  jobType = 'marketer',
  initialAttachment,
  onSaved,
  onAttendanceCreated,
  canEdit = true,
  isOwner = false,
  onOpenLightbox,
  isPhotoRestricted = false,
}: SingleUploadProps) {
  const [attachment, setAttachment] = useState<AttachmentWithUrl | null>(
    initialAttachment ?? null
  );

  useEffect(() => {
    setAttachment(initialAttachment ?? null);
  }, [initialAttachment, attendanceId]);

  const [resolvedSize, setResolvedSize] = useState<string | null>(null);

  useEffect(() => {
    if (attachment?.fileSize) {
      setResolvedSize(formatFileSize(attachment.fileSize));
      return;
    }
    if (attachment?.signedUrl) {
      let active = true;
      fetchImageMeta(attachment.signedUrl).then((meta) => {
        if (active && meta.sizeText) {
          setResolvedSize(meta.sizeText);
        }
      });
      return () => {
        active = false;
      };
    } else {
      setResolvedSize(null);
    }
  }, [attachment?.signedUrl, attachment?.fileSize]);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ownerQuickInputEnabled = isOwner && canEdit && !isPhotoRestricted;

  async function handlePasteClipboardButton() {
    if (!ownerQuickInputEnabled || uploading || deleting) return;
    try {
      if (!navigator.clipboard || !navigator.clipboard.read) {
        showAlert(
          'Paste Gambar',
          'Klik di dalam kartu ini lalu tekan Ctrl + V untuk menempelkan gambar.',
          'info'
        );
        return;
      }
      setStatusMsg('Membaca clipboard...');
      const clipboardItems = await navigator.clipboard.read();
      for (const item of clipboardItems) {
        for (const type of item.types) {
          if (type.startsWith('image/')) {
            const blob = await item.getType(type);
            const ext = type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
            const file = new File([blob], `paste-${kind}-${Date.now()}.${ext}`, { type });
            await handleFileProcess(file);
            return;
          }
        }
      }
      setStatusMsg(null);
      showAlert(
        'Clipboard Kosong',
        'Tidak ada gambar di clipboard. Salin gambar / screenshot terlebih dahulu lalu klik Paste lagi.',
        'info'
      );
    } catch {
      setStatusMsg(null);
      showAlert(
        'Akses Clipboard',
        'Klik di dalam kartu ini lalu tekan Ctrl + V untuk menempelkan gambar langsung.',
        'info'
      );
    }
  }

  function handleCardPaste(e: React.ClipboardEvent<HTMLDivElement>) {
    if (!ownerQuickInputEnabled || uploading || deleting) return;
    const activeEl = document.activeElement;
    if (
      activeEl &&
      (activeEl.tagName === 'TEXTAREA' ||
        (activeEl.tagName === 'INPUT' && (activeEl as HTMLInputElement).type === 'text'))
    ) {
      return;
    }

    let pastedFile: File | null = null;
    if (e.clipboardData?.items) {
      for (const item of Array.from(e.clipboardData.items)) {
        if (item.type.startsWith('image/')) {
          pastedFile = item.getAsFile();
          if (pastedFile) break;
        }
      }
    } else if (e.clipboardData?.files?.[0] && e.clipboardData.files[0].type.startsWith('image/')) {
      pastedFile = e.clipboardData.files[0];
    }

    if (pastedFile) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation?.();
      void handleFileProcess(pastedFile);
    }
  }

  function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
    if (!ownerQuickInputEnabled || uploading || deleting) return;
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  }

  function handleDragLeave(e: React.DragEvent<HTMLDivElement>) {
    if (!ownerQuickInputEnabled) return;
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    if (!ownerQuickInputEnabled || uploading || deleting) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      const imgFile = Array.from(files).find(isImageFile) || files[0];
      if (imgFile) {
        void handleFileProcess(imgFile);
      }
    }
  }

  async function handleFileProcess(file: File) {
    if (!isImageFile(file)) {
      showAlert('Format Tidak Didukung', 'Harap pilih file gambar (JPG, PNG, WebP, HEIC).', 'warning');
      return;
    }

    try {
      setUploading(true);
      setStatusMsg('Mengompres foto (~2MB)...');

      // 1. Kompres gambar dengan target ~2MB
      const compressed = await compressImage(file);

      setStatusMsg('Mengunggah foto...');
      const supabase = createClient();

      let targetAttendanceId = attendanceId;
      if (!targetAttendanceId) {
        const ensured = await ensureAttendanceAction(workDate, shiftType, jobType);
        if (!ensured.attendanceId) {
          throw new Error(ensured.error || 'Tidak diizinkan mengisi slot piket ini.');
        }
        targetAttendanceId = ensured.attendanceId;
        onAttendanceCreated?.(targetAttendanceId);
      }

      // 2. Upload file baru ke Storage terlebih dahulu (aman dari resiko data hilang)
      const uuid = crypto.randomUUID();
      const storagePath = `${userId}/${workDate}/${shiftType}/${kind}-${uuid}.jpg`;

      const { error: uploadError } = await supabase.storage
        .from('evidence')
        .upload(storagePath, compressed, {
          contentType: 'image/jpeg',
          upsert: true,
        });

      if (uploadError) throw new Error(uploadError.message);

      // 3. Simpan baris ke tabel attachments
      const { data: inserted, error: dbError } = await supabase
        .from('attachments')
        .insert({
          attendance_id: targetAttendanceId,
          user_id: userId,
          kind,
          storage_path: storagePath,
          sort_order: 0,
        })
        .select()
        .single();

      if (dbError) throw new Error(dbError.message);

      // 4. Setelah file baru berhasil tersimpan, hapus file lama (jika ada)
      if (attachment) {
        try {
          await Promise.all([
            supabase.storage.from('evidence').remove([attachment.storage_path]),
            supabase.from('attachments').delete().eq('id', attachment.id),
          ]);
        } catch {
          // non-blocking
        }
      }

      // 5. Pastikan attendance tercatat atas nama akun user yang mengunggah
      try {
        await claimDeviceAction(targetAttendanceId, workDate, shiftType);
      } catch {
        // non-blocking
      }

      // 6. Buat signed URL untuk pratinjau langsung
      const { data: signed } = await supabase.storage
        .from('evidence')
        .createSignedUrl(storagePath, 3600);

      const newAttachment: AttachmentWithUrl = {
        ...inserted,
        signedUrl: signed?.signedUrl ?? null,
        fileSize: compressed.size,
      };

      setAttachment(newAttachment);

      setStatusMsg('Tersimpan');
      showToast(`Foto ${title} berhasil disimpan`, 'success');
      setTimeout(() => setStatusMsg(null), 3000);
      onSaved(newAttachment);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal mengunggah foto.';
      showAlert('Gagal Unggah', msg, 'error');
      setStatusMsg(null);
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete() {
    if (!attachment) return;
    const confirmed = await showConfirm(
      'Hapus Foto?',
      `Apakah Anda yakin ingin menghapus foto ${title}?`,
      'Ya, Hapus',
      true
    );
    if (!confirmed) return;

    // Optimistic UI update: langsung hilangkan foto dari tampilan agar responsif
    const prevAttachment = attachment;
    setAttachment(null);

    try {
      setDeleting(true);
      const supabase = createClient();

      // Hapus paralel dari Storage & DB
      await Promise.all([
        supabase.storage.from('evidence').remove([prevAttachment.storage_path]),
        supabase.from('attachments').delete().eq('id', prevAttachment.id),
      ]);

      showToast(`Foto ${title} berhasil dihapus`, 'info');
      onSaved(null);
    } catch {
      setAttachment(prevAttachment);
      showAlert('Gagal', 'Terjadi kesalahan saat menghapus foto.', 'error');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      tabIndex={ownerQuickInputEnabled ? 0 : undefined}
      onPaste={handleCardPaste}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`bg-white dark:bg-slate-900 rounded-2xl p-5 border shadow-sm space-y-3 transition-colors outline-none ${
        isDragging
          ? 'border-blue-500 ring-2 ring-blue-500/30 bg-blue-50/40 dark:bg-blue-950/30'
          : ownerQuickInputEnabled
          ? 'border-gray-100 dark:border-slate-800 focus:border-blue-400 dark:focus:border-blue-600'
          : 'border-gray-100 dark:border-slate-800'
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="font-semibold text-gray-900 dark:text-slate-100 text-sm flex items-center gap-2">
          {title}
          {attachment && (
            <span className="text-xs font-normal text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-950/60 border border-green-200 dark:border-green-800 px-2 py-0.5 rounded-full flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" /> Ada foto
            </span>
          )}
          {ownerQuickInputEnabled && (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              Owner: Paste / Drag
            </span>
          )}
        </h3>
        {statusMsg && (
          <span className="text-xs text-blue-600 dark:text-blue-400 font-medium flex items-center gap-1">
            {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
            {statusMsg}
          </span>
        )}
      </div>

      {attachment?.signedUrl ? (
        <div className="space-y-3">
          <div
            onClick={() => {
              if (isPhotoRestricted) return;
              if (attachment?.signedUrl) {
                if (onOpenLightbox) {
                  onOpenLightbox(attachment.signedUrl);
                } else {
                  setLightboxOpen(true);
                }
              }
            }}
            className={`group relative rounded-xl overflow-hidden border border-gray-200 dark:border-slate-700 bg-black/5 dark:bg-black/30 aspect-[4/3] flex items-center justify-center transition-all shadow-xs ${
              isPhotoRestricted
                ? 'cursor-not-allowed select-none'
                : 'cursor-pointer hover:border-blue-400 dark:hover:border-blue-500'
            }`}
            title={
              isPhotoRestricted
                ? 'Petugas hanya bisa lihat absensi di hari itu'
                : 'Klik untuk memperbesar / Fullscreen (bisa di-zoom)'
            }
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={attachment.signedUrl}
              alt={title}
              style={isPhotoRestricted ? { filter: 'blur(14px)' } : undefined}
              className={`w-full h-full object-contain ${
                isPhotoRestricted
                  ? 'scale-110 pointer-events-none'
                  : 'group-hover:scale-[1.01] transition-transform duration-200'
              }`}
            />
            {isPhotoRestricted ? (
              <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px] flex flex-col items-center justify-center p-3 text-center text-white select-none z-10">
                <div className="w-10 h-10 rounded-full bg-white/20 backdrop-blur-xs flex items-center justify-center mb-1.5 text-white shadow-sm ring-1 ring-white/30">
                  <Eye className="h-5 w-5" />
                </div>
                <p className="text-xs sm:text-sm font-semibold text-white drop-shadow max-w-[85%] leading-snug">
                  Petugas hanya bisa lihat absensi di hari itu
                </p>
              </div>
            ) : (
              <>
                {/* Size pill indicator */}
                {resolvedSize && (
                  <div className="absolute top-2.5 left-2.5 bg-black/75 backdrop-blur-xs text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 shadow-md pointer-events-none">
                    <HardDrive className="h-3 w-3" />
                    <span>{resolvedSize}</span>
                  </div>
                )}
                {/* Zoom pill indicator */}
                <div className="absolute bottom-2.5 right-2.5 bg-black/65 hover:bg-black/85 backdrop-blur-xs text-white px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 shadow-md pointer-events-none transition-colors">
                  <ZoomIn className="h-3.5 w-3.5" />
                  <span>Perbesar / Fullscreen</span>
                </div>
              </>
            )}
          </div>

          {canEdit && !isPhotoRestricted ? (
            <div className="flex items-center gap-2 flex-wrap">
              {ownerQuickInputEnabled && (
                <button
                  type="button"
                  onClick={handlePasteClipboardButton}
                  disabled={uploading || deleting}
                  className="py-2 px-3 border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 text-xs font-semibold rounded-xl transition-colors min-h-[44px] flex items-center justify-center gap-1.5 cursor-pointer"
                  title="Tempel gambar dari clipboard (atau fokus kartu lalu Ctrl+V / drag gambar ke kartu)"
                >
                  <Clipboard className="h-4 w-4" />
                  <span>Paste</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading || deleting}
                className="flex-1 py-2 px-3 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 text-xs font-medium rounded-xl transition-colors min-h-[44px] flex items-center justify-center gap-2"
              >
                <Upload className="h-4 w-4" />
                Ganti File
              </button>
              <button
                type="button"
                onClick={() => setCameraOpen(true)}
                disabled={uploading || deleting}
                className="flex-1 py-2 px-3 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 text-xs font-medium rounded-xl transition-colors min-h-[44px] flex items-center justify-center gap-2"
              >
                <Camera className="h-4 w-4" />
                Ganti Kamera
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={uploading || deleting}
                className="p-2.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-800 rounded-xl transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
                aria-label="Hapus Foto"
              >
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </button>
            </div>
          ) : (
            <div className="text-center py-1">
              <span className="inline-flex items-center gap-1 text-[11px] text-gray-400 dark:text-slate-400 bg-gray-50 dark:bg-slate-800/60 px-2.5 py-1 rounded-full border border-gray-100 dark:border-slate-700">
                <Lock className="h-3 w-3" /> Foto tersimpan (Mode Hanya-Lihat)
              </span>
            </div>
          )}
        </div>
      ) : canEdit ? (
        <div
          className={`border-2 border-dashed rounded-2xl p-6 text-center space-y-4 transition-colors ${
            isDragging
              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40'
              : 'border-gray-200 dark:border-slate-700 hover:border-blue-400 dark:hover:border-blue-500 bg-gray-50/40 dark:bg-slate-800/30'
          }`}
        >
          <p className="text-xs text-gray-500 dark:text-slate-400">
            {ownerQuickInputEnabled
              ? isDragging
                ? 'Lepaskan gambar di sini untuk mengunggah foto...'
                : 'Ambil foto dengan kamera, pilih file, drag & drop gambar ke kotak ini, atau paste (Ctrl+V / tombol Paste).'
              : 'Ambil foto selfie di meja kerja dengan kamera atau pilih dari galeri perangkat.'}
          </p>

          <div className="flex flex-col sm:flex-row gap-2 justify-center flex-wrap">
            {ownerQuickInputEnabled && (
              <button
                type="button"
                onClick={handlePasteClipboardButton}
                disabled={uploading}
                className="py-2.5 px-4 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 font-semibold text-xs rounded-xl transition-colors min-h-[44px] flex items-center justify-center gap-2 cursor-pointer"
                title="Tempel screenshot/gambar langsung dari clipboard"
              >
                <Clipboard className="h-4 w-4" />
                Paste Gambar
              </button>
            )}
            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              disabled={uploading}
              className="py-2.5 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 dark:disabled:bg-blue-900 text-white font-medium text-xs rounded-xl transition-colors min-h-[44px] flex items-center justify-center gap-2 shadow-sm"
            >
              <Camera className="h-4 w-4" />
              Ambil Foto (Kamera)
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="py-2.5 px-4 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 disabled:bg-gray-100 dark:disabled:bg-slate-800 text-gray-700 dark:text-slate-200 font-medium text-xs rounded-xl transition-colors min-h-[44px] flex items-center justify-center gap-2"
            >
              <Upload className="h-4 w-4" />
              Pilih dari File
            </button>
          </div>
        </div>
      ) : (
        <div className="border border-dashed border-gray-200 dark:border-slate-700 rounded-2xl p-6 text-center space-y-1">
          <Lock className="h-5 w-5 mx-auto text-gray-300 dark:text-slate-600" />
          <p className="text-xs text-gray-400 dark:text-slate-400">Belum ada foto yang diunggah (Terkunci).</p>
        </div>
      )}

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.heic,.heif"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            handleFileProcess(file);
            e.target.value = '';
          }
        }}
      />

      <CameraModal
        isOpen={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(file) => handleFileProcess(file)}
        userName={userName}
        initialFacingMode="user"
      />

      {!onOpenLightbox && (
        <ImageLightbox
          open={lightboxOpen}
          close={() => setLightboxOpen(false)}
          slides={
            attachment?.signedUrl
              ? [{ src: attachment.signedUrl, title, fileSize: attachment.fileSize ?? undefined }]
              : []
          }
        />
      )}
    </div>
  );
}
