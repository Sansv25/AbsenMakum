'use client';

import { Suspense, useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import Script from 'next/script';
import { useRouter, useSearchParams } from 'next/navigation';
import { login } from './actions';
import { createClient } from '@/lib/supabase/client';
import { GoogleIcon } from '@/components/ui/google-icon';
import { getSafeRedirectPath } from '@/lib/url';
import { Loader2, Mail, Lock, AlertCircle, ArrowRight, Eye, EyeOff } from 'lucide-react';

interface GoogleIdInstance {
  initialize: (config: Record<string, unknown>) => void;
  renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void;
  prompt: () => void;
  cancel?: () => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleIdInstance;
      };
    };
  }
}

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const errorParam = searchParams.get('error');
  const redirectToParam = getSafeRedirectPath(searchParams.get('redirect_to'), '/');

  const [error, setError] = useState<string | null>(errorParam || null);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [needsOtpEmail, setNeedsOtpEmail] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [gisReady, setGisReady] = useState(false);
  const googleBtnRef = useRef<HTMLDivElement>(null);
  const rawNonceRef = useRef<string | null>(null);
  const gisInitStartedRef = useRef(false);
  const credentialHandlerRef = useRef<(response: { credential?: string }) => Promise<void>>(async () => {});

  useEffect(() => {
    if (errorParam) {
      setError(decodeURIComponent(errorParam));
    }
  }, [errorParam]);

  const handleGoogleLogin = useCallback(async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      const supabase = createClient();
      const callbackUrl = new URL('/auth/callback', window.location.origin);
      if (redirectToParam && redirectToParam !== '/') {
        callbackUrl.searchParams.set('next', redirectToParam);
      }
      const redirectTo = callbackUrl.toString();
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          queryParams: {
            access_type: 'offline',
            prompt: 'select_account',
          },
        },
      });
      if (oauthError) {
        setError(oauthError.message || 'Gagal login via Google.');
        setGoogleLoading(false);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Terjadi kesalahan sistem.';
      setError(message);
      setGoogleLoading(false);
    }
  }, [redirectToParam]);

  const handleGoogleCredentialResponse = useCallback(
    async (response: { credential?: string }) => {
      if (!response?.credential) return;
      setError(null);
      setGoogleLoading(true);

      try {
        const supabase = createClient();
        const { data, error: idTokenErr } = await supabase.auth.signInWithIdToken({
          provider: 'google',
          token: response.credential,
          nonce: rawNonceRef.current || undefined,
        });

        if (idTokenErr) {
          console.warn('signInWithIdToken failed, falling back to signInWithOAuth:', idTokenErr.message);
          // Fallback otomatis ke Google OAuth redirect jika ID token / nonce gagal
          await handleGoogleLogin();
          return;
        }

        if (data?.user) {
          const { data: profile } = await supabase
            .from('profiles')
            .select('phone, is_approved, role')
            .eq('id', data.user.id)
            .maybeSingle();

          const isMaster =
            profile?.role === 'master' ||
            data.user.email?.toLowerCase() === 'madesanjaya255@gmail.com';

          if (!profile?.phone || profile.phone.trim() === '') {
            window.location.href = '/complete-profile';
          } else if (!isMaster && (profile?.is_approved === false || !profile)) {
            window.location.href = '/pending-approval';
          } else {
            window.location.href = redirectToParam;
          }
        }
      } catch (err: unknown) {
        console.warn('Error in handleGoogleCredentialResponse, fallback to OAuth:', err);
        await handleGoogleLogin();
      }
    },
    [handleGoogleLogin, redirectToParam]
  );

  credentialHandlerRef.current = handleGoogleCredentialResponse;

  const initGoogle = useCallback(async () => {
    if (typeof window === 'undefined' || !window.google?.accounts?.id) return;
    if (gisInitStartedRef.current) return;
    gisInitStartedRef.current = true;

    const clientId =
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
      '265734214863-3qgdbt7hu9jqh41bg5raoq7vrf5nibvq.apps.googleusercontent.com';

    let hashedNonce: string | undefined;
    try {
      if (window.crypto?.subtle) {
        const array = new Uint8Array(32);
        window.crypto.getRandomValues(array);
        const rawNonce = Array.from(array, (b) => b.toString(16).padStart(2, '0')).join('');
        rawNonceRef.current = rawNonce;

        const encoder = new TextEncoder();
        const encodedNonce = encoder.encode(rawNonce);
        const hashBuffer = await window.crypto.subtle.digest('SHA-256', encodedNonce);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        hashedNonce = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (e) {
      console.warn('Could not generate crypto nonce:', e);
    }

    const initOptions: Record<string, unknown> = {
      client_id: clientId,
      callback: (res: { credential?: string }) => credentialHandlerRef.current(res),
      auto_select: false,
      cancel_on_tap_outside: true,
      use_fedcm_for_prompt: true,
      use_fedcm_for_button: true,
    };

    if (hashedNonce) {
      initOptions.nonce = hashedNonce;
    }

    window.google.accounts.id.initialize(
      initOptions as unknown as Parameters<typeof window.google.accounts.id.initialize>[0]
    );

    if (googleBtnRef.current) {
      googleBtnRef.current.innerHTML = '';
      window.google.accounts.id.renderButton(googleBtnRef.current, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'rectangular',
        logo_alignment: 'left',
        width: 320,
      });
    }
    setGisReady(true);
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.google?.accounts?.id) {
      initGoogle();
    }
    return () => {
      try {
        window.google?.accounts?.id?.cancel?.();
      } catch {}
    };
  }, [initGoogle]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNeedsOtpEmail(null);
    setLoading(true);

    const formData = new FormData(e.currentTarget);
    const result = await login(formData);

    if (result?.error) {
      setError(result.error);
      if (result.needsOtp && result.email) {
        setNeedsOtpEmail(result.email);
      }
      setLoading(false);
    } else if (result?.needsOtp && result.email) {
      // 2FA: Kredensial valid & kode OTP terkirim, arahkan langsung ke halaman verifikasi OTP
      const verifyParams = new URLSearchParams({
        email: result.email,
        type: 'email',
      });
      if (redirectToParam && redirectToParam !== '/') {
        verifyParams.set('redirect_to', redirectToParam);
      }
      router.push(`/verify-otp?${verifyParams.toString()}`);
    } else {
      setLoading(false);
    }
  }

  return (
    <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 rounded-2xl shadow-md p-6 sm:p-8">
      {/* Header */}
      <div className="flex flex-col items-center mb-6">
        <div className="p-3.5 rounded-2xl bg-sky-50/80 dark:bg-sky-950/40 border border-sky-100 dark:border-sky-900 shadow-sm mb-3 flex items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/images/iconnet-colored.svg"
            alt="ICONNET"
            className="h-14 w-auto object-contain"
            onError={(e) => {
              const target = e.target as HTMLImageElement;
              if (!target.src.includes('logo.svg')) {
                target.src = '/images/logo.svg';
              }
            }}
          />
        </div>
        <h1 className="text-2xl font-bold text-center text-gray-900 dark:text-slate-100">
          Petugas &amp; Magang ICONNET
        </h1>
        <p className="text-center text-sky-700 dark:text-sky-400 text-xs font-semibold mt-0.5">
          ICONNET
        </p>
        <p className="text-center text-gray-500 dark:text-slate-400 text-xs mt-1">
          Masuk untuk melanjutkan
        </p>
      </div>

      {/* Script Google Identity Services */}
      <Script
        src="https://accounts.google.com/gsi/client"
        strategy="afterInteractive"
        onLoad={initGoogle}
      />

      {redirectToParam.startsWith('/absen/join') && (
        <div className="mb-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-300 text-center font-medium">
          Masuk ke akun Anda untuk menyelesaikan verifikasi <strong>Absen Bersama (QR Code)</strong>.
        </div>
      )}

      {/* Login Google */}
      <div className="space-y-4 mb-6">
        <div className="w-full flex justify-center items-center min-h-[44px]">
          <div
            ref={googleBtnRef}
            className={gisReady ? 'w-full flex justify-center overflow-hidden rounded-xl' : 'hidden'}
          />
          {!gisReady && (
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={googleLoading || loading}
              className="w-full flex items-center justify-center gap-3 py-2.5 px-4 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 font-medium text-sm rounded-xl border border-gray-300 dark:border-slate-700 shadow-xs transition-colors disabled:opacity-50 min-h-[44px]"
            >
              {googleLoading ? (
                <Loader2 className="h-5 w-5 animate-spin text-gray-500 dark:text-slate-400" />
              ) : (
                <GoogleIcon className="h-5 w-5" />
              )}
              <span>Masuk dengan Google</span>
            </button>
          )}
        </div>

        <div className="relative flex items-center justify-center">
          <div className="border-t border-gray-200 dark:border-slate-800 w-full" />
          <span className="bg-white dark:bg-slate-900 px-3 text-xs text-gray-400 dark:text-slate-500 font-medium absolute">
            atau masuk dengan email
          </span>
        </div>
      </div>

      {/* Form Email Login */}
      <form onSubmit={handleSubmit} className="space-y-4" suppressHydrationWarning>
        {error && (
          <div className="space-y-2">
            <div className="flex items-start gap-2 text-red-600 dark:text-red-400 text-xs bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-xl p-3">
              <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            {needsOtpEmail && (
              <button
                type="button"
                onClick={() =>
                  router.push(`/verify-otp?email=${encodeURIComponent(needsOtpEmail)}`)
                }
                className="w-full flex items-center justify-center gap-1.5 py-2 px-3 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 rounded-xl text-xs font-semibold transition-colors"
              >
                <span>Masukkan Kode OTP Sekarang</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        <div>
          <label
            htmlFor="email"
            className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1"
          >
            Email
          </label>
          <div className="relative">
            <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-slate-500" />
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              suppressHydrationWarning
              className="w-full pl-10 pr-4 py-2.5 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              placeholder="email@contoh.com"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="password"
            className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1"
          >
            Password
          </label>
          <div className="relative">
            <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 dark:text-slate-500" />
            <input
              id="password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              suppressHydrationWarning
              className="w-full pl-10 pr-11 py-2.5 border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-500 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              placeholder="••••••••"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-300 p-1 rounded-lg transition-colors"
              title={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
              aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={loading || googleLoading}
          suppressHydrationWarning
          className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 dark:disabled:bg-blue-900 text-white font-semibold text-sm rounded-xl transition-colors min-h-[44px] shadow-sm mt-2"
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Memproses Masuk...</span>
            </>
          ) : (
            <span>Masuk</span>
          )}
        </button>
      </form>

      {/* Footer Registrasi */}
      <div className="mt-6 pt-5 border-t border-gray-100 dark:border-slate-800 flex flex-col items-center gap-2">
        <p className="text-xs text-gray-500 dark:text-slate-400 text-center">
          Belum memiliki akun?{' '}
          <Link
            href="/register"
            className="font-semibold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 hover:underline"
          >
            Daftar Akun Baru
          </Link>
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-gray-50 dark:bg-slate-950 py-10 transition-colors">
      <Suspense
        fallback={
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 rounded-2xl shadow-md p-8 flex items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-blue-600 dark:text-blue-400" />
          </div>
        }
      >
        <LoginContent />
      </Suspense>
    </main>
  );
}
