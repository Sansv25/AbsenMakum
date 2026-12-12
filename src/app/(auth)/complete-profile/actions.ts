'use server';

import { updateCurrentUserProfile } from '@/lib/data/profile';
import type { AppRole } from '@/lib/supabase/types';

export async function saveProfileDetails(formData: FormData): Promise<{
  success?: boolean;
  redirectTo?: string;
  error?: string;
}> {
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

  // Simpan nama, nomor telepon, dan pengajuan role langsung ke public.profiles
  const result = await updateCurrentUserProfile(fullName, cleanedPhone, null, requestedRole);
  if (!result.success) {
    return { error: result.error || 'Gagal menyimpan data profil.' };
  }

  const roles = result.roles ?? [];
  const isOwner = roles.includes('owner') || Boolean(result.isMasterEmail);
  const isAdmin = roles.includes('admin');
  const isSenior = roles.includes('senior');
  const isMaster = isOwner || isAdmin || (result.role === 'master' && !isSenior);
  const isApproved = isMaster || isSenior ? true : Boolean(result.isApproved);

  return {
    success: true,
    redirectTo: !isMaster && !isApproved ? '/pending-approval' : '/',
  };
}
