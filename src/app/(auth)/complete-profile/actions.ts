'use server';

import { updateCurrentUserProfile, getCurrentUserProfile } from '@/lib/data/profile';
import { getNeonAuth } from '@/lib/auth/server';
import { redirect } from 'next/navigation';
import type { AppRole } from '@/lib/supabase/types';

export async function saveProfileDetails(formData: FormData) {
  const fullName = (formData.get('fullName') as string) || '';
  const phone = (formData.get('phone') as string) || '';
  const requestedRole = (formData.get('requestedRole') as AppRole) || null;

  if (!fullName.trim()) {
    return { error: 'Nama lengkap wajib diisi.' };
  }

  const cleanedPhone = phone.replace(/[^0-9+]/g, '');
  if (cleanedPhone.length < 9) {
    return { error: 'Nomor Telepon tidak valid (minimal 9 digit).' };
  }

  // Sinkronkan nama tampilan ke akun Neon Auth (opsional, non-blocking)
  try {
    await getNeonAuth().updateUser({ name: fullName.trim() });
  } catch {
    // Abaikan jika gagal update display name di upstream
  }

  // Simpan nama, nomor telepon, dan pengajuan role ke tabel public.profiles
  const result = await updateCurrentUserProfile(fullName, cleanedPhone, null, requestedRole);
  if (!result.success) {
    return { error: result.error || 'Gagal menyimpan data profil.' };
  }

  // Cek status persetujuan akun
  const profile = await getCurrentUserProfile();
  if (!profile.isMaster && !profile.isApproved) {
    redirect('/pending-approval');
  }

  redirect('/');
}
