'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import {
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  ImageIcon,
  Loader2,
  Lock,
  ShieldAlert,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import { compressImage, formatFileSize } from '@/lib/ticketing/compressImage';
import { formatDateWITA, getStatusBadgeClass } from '@/lib/ticketing/format';
import type { TicketStatus } from '@/lib/ticketing/types';

interface PublicPhotoTicketInfo {
  id: string;
  name: string;
  customer_id: string;
  status: TicketStatus;
  statusLabel: string;
  categoryLabel: string;
  ticket_number: string | null;
  created_at: string | null;
  canUpload: boolean;
}

interface PublicTicketPhotoItem {
  id: string;
  storage_path: string;
  mime: string;
  size_bytes: number;
  created_at: string | null;
  signedUrl: string;
}

function PublicTicketPhotoUploadContent() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const ticketId = typeof params?.id === 'string' ? params.id : '';
  const exp = searchParams.get('exp') || '';
  const sig = searchParams.get('sig') || '';

  const [loading, setLoading] = useState(true);
  const [ticket, setTicket] = useState<PublicPhotoTicketInfo | null>(null);
  const [images, setImages] = useState<PublicTicketPhotoItem[]>([]);
  const [maxPhotos, setMaxPhotos] = useState(5);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const apiQuery = `exp=${encodeURIComponent(exp)}&sig=${encodeURIComponent(sig)}`;

  const fetchPhotos = useCallback(async () => {
    if (!ticketId || !exp || !sig) {
      setErrorMsg('Tautan upload foto tidak lengkap atau tidak valid.');
      setLoading(false);
      return;
    }

    try {
      const res = await fetch(`/api/public/ticket-photos/${encodeURIComponent(ticketId)}?${apiQuery}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memuat halaman upload foto.');
      }
      setTicket(data.ticket);
      setImages(Array.isArray(data.images) ? data.images : []);
      if (typeof data.maxPhotos === 'number') setMaxPhotos(data.maxPhotos);
      setErrorMsg(null);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat data tiket.');
    } finally {
      setLoading(false);
    }
  }, [ticketId, exp, sig, apiQuery]);

  useEffect(() => {
    void fetchPhotos();
  }, [fetchPhotos]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      if (!ticket || !ticket.canUpload || uploading) return;

      const remaining = Math.max(0, maxPhotos - images.length);
      if (remaining <= 0) {
        setActionError(`Maksimal ${maxPhotos} foto per tiket sudah tercapai.`);
        return;
      }

      const rawFiles = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
      if (rawFiles.length === 0) {
        setActionError('Pilih file gambar yang valid (JPG, PNG, WEBP).');
        return;
      }

      const selected = rawFiles.slice(0, remaining);
      setUploading(true);
      setActionError(null);
      setActionSuccess(null);

      try {
        const formData = new FormData();
        for (let i = 0; i < selected.length; i++) {
          const compressed = await compressImage(selected[i]);
          formData.append('files', compressed.file);
        }

        const res = await fetch(
          `/api/public/ticket-photos/${encodeURIComponent(ticket.id)}?${apiQuery}`,
          {
            method: 'POST',
            body: formData,
          }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Gagal mengunggah foto.');
        }

        if (Array.isArray(data.images)) {
          setImages(data.images);
        } else {
          await fetchPhotos();
        }
        const count = Number(data.uploadedCount || selected.length);
        setActionSuccess(
          `✓ ${count} foto berhasil diunggah dan akan ikut dikirim ke CS ICONNET.`
        );
      } catch (err: unknown) {
        setActionError(err instanceof Error ? err.message : 'Gagal mengunggah foto.');
      } finally {
        setUploading(false);
      }
    },
    [ticket, uploading, maxPhotos, images.length, apiQuery, fetchPhotos]
  );

  const handlePasteFromClipboard = useCallback(async () => {
    if (!ticket?.canUpload || uploading) return;
    setActionError(null);

    if (typeof navigator === 'undefined' || !navigator.clipboard?.read) {
      setActionError(
        'Browser ini tidak mendukung tombol Paste langsung. Silakan tekan Ctrl+V di keyboard atau pilih foto manual.'
      );
      return;
    }

    try {
      const clipboardItems = await navigator.clipboard.read();
      const pastedFiles: File[] = [];

      for (const item of clipboardItems) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (!imgType) continue;
        const blob = await item.getType(imgType);
        const ext = imgType === 'image/png' ? 'png' : imgType === 'image/webp' ? 'webp' : 'jpg';
        pastedFiles.push(
          new File([blob], `paste_${Date.now()}_${pastedFiles.length}.${ext}`, { type: imgType })
        );
      }

      if (pastedFiles.length === 0) {
        setActionError('Tidak ada gambar di clipboard. Salin/screenshot gambar terlebih dahulu lalu klik Tempel Gambar.');
        return;
      }

      await handleUploadFiles(pastedFiles);
    } catch {
      setActionError(
        'Izin clipboard belum diberikan atau browser memblokir baca otomatis. Coba tekan Ctrl+V langsung di halaman ini atau pilih file foto.'
      );
    }
  }, [ticket?.canUpload, uploading, handleUploadFiles]);

  // Mendukung paste Ctrl+V gambar langsung di halaman
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!ticket?.canUpload || uploading) return;
      const items = Array.from(e.clipboardData?.items || []);
      const pastedFiles: File[] = [];
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) pastedFiles.push(f);
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void handleUploadFiles(pastedFiles);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [ticket?.canUpload, uploading, handleUploadFiles]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-400">
          <Loader2 className="h-8 w-8 animate-spin text-emerald-400" />
          <p className="text-sm font-medium">Memuat formulir foto tiket...</p>
        </div>
      </div>
    );
  }

  if (errorMsg || !ticket) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-rose-800/70 rounded-3xl p-6 text-center space-y-3 shadow-xl">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-950/70 border border-rose-800 flex items-center justify-center text-rose-400">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="text-base font-bold text-white">Tautan Tidak Valid / Kedaluwarsa</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            {errorMsg || 'Link upload foto tidak valid atau masa berlakunya sudah habis.'}
          </p>
        </div>
      </div>
    );
  }

  const remainingSlots = Math.max(0, maxPhotos - images.length);
  const uploadEnabled = ticket.canUpload && remainingSlots > 0;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 py-6 px-4 sm:px-6">
      <div className="max-w-xl mx-auto space-y-5">
        {/* Header Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-lg space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2.5 rounded-2xl bg-emerald-950/60 border border-emerald-800/70 text-emerald-400 shrink-0">
                <Camera className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                  Lampiran Foto Tiket ICONNET
                </p>
                <h1 className="text-lg font-extrabold text-white truncate">{ticket.name}</h1>
              </div>
            </div>
            <span
              className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold border ${getStatusBadgeClass(
                ticket.status
              )}`}
            >
              {ticket.statusLabel}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 pt-1 border-t border-slate-800/80">
            <span className="font-mono font-bold text-slate-200 bg-slate-800 px-2.5 py-1 rounded-lg">
              ID: {ticket.customer_id}
            </span>
            <span className="bg-blue-950/50 text-blue-300 border border-blue-800/60 px-2.5 py-1 rounded-lg font-semibold">
              {ticket.categoryLabel}
            </span>
            {ticket.ticket_number && (
              <span className="font-mono font-bold bg-emerald-950/60 text-emerald-300 border border-emerald-800/60 px-2.5 py-1 rounded-lg">
                No. Tiket: {ticket.ticket_number}
              </span>
            )}
            {ticket.created_at && (
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 ml-auto">
                <Clock className="h-3 w-3" />
                {formatDateWITA(ticket.created_at)}
              </span>
            )}
          </div>
        </div>

        {/* Alerts */}
        {actionError && (
          <div className="p-3.5 rounded-2xl bg-rose-950/50 border border-rose-800 text-rose-300 text-xs font-semibold flex items-center justify-between gap-2">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="p-1 hover:bg-rose-900/50 rounded-lg"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {actionSuccess && (
          <div className="p-3.5 rounded-2xl bg-emerald-950/50 border border-emerald-800 text-emerald-300 text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{actionSuccess}</span>
          </div>
        )}

        {/* Upload Area */}
        {uploadEnabled ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files);
              }
            }}
            onClick={() => !uploading && fileInputRef.current?.click()}
            className={`cursor-pointer rounded-3xl border-2 border-dashed p-6 text-center transition space-y-3 ${
              isDragging
                ? 'border-emerald-400 bg-emerald-950/35'
                : 'border-slate-700 bg-slate-900/80 hover:border-blue-500 hover:bg-slate-900'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleUploadFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            <div className="mx-auto w-12 h-12 rounded-2xl bg-blue-950/60 border border-blue-800/70 flex items-center justify-center text-blue-400">
              {uploading ? (
                <Loader2 className="h-6 w-6 animate-spin" />
              ) : (
                <Upload className="h-6 w-6" />
              )}
            </div>

            <div className="space-y-1">
              <p className="text-sm font-bold text-white">
                {uploading
                  ? 'Mengompresi & mengunggah foto...'
                  : 'Ketuk untuk Pilih Foto atau Tarik Gambar ke Sini'}
              </p>
              <p className="text-xs text-slate-400">
                Mendukung galeri/kamera HP, drag &amp; drop, atau paste (Ctrl+V). Tersisa{' '}
                <strong className="text-emerald-400">{remainingSlots}</strong> dari {maxPhotos} slot foto.
              </p>
            </div>

            <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                disabled={uploading}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!uploading) fileInputRef.current?.click();
                }}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
              >
                <Camera className="h-4 w-4" />
                <span>Pilih Foto</span>
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={(e) => {
                  e.stopPropagation();
                  void handlePasteFromClipboard();
                }}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
              >
                <ClipboardPaste className="h-4 w-4" />
                <span>Tempel / Paste Gambar</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 text-xs text-slate-300 flex items-center gap-2.5">
            <Lock className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              {!ticket.canUpload
                ? 'Tiket sudah selesai, sehingga upload foto tambahan ditutup.'
                : `Batas maksimal ${maxPhotos} foto untuk tiket ini sudah terpenuhi.`}
            </span>
          </div>
        )}

        {/* Gallery of Existing Uploaded Images */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ImageIcon className="h-4 w-4 text-blue-400" />
              <h2 className="text-sm font-bold text-white">
                Foto yang Sudah Masuk ({images.length}/{maxPhotos})
              </h2>
            </div>
            <span className="text-[11px] text-slate-400">Fokus lampiran foto</span>
          </div>

          {images.length === 0 ? (
            <div className="py-8 text-center rounded-2xl bg-slate-950/60 border border-slate-800/80 text-xs text-slate-400">
              Belum ada foto yang diunggah untuk tiket ini.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {images.map((img, idx) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => img.signedUrl && setZoomUrl(img.signedUrl)}
                  className="group relative rounded-2xl overflow-hidden border border-slate-800 bg-slate-950 text-left focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {img.signedUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={img.signedUrl}
                      alt={`Foto ${idx + 1}`}
                      className="w-full h-36 object-cover group-hover:scale-105 transition-transform duration-200"
                    />
                  ) : (
                    <div className="w-full h-36 flex items-center justify-center text-slate-500 text-xs">
                      Gagal muat gambar
                    </div>
                  )}
                  <div className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-950/75 text-white opacity-80 group-hover:opacity-100">
                    <ZoomIn className="h-3.5 w-3.5" />
                  </div>
                  <div className="p-2 bg-slate-950/90 border-t border-slate-800 space-y-0.5">
                    <div className="text-[11px] font-bold text-slate-200">
                      Foto #{idx + 1} • {formatFileSize(img.size_bytes)}
                    </div>
                    {img.created_at && (
                      <div className="text-[10px] text-slate-400 truncate">
                        {formatDateWITA(img.created_at)}
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Lightbox Zoom Modal */}
      {zoomUrl && (
        <div
          onClick={() => setZoomUrl(null)}
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setZoomUrl(null)}
            className="absolute top-4 right-4 p-2 rounded-xl bg-slate-800 text-white hover:bg-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoomUrl}
            alt="Preview Foto"
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[88vh] rounded-2xl border border-slate-700 shadow-2xl object-contain"
          />
        </div>
      )}
    </div>
  );
}

export default function PublicTicketPhotoUploadPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
          <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
        </div>
      }
    >
      <PublicTicketPhotoUploadContent />
    </Suspense>
  );
}
