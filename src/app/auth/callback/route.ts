import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSafeRedirectPath } from '@/lib/url';

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const errorParam = searchParams.get('error');
  const errorDescription = searchParams.get('error_description');
  const next = getSafeRedirectPath(searchParams.get('next'), '/');

  const rawForwardedHost = request.headers.get('x-forwarded-host');
  const forwardedHost = rawForwardedHost ? rawForwardedHost.split(',')[0].trim() : null;
  const isLocalEnv = process.env.NODE_ENV === 'development';
  const redirectBase = isLocalEnv ? origin : (forwardedHost ? `https://${forwardedHost}` : origin);

  if (errorParam || errorDescription) {
    const errorMsg = errorDescription || errorParam || 'Gagal autentikasi Google';
    return NextResponse.redirect(`${redirectBase}/login?error=${encodeURIComponent(errorMsg)}`);
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.redirect(`${redirectBase}/login?error=Sesi+autentikasi+tidak+ditemukan`);
  }

  // Rekonsiliasi profil lama berdasarkan email terverifikasi (mis. akun Google lama di Supabase)
  await supabase.rpc('reconcile_neon_profile').then(() => {}, () => {});

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('phone, is_approved, role')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError) {
    return NextResponse.redirect(`${redirectBase}${next}`);
  }

  const isMaster =
    profile?.role === 'master' ||
    (user.email as string | undefined)?.toLowerCase() === 'madesanjaya255@gmail.com';

  if (!profile?.phone || profile.phone.trim() === '') {
    return NextResponse.redirect(`${redirectBase}/complete-profile`);
  }

  if (!isMaster && (profile?.is_approved === false || !profile)) {
    return NextResponse.redirect(`${redirectBase}/pending-approval`);
  }

  return NextResponse.redirect(`${redirectBase}${next}`);
}
