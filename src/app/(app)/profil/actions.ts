'use server';

import { revalidatePath } from 'next/cache';
import { updateCurrentUserProfile } from '@/lib/data/profile';
import { getNeonAuth } from '@/lib/auth/server';
import { validateWalletInput } from '@/lib/wallet';

export async function updateProfileAction(formData: FormData) {
  const fullName = (formData.get('fullName') as string) || '';
  const phone = (formData.get('phone') as string) || '';
  const description = (formData.get('description') as string) || '';
  const walletType = (formData.get('walletType') as string) || '';
  const walletProvider = (formData.get('walletProvider') as string) || '';
  const walletNumber = (formData.get('walletNumber') as string) || '';

  if (!fullName.trim()) {
    return { error: 'Nama wajib diisi.' };
  }

  const cleanedPhone = phone.replace(/[^0-9+]/g, '');
  if (cleanedPhone.length < 9) {
    return { error: 'Nomor Telepon tidak valid (minimal 9 digit).' };
  }

  const walletCheck = validateWalletInput({
    walletType,
    walletProvider,
    walletNumber,
  });
  if (!walletCheck.ok) {
    return { error: walletCheck.error };
  }

  const result = await updateCurrentUserProfile(
    fullName,
    cleanedPhone,
    description,
    null,
    walletCheck.value
  );
  if (!result.success) {
    return { error: result.error || 'Gagal menyimpan profil.' };
  }

  revalidatePath('/profil');
  revalidatePath('/export');
  revalidatePath('/');
  revalidatePath('/riwayat');
  return { success: true };
}

export async function changePasswordAction(formData: FormData) {
  const currentPassword = (formData.get('currentPassword') as string) || '';
  const newPassword = (formData.get('newPassword') as string) || '';
  const confirmPassword = (formData.get('confirmPassword') as string) || '';

  if (!currentPassword) {
    return { error: 'Password saat ini wajib diisi.' };
  }

  if (!newPassword || newPassword.length < 8) {
    return { error: 'Password baru minimal 8 karakter.' };
  }

  if (newPassword !== confirmPassword) {
    return { error: 'Konfirmasi password tidak cocok dengan password baru.' };
  }

  try {
    const { error } = await getNeonAuth().changePassword({
      currentPassword: currentPassword.trim(),
      newPassword: newPassword.trim(),
      revokeOtherSessions: false,
    });

    if (error) {
      const msg = (error.message || '').toLowerCase();
      if (msg.includes('identity not found') || msg.includes('credential')) {
        return {
          error:
            'Akun Google Anda belum memiliki password manual. Gunakan menu "Konfirmasi & Atur Password via Email" di bawah.',
        };
      }
      if (msg.includes('invalid password')) {
        return { error: 'Password saat ini salah.' };
      }
      return { error: error.message || 'Gagal mengubah password akun.' };
    }

    return { success: true };
  } catch (err: unknown) {
    return {
      error: err instanceof Error ? err.message : 'Gagal mengubah password akun.',
    };
  }
}

