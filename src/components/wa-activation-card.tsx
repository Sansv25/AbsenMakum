'use client';

import { useEffect, useState } from 'react';
import { MessageCircle, UserPlus, CheckCircle2, X, ExternalLink } from 'lucide-react';
import { toWhatsAppNumber } from '@/lib/phone';

interface WaActivationCardProps {
  senderPhone: string;
  userName?: string | null;
  userPhone?: string | null;
  isActivated?: boolean;
  dismissible?: boolean;
  compact?: boolean;
}

const DISMISS_STORAGE_KEY = 'iconnet_wa_bot_activated_dismissed_v1';

export function WaActivationCard({
  senderPhone,
  userName,
  userPhone,
  isActivated = false,
  dismissible = true,
  compact = false,
}: WaActivationCardProps) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!dismissible) return;
    try {
      if (window.localStorage.getItem(DISMISS_STORAGE_KEY) === '1') {
        setDismissed(true);
      }
    } catch {
      // Abaikan bila localStorage tidak tersedia
    }
  }, [dismissible]);

  const cleanSender = toWhatsAppNumber(senderPhone);
  if (!cleanSender) return null;
  if (dismissible && (isActivated || dismissed)) return null;

  const greetingText = [
    'HALO BOT PIKET',
    userName ? `Nama: ${userName}` : null,
    userPhone ? `No WA: ${userPhone}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const waUrl = `https://wa.me/${cleanSender}?text=${encodeURIComponent(greetingText)}`;

  function handleDismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_STORAGE_KEY, '1');
    } catch {
      // Abaikan
    }
  }

  return (
    <div
      className={`rounded-2xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      } shadow-2xs`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="p-2 rounded-xl bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 shrink-0">
            <MessageCircle className="w-4 h-4" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs sm:text-sm font-bold text-emerald-950 dark:text-emerald-100">
                Aktifkan Pengingat Piket WhatsApp
              </h3>
              {isActivated && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-200/80 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200">
                  <CheckCircle2 className="w-3 h-3" />
                  Terhubung dengan Bot
                </span>
              )}
            </div>
            <p className="text-[11px] sm:text-xs text-emerald-800/90 dark:text-emerald-200/80 leading-relaxed">
              Kirim chat singkat 1x ke nomor bot (<strong>+{cleanSender}</strong>) lalu simpan kontaknya agar pengingat jadwal piket tidak terblokir WhatsApp.
            </p>

            <div className="flex flex-wrap items-center gap-2 pt-1.5">
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-2xs"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Chat Bot WA (1 Klik)</span>
                <ExternalLink className="w-3 h-3 opacity-80" />
              </a>

              <a
                href="/api/schedule/reminders/bot-vcard"
                download="Bot-Pengingat-Piket-ICONNET.vcf"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/40 transition"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Simpan Kontak Bot (.vcf)</span>
              </a>

              {dismissible && (
                <button
                  type="button"
                  onClick={handleDismiss}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Sudah Chat &amp; Simpan</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {dismissible && (
          <button
            type="button"
            onClick={handleDismiss}
            className="text-emerald-600/70 hover:text-emerald-900 dark:text-emerald-400/70 dark:hover:text-emerald-100 p-1 rounded-lg transition cursor-pointer shrink-0"
            title="Tutup info ini"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}
