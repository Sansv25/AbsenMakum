'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, KeyRound, Loader2 } from 'lucide-react';
import { EmailPasswordResetPanel } from '@/components/auth/email-password-reset-panel';

function ForgotPasswordContent() {
  const searchParams = useSearchParams();
  const initialEmail = searchParams.get('email') || '';

  return (
    <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 rounded-2xl shadow-md p-6 sm:p-8 space-y-5">
      <div className="flex flex-col items-center text-center space-y-2">
        <div className="p-3 rounded-2xl bg-blue-50 dark:bg-blue-950/60 border border-blue-100 dark:border-blue-900 text-blue-600 dark:text-blue-400">
          <KeyRound className="h-6 w-6" />
        </div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-slate-100">
          Lupa / Atur Password
        </h1>
        <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed">
          Konfirmasi identitas Anda lewat email untuk mengatur atau mereset password akun ICONNET.
        </p>
      </div>

      <EmailPasswordResetPanel defaultEmail={initialEmail} successLoginHref="/login" />

      <div className="pt-4 border-t border-gray-100 dark:border-slate-800 flex items-center justify-center">
        <Link
          href="/login"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Kembali ke Halaman Login</span>
        </Link>
      </div>
    </div>
  );
}

export default function ForgotPasswordPage() {
  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-gray-50 dark:bg-slate-950 py-10 transition-colors">
      <Suspense
        fallback={
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 rounded-2xl shadow-md p-8 flex items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-blue-600 dark:text-blue-400" />
          </div>
        }
      >
        <ForgotPasswordContent />
      </Suspense>
    </main>
  );
}
