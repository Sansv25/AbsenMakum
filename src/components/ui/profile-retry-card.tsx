'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { RefreshCw, AlertTriangle } from 'lucide-react';

export function ProfileRetryCard({
  title = 'Koneksi Sesi Sedang Memulihkan',
  description = 'Server gagal membaca data profil sementara. Halaman akan dimuat ulang otomatis agar sesi Anda tetap aman.',
}: {
  title?: string;
  description?: string;
}) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(true);
  const autoRetriedRef = useRef(false);

  useEffect(() => {
    if (autoRetriedRef.current) return;
    autoRetriedRef.current = true;
    const timer = setTimeout(() => {
      router.refresh();
      setRetrying(false);
    }, 650);
    return () => clearTimeout(timer);
  }, [router]);

  const handleManualReload = () => {
    setRetrying(true);
    window.location.reload();
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-gray-50 dark:bg-slate-950 transition-colors">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-md p-6 sm:p-8 text-center space-y-4">
        <div className="mx-auto w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center text-amber-600 dark:text-amber-400">
          {retrying ? (
            <RefreshCw className="w-6 h-6 animate-spin" />
          ) : (
            <AlertTriangle className="w-6 h-6" />
          )}
        </div>
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold text-gray-900 dark:text-slate-100">{title}</h1>
          <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed">
            {description}
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 pt-2">
          <button
            type="button"
            onClick={handleManualReload}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
            Muat Ulang
          </button>
          <Link
            href="/login"
            className="flex-1 inline-flex items-center justify-center px-4 py-2.5 rounded-xl border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 text-xs font-semibold transition-colors"
          >
            Halaman Login
          </Link>
        </div>
      </div>
    </main>
  );
}
