'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Loader2,
  ShieldAlert,
  XCircle,
} from 'lucide-react';

interface PendingSummary {
  customerId: string;
  name: string;
  categoryLabel: string;
  recentDate: string | null;
  recentStatus: string | null;
  recentTicketNumber: string | null;
  expiresAt: number;
}

function WaConfirmContent() {
  const searchParams = useSearchParams();
  const g = searchParams.get('g') || '';
  const c = searchParams.get('c') || '';
  const exp = searchParams.get('exp') || '';
  const sig = searchParams.get('sig') || '';

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState<'confirm' | 'cancel' | null>(null);
  const [pending, setPending] = useState<PendingSummary | null>(null);
  const [state, setState] = useState<'pending' | 'confirmed' | 'canceled' | 'expired' | 'invalid'>('pending');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [photoUploadUrl, setPhotoUploadUrl] = useState<string | null>(null);

  const queryStr = `g=${encodeURIComponent(g)}&c=${encodeURIComponent(c)}&exp=${encodeURIComponent(exp)}&sig=${encodeURIComponent(sig)}`;

  const loadPending = useCallback(async () => {
    if (!g || !c || !exp || !sig) {
      setState('invalid');
      setErrorMsg('Tautan konfirmasi tidak lengkap atau tidak valid.');
      setLoading(false);
      return;
    }

    try {
      const res = await fetch(`/api/public/wa-confirm?${queryStr}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        setState('invalid');
        setErrorMsg(data.error || 'Tautan konfirmasi tidak valid atau kedaluwarsa.');
        return;
      }
      if (data.status !== 'pending' || !data.pending) {
        setState('expired');
        return;
      }
      setPending(data.pending);
      setState('pending');
    } catch (err: unknown) {
      setState('invalid');
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memuat data konfirmasi.');
    } finally {
      setLoading(false);
    }
  }, [g, c, exp, sig, queryStr]);

  useEffect(() => {
    void loadPending();
  }, [loadPending]);

  const handleDecision = async (action: 'confirm' | 'cancel') => {
    if (submitting || state !== 'pending') return;
    setSubmitting(action);
    setErrorMsg(null);

    try {
      const res = await fetch(`/api/public/wa-confirm?${queryStr}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memproses pilihan.');
      }

      if (data.status === 'confirmed') {
        setState('confirmed');
        setPhotoUploadUrl(data.photoUploadUrl || null);
      } else if (data.status === 'canceled') {
        setState('canceled');
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Terjadi kesalahan.');
    } finally {
      setSubmitting(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-400">
          <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
          <p className="text-sm font-medium">Memeriksa konfirmasi tiket...</p>
        </div>
      </div>
    );
  }

  if (state === 'invalid') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-rose-800/70 rounded-3xl p-6 text-center space-y-3 shadow-xl">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-950/70 border border-rose-800 flex items-center justify-center text-rose-400">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="text-base font-bold text-white">Tautan Tidak Valid / Kedaluwarsa</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            {errorMsg || 'Link konfirmasi sudah tidak berlaku.'}
          </p>
        </div>
      </div>
    );
  }

  if (state === 'expired') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-3xl p-6 text-center space-y-3 shadow-xl">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-300">
            <Clock className="h-6 w-6" />
          </div>
          <h1 className="text-base font-bold text-white">Sudah Diproses / Kedaluwarsa</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Formulir ini sudah diproses sebelumnya (dilanjutkan atau dibatalkan) atau sudah melewati batas 30 menit.
          </p>
        </div>
      </div>
    );
  }

  if (state === 'confirmed') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-emerald-700/70 rounded-3xl p-6 text-center space-y-4 shadow-xl">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-emerald-950/70 border border-emerald-700 flex items-center justify-center text-emerald-400">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-extrabold text-white">Tiket Baru Berhasil Dibuat!</h1>
            <p className="text-xs text-slate-300">
              {pending?.name} (<span className="font-mono">{pending?.customerId}</span>) sudah masuk antrean Auto Tiket dan notifikasi sudah dikirim ke grup WA.
            </p>
          </div>
          {photoUploadUrl && (
            <a
              href={photoUploadUrl}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition shadow-md"
            >
              <Camera className="h-4 w-4" />
              <span>Upload Foto untuk Tiket Ini</span>
            </a>
          )}
        </div>
      </div>
    );
  }

  if (state === 'canceled') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-rose-800/60 rounded-3xl p-6 text-center space-y-3 shadow-xl">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-950/60 border border-rose-800 flex items-center justify-center text-rose-400">
            <XCircle className="h-6 w-6" />
          </div>
          <h1 className="text-base font-bold text-white">Pengajuan Tiket Dibatalkan</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Tiket baru untuk {pending?.name} ({pending?.customerId}) tidak dibuat. Notifikasi pembatalan sudah dikirim ke grup WA.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-slate-900 border border-amber-700/60 rounded-3xl p-6 space-y-5 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-2xl bg-amber-950/70 border border-amber-700 text-amber-400 shrink-0">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
              Konfirmasi Tiket (&lt; 7 Hari)
            </p>
            <h1 className="text-lg font-extrabold text-white mt-0.5">{pending?.name}</h1>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2 text-xs">
          <div className="flex justify-between gap-2">
            <span className="text-slate-400">ID Pelanggan:</span>
            <span className="font-mono font-bold text-slate-100">{pending?.customerId}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-400">Kategori Baru:</span>
            <span className="font-bold text-blue-300">{pending?.categoryLabel}</span>
          </div>
          {pending?.recentDate && (
            <div className="pt-2 mt-1 border-t border-slate-800 space-y-1">
              <div className="text-amber-300 font-semibold">
                Pernah dibuat: {pending.recentDate}
              </div>
              <div className="text-slate-400">
                Status: <strong className="text-slate-200">{pending.recentStatus || '-'}</strong>
                {pending.recentTicketNumber ? (
                  <span className="ml-1 font-mono text-emerald-400">({pending.recentTicketNumber})</span>
                ) : null}
              </div>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="p-3 rounded-2xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs font-semibold">
            {errorMsg}
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleDecision('confirm')}
            className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-md transition flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {submitting === 'confirm' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Membuat Tiket...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-4 w-4" />
                <span>Lanjut Buat Tiket Baru</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleDecision('cancel')}
            className="w-full py-3 px-4 rounded-2xl bg-slate-800 hover:bg-rose-950/70 border border-slate-700 hover:border-rose-700 text-slate-200 hover:text-rose-200 text-xs font-bold transition flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {submitting === 'cancel' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Membatalkan...</span>
              </>
            ) : (
              <>
                <XCircle className="h-4 w-4" />
                <span>Batal</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function WaConfirmPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
          <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        </div>
      }
    >
      <WaConfirmContent />
    </Suspense>
  );
}
