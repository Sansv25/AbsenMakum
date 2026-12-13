'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getAuthClient } from '@/lib/auth/client';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
} from 'lucide-react';

interface EmailPasswordResetPanelProps {
  defaultEmail?: string;
  lockEmail?: boolean;
  onSuccess?: () => void;
  successLoginHref?: string;
  compact?: boolean;
}

export function EmailPasswordResetPanel({
  defaultEmail = '',
  lockEmail = false,
  onSuccess,
  successLoginHref = '/login',
  compact = false,
}: EmailPasswordResetPanelProps) {
  const [method, setMethod] = useState<'otp' | 'link'>('otp');
  const [email, setEmail] = useState(defaultEmail);
  const [step, setStep] = useState<'request' | 'verify'>('request');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  useEffect(() => {
    if (defaultEmail) setEmail(defaultEmail);
  }, [defaultEmail]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  async function handleSendRequest(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setError(null);
    setInfoMessage(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Masukkan alamat email yang valid.');
      return;
    }

    setSending(true);
    try {
      const authClient = await getAuthClient();

      if (method === 'otp') {
        const res = await authClient.emailOtp.sendVerificationOtp({
          email: cleanEmail,
          type: 'forget-password',
        });
        if (res?.error) {
          setError(res.error.message || 'Gagal mengirim kode OTP reset password.');
          return;
        }
        setStep('verify');
        setCooldown(60);
        setInfoMessage(
          `Kode OTP 6 digit sudah dikirim ke ${cleanEmail}. Cek kotak masuk atau folder Spam.`
        );
      } else {
        const redirectTo = `${window.location.origin}/reset-password`;
        const res = await authClient.requestPasswordReset({
          email: cleanEmail,
          redirectTo,
        });
        if (res?.error) {
          setError(res.error.message || 'Gagal mengirim link reset password.');
          return;
        }
        setCooldown(60);
        setInfoMessage(
          `Tautan reset password sudah dikirim ke ${cleanEmail}. Buka email Anda lalu klik tautannya untuk mengatur password baru.`
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan saat mengirim email.');
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmOtpReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.replace(/\s+/g, '');

    if (!cleanEmail) {
      setError('Email wajib diisi.');
      return;
    }
    if (cleanOtp.length < 6) {
      setError('Masukkan 6 digit kode OTP dari email Anda.');
      return;
    }
    if (newPassword.length < 8) {
      setError('Password baru minimal 8 karakter.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Konfirmasi password tidak cocok dengan password baru.');
      return;
    }

    setSubmitting(true);
    try {
      const authClient = await getAuthClient();
      const res = await authClient.emailOtp.resetPassword({
        email: cleanEmail,
        otp: cleanOtp,
        password: newPassword.trim(),
      });

      if (res?.error) {
        const msg = (res.error.message || '').toLowerCase();
        if (msg.includes('invalid') || msg.includes('otp') || msg.includes('expired')) {
          setError('Kode OTP salah atau sudah kedaluwarsa. Minta kode baru dan coba lagi.');
        } else {
          setError(res.error.message || 'Gagal mengatur password baru.');
        }
        return;
      }

      setCompleted(true);
      setOtp('');
      setNewPassword('');
      setConfirmPassword('');
      onSuccess?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan jaringan.');
    } finally {
      setSubmitting(false);
    }
  }

  if (completed) {
    return (
      <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200 space-y-3">
        <div className="flex items-start gap-2.5">
          <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="text-sm font-bold">Password Akun Berhasil Disimpan!</p>
            <p className="text-xs text-emerald-800 dark:text-emerald-300 leading-relaxed">
              Sekarang Anda dapat login dengan email <strong>{email}</strong> dan password baru Anda di perangkat mana saja.
            </p>
          </div>
        </div>
        {!lockEmail && (
          <Link
            href={successLoginHref}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
          >
            <span>Lanjut ke Halaman Login</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {/* Switcher Metode Konfirmasi Email */}
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-gray-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700">
        <button
          type="button"
          onClick={() => {
            setMethod('otp');
            setError(null);
            setInfoMessage(null);
          }}
          className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer ${
            method === 'otp'
              ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
              : 'text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Kode OTP Email</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMethod('link');
            setStep('request');
            setError(null);
            setInfoMessage(null);
          }}
          className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer ${
            method === 'link'
              ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
              : 'text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-white'
          }`}
        >
          <Link2 className="h-3.5 w-3.5" />
          <span>Link Reset Email</span>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-red-600 dark:text-red-400 text-xs bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-xl p-3">
          <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {infoMessage && (
        <div className="flex items-start gap-2 text-blue-700 dark:text-blue-300 text-xs bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 rounded-xl p-3 leading-relaxed">
          <Mail className="h-4 w-4 flex-shrink-0 mt-0.5" />
          <span>{infoMessage}</span>
        </div>
      )}

      {method === 'otp' && step === 'verify' ? (
        <form onSubmit={handleConfirmOtpReset} className="space-y-3">
          {!lockEmail && (
            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                Email Akun
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full px-3 py-2 border border-gray-300 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-xl text-xs"
              />
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300">
                Kode OTP Email (6 Digit) <span className="text-red-500">*</span>
              </label>
              <button
                type="button"
                disabled={sending || cooldown > 0}
                onClick={() => handleSendRequest()}
                className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${sending ? 'animate-spin' : ''}`} />
                <span>{cooldown > 0 ? `Kirim ulang (${cooldown}d)` : 'Kirim ulang OTP'}</span>
              </button>
            </div>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              maxLength={8}
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              placeholder="Contoh: 123456"
              className="w-full px-3.5 py-2.5 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-xl text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
              Password Baru <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-slate-500" />
              <input
                type={showNewPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimal 8 karakter"
                className="w-full pl-10 pr-11 py-2.5 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[42px]"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((p) => !p)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-300 p-1"
                aria-label="Tampilkan password baru"
              >
                {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
              Konfirmasi Password Baru <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <KeyRound className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-slate-500" />
              <input
                type={showConfirmPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Ulangi password baru"
                className="w-full pl-10 pr-11 py-2.5 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[42px]"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((p) => !p)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-300 p-1"
                aria-label="Tampilkan konfirmasi password"
              >
                {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-xs rounded-xl transition flex items-center justify-center gap-2 min-h-[44px] cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Memverifikasi &amp; Menyimpan...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-4 w-4" />
                <span>Verifikasi OTP &amp; Simpan Password</span>
              </>
            )}
          </button>
        </form>
      ) : (
        <form onSubmit={handleSendRequest} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
              Alamat Email Terdaftar
            </label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-slate-500" />
              <input
                type="email"
                required
                disabled={lockEmail}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="email@contoh.com"
                className={`w-full pl-10 pr-4 py-2.5 border rounded-xl text-xs ${
                  lockEmail
                    ? 'bg-gray-100 dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-600 dark:text-slate-300 cursor-not-allowed'
                    : 'bg-white dark:bg-slate-800 border-gray-300 dark:border-slate-700 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500'
                }`}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={sending || (method === 'link' && cooldown > 0)}
            className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-xs rounded-xl transition flex items-center justify-center gap-2 min-h-[44px] cursor-pointer"
          >
            {sending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Mengirim Konfirmasi Email...</span>
              </>
            ) : method === 'link' && cooldown > 0 ? (
              <span>Terkirim (Kirim ulang dalam {cooldown}d)</span>
            ) : (
              <>
                <Mail className="h-4 w-4" />
                <span>
                  {method === 'otp'
                    ? 'Kirim Kode OTP ke Email'
                    : 'Kirim Link Reset Password ke Email'}
                </span>
              </>
            )}
          </button>
        </form>
      )}
    </div>
  );
}
