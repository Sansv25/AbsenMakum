'use client';

import { useEffect } from 'react';

const CHECK_INTERVAL_MS = 15 * 60 * 1000; // Cek paling cepat setiap 15 menit (gerbang DO membatasi 1x per 30 menit)
const STORAGE_KEY = 'icnt_auto_recap_last_ping';

/**
 * Watcher ringan yang berjalan di latar belakang khusus untuk akun Master/Admin.
 * Berfungsi sebagai catch-up otomatis berbasis sesi terautentikasi Master apabila
 * cron server belum dipicu atau service role env belum terpasang.
 */
export function AutoRecapWatcher({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const triggerCheck = async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      try {
        const lastPingRaw = window.localStorage.getItem(STORAGE_KEY);
        const now = Date.now();
        if (lastPingRaw) {
          const lastPing = Number(lastPingRaw);
          if (!Number.isNaN(lastPing) && now - lastPing < CHECK_INTERVAL_MS) {
            return;
          }
        }
        window.localStorage.setItem(STORAGE_KEY, String(now));
        await fetch('/api/cron/send-recap?watcher=1', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
        });
      } catch {
        // Abaikan error jaringan latar belakang
      }
    };

    const timer = setTimeout(triggerCheck, 4000);
    const interval = setInterval(triggerCheck, CHECK_INTERVAL_MS);

    return () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, [enabled]);

  return null;
}
