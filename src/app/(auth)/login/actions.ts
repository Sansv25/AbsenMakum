'use server';

import { redirect } from 'next/navigation';
import { getNeonAuth } from '@/lib/auth/server';

export async function logout() {
  try {
    await getNeonAuth().signOut();
  } catch {
    // Tetap arahkan ke halaman login jika sesi sudah kedaluwarsa
  }
  redirect('/login');
}
