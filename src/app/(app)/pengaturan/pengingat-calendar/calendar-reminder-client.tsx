'use client';

import { useState } from 'react';
import Link from 'next/link';
import type {
  CalendarMonthSyncPreview,
  GoogleCalendarReminderSettings,
} from '@/lib/data/calendar-reminder';
import { showAlert, showConfirm, showToast } from '@/lib/swal';
import {
  CalendarCheck2,
  Copy,
  Check,
  Save,
  RefreshCw,
  Loader2,
  BellRing,
  Link2,
  Key,
  Users,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Code2,
  Send,
  Trash2,
} from 'lucide-react';

interface CalendarReminderClientProps {
  initialSettings: GoogleCalendarReminderSettings;
  initialPreview: CalendarMonthSyncPreview;
  initialAppsScriptCode: string;
  defaultMonth: string;
  currentUserEmail: string;
}

export function CalendarReminderClient({
  initialSettings,
  initialPreview,
  initialAppsScriptCode,
  defaultMonth,
  currentUserEmail,
}: CalendarReminderClientProps) {
  const [settings, setSettings] = useState<GoogleCalendarReminderSettings>(initialSettings);
  const [preview, setPreview] = useState<CalendarMonthSyncPreview>(initialPreview);
  const [appsScriptCode, setAppsScriptCode] = useState<string>(initialAppsScriptCode);
  const [selectedMonth, setSelectedMonth] = useState<string>(defaultMonth);
  const [includePastDays, setIncludePastDays] = useState<boolean>(false);
  const [testEmail, setTestEmail] = useState<string>(currentUserEmail);

  const [saving, setSaving] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testingEvent, setTestingEvent] = useState(false);
  const [deletingTestEvents, setDeletingTestEvents] = useState(false);
  const [clearingMonth, setClearingMonth] = useState(false);
  const [syncingMonth, setSyncingMonth] = useState(false);
  const [syncProgressText, setSyncProgressText] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showScriptCode, setShowScriptCode] = useState(!initialSettings.webhookUrl);

  async function parseJsonSafe(res: Response) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      const cleanSnippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
      throw new Error(
        `Server mengembalikan respon bukan JSON (HTTP ${res.status})${cleanSnippet ? `: ${cleanSnippet}` : ''}`
      );
    }
  }

  async function refreshMonthPreview(nextMonth = selectedMonth, past = includePastDays) {
    setLoadingPreview(true);
    try {
      const res = await fetch(
        `/api/schedule/calendar-sync?month=${encodeURIComponent(nextMonth)}&includePast=${past ? '1' : '0'}`,
        { cache: 'no-store' }
      );
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Gagal memuat preview kalender');
      if (data.settings) setSettings(data.settings);
      if (data.preview) setPreview(data.preview);
      if (data.appsScriptCode) setAppsScriptCode(data.appsScriptCode);
    } catch (err: unknown) {
      showAlert('Gagal Memuat', err instanceof Error ? err.message : 'Gagal memuat preview', 'error');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleSaveSettings(nextSettings = settings) {
    setSaving(true);
    try {
      const res = await fetch('/api/schedule/calendar-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_settings',
          month: selectedMonth,
          includePastDays,
          settings: nextSettings,
        }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan pengaturan');
      if (data.settings) setSettings(data.settings);
      if (data.preview) setPreview(data.preview);
      if (data.appsScriptCode) setAppsScriptCode(data.appsScriptCode);
      showToast('Pengaturan Google Calendar tersimpan!', 'success');
    } catch (err: unknown) {
      showAlert('Gagal Menyimpan', err instanceof Error ? err.message : 'Error menyimpan', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    if (!settings.webhookUrl.trim()) {
      showAlert('URL Kosong', 'Tempelkan URL Web App (/exec) dari Google Apps Script terlebih dahulu.', 'warning');
      return;
    }
    setTestingConn(true);
    try {
      const res = await fetch('/api/schedule/calendar-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test_connection',
          settings,
        }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Tes koneksi gagal');
      showAlert('Koneksi Berhasil', data.message || 'Google Calendar siap digunakan.', 'success');
    } catch (err: unknown) {
      showAlert('Tes Koneksi Gagal', err instanceof Error ? err.message : 'Gagal terhubung', 'error');
    } finally {
      setTestingConn(false);
    }
  }

  async function handleSendTestEvent() {
    if (!settings.webhookUrl.trim()) {
      showAlert('URL Kosong', 'Isi URL Web App Google Apps Script terlebih dahulu.', 'warning');
      return;
    }
    setTestingEvent(true);
    try {
      const res = await fetch('/api/schedule/calendar-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test_event',
          testEmail: testEmail.trim(),
          settings,
        }),
      });
      const data = await parseJsonSafe(res);
      if (data.settings) setSettings(data.settings);
      if (!res.ok) throw new Error(data.error || 'Gagal membuat event tes');
      showAlert(
        'Event Tes Dibuat',
        data.message || 'Cek Google Calendar di HP Anda — alarm akan berbunyi dalam ~1 menit.',
        'success'
      );
    } catch (err: unknown) {
      showAlert('Gagal Buat Event Tes', err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setTestingEvent(false);
    }
  }

  async function handleDeleteTestEvents() {
    if (!settings.webhookUrl.trim()) {
      showAlert('URL Kosong', 'Isi URL Web App Google Apps Script terlebih dahulu.', 'warning');
      return;
    }
    setDeletingTestEvents(true);
    try {
      const res = await fetch('/api/schedule/calendar-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'delete_test_events',
          settings,
        }),
      });
      const data = await parseJsonSafe(res);
      if (data.settings) setSettings(data.settings);
      if (!res.ok) throw new Error(data.error || 'Gagal menghapus event tes');
      showToast(data.message || 'Event tes berhasil dihapus!', 'success');
    } catch (err: unknown) {
      showAlert('Gagal Hapus Event Tes', err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setDeletingTestEvents(false);
    }
  }

  async function handleSyncMonth() {
    if (!settings.webhookUrl.trim()) {
      showAlert('URL Kosong', 'Isi dan simpan URL Web App Google Apps Script terlebih dahulu.', 'warning');
      return;
    }
    setSyncingMonth(true);
    setSyncProgressText('Menyiapkan...');
    try {
      const chunkSize = 10;
      let chunkIndex = 0;
      let totalChunks = 1;
      let calendarName = settings.calendarName;
      const totals = { created: 0, updated: 0, skipped: 0, deleted: 0 };

      while (chunkIndex < totalChunks) {
        const res = await fetch('/api/schedule/calendar-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'sync_chunk',
            month: selectedMonth,
            includePastDays,
            chunkIndex,
            chunkSize,
            accumulated: totals,
            settings: chunkIndex === 0 ? settings : undefined,
          }),
        });
        const data = await parseJsonSafe(res);
        if (data.settings) setSettings(data.settings);
        if (!res.ok) {
          throw new Error(
            `Batch ${chunkIndex + 1}/${data.totalChunks || totalChunks}: ${data.error || 'Sinkronisasi gagal'}`
          );
        }

        totalChunks = Number(data.totalChunks || 1);
        totals.created += Number(data.created || 0);
        totals.updated += Number(data.updated || 0);
        totals.skipped += Number(data.skipped || 0);
        totals.deleted += Number(data.deleted || 0);
        if (data.calendarName) calendarName = data.calendarName;

        setSyncProgressText(`${data.processedEvents || 0}/${data.totalEvents || 0}`);
        chunkIndex++;
      }

      await refreshMonthPreview(selectedMonth, includePastDays);

      showAlert(
        'Sinkronisasi Berhasil',
        `Kalender "${calendarName}" diperbarui: +${totals.created} baru, ${totals.updated} diubah, ${totals.skipped} tetap, ${totals.deleted} dihapus.`,
        'success'
      );
    } catch (err: unknown) {
      showAlert('Sinkronisasi Gagal', err instanceof Error ? err.message : 'Error sync', 'error');
    } finally {
      setSyncingMonth(false);
      setSyncProgressText(null);
    }
  }

  async function handleClearMonth() {
    if (!settings.webhookUrl.trim()) {
      showAlert('URL Kosong', 'URL Web App Google Apps Script masih kosong.', 'warning');
      return;
    }
    const ok = await showConfirm(
      `Hapus Semua Event Sync (${selectedMonth})?`,
      'Semua event jadwal piket hasil sync di bulan ini akan dihapus bersih dari Google Calendar dan HP petugas (cocok dijalankan SEBELUM mengganti URL Web App ke email baru agar tidak double).',
      'Ya, Bersihkan'
    );
    if (!ok) return;

    setClearingMonth(true);
    try {
      const res = await fetch('/api/schedule/calendar-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'clear_month',
          month: selectedMonth,
          settings,
        }),
      });
      const data = await parseJsonSafe(res);
      if (data.settings) setSettings(data.settings);
      if (!res.ok) throw new Error(data.error || 'Gagal membersihkan event bulan ini');
      showAlert(
        'Kalender Dibersihkan',
        `${data.deleted || 0} event di "${data.calendarName || settings.calendarName}" (${selectedMonth}) telah dihapus. Sekarang aman jika ingin ganti ke email Apps Script baru.`,
        'success'
      );
    } catch (err: unknown) {
      showAlert('Gagal Bersihkan', err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setClearingMonth(false);
    }
  }

  async function handleCopyScript() {
    try {
      await navigator.clipboard.writeText(appsScriptCode);
      setCopiedCode(true);
      showToast('Kode Apps Script berhasil disalin!', 'success');
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      showAlert('Gagal Salin', 'Silakan salin manual dari kotak kode.', 'warning');
    }
  }

  return (
    <div className="space-y-6">
      {/* 1. Panduan Setup Cepat Google Apps Script */}
      <div className="bg-gradient-to-br from-sky-50 via-white to-indigo-50/70 dark:from-sky-950/30 dark:via-slate-900 dark:to-indigo-950/20 border border-sky-200 dark:border-sky-800/70 rounded-2xl p-5 space-y-4 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
              <CalendarCheck2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              <span>Cara Setup Google Calendar (Sekali Pasang, Gratis 100%)</span>
            </h2>
            <p className="text-xs text-gray-600 dark:text-slate-400 mt-1">
              Memakai Google Apps Script milik akun Anda sendiri — mirip setup Backup Google Drive, langsung muncul di Google Calendar HP petugas lengkap dengan alarm &amp; link absen.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowScriptCode((v) => !v)}
            className="self-start sm:self-auto px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-sky-200 dark:border-slate-700 text-xs font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-slate-700 transition inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>{showScriptCode ? 'Sembunyikan Kode' : 'Lihat / Salin Kode Apps Script'}</span>
          </button>
        </div>

        <ol className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs text-gray-700 dark:text-slate-300">
          <li className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-sky-100 dark:border-slate-800">
            <strong className="text-sky-700 dark:text-sky-400">1. Buat Proyek Apps Script:</strong>{' '}
            Buka{' '}
            <a
              href="https://script.google.com/home/projects/create"
              target="_blank"
              rel="noreferrer"
              className="underline font-semibold text-sky-600 dark:text-sky-400 inline-flex items-center gap-0.5"
            >
              script.google.com <ExternalLink className="h-3 w-3" />
            </a>
            , hapus isi bawaan `Code.gs`, lalu tempel kode di bawah.
          </li>
          <li className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-sky-100 dark:border-slate-800">
            <strong className="text-sky-700 dark:text-sky-400">2. Deploy sebagai Web App:</strong>{' '}
            Klik <strong>Deploy → New deployment → Web app</strong>. Pilih <em>Execute as: Me</em> dan{' '}
            <em>Who has access: Anyone</em>, lalu klik <strong>Deploy &amp; Authorize</strong>.
          </li>
          <li className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-sky-100 dark:border-slate-800">
            <strong className="text-sky-700 dark:text-sky-400">3. Tempel URL `/exec`:</strong>{' '}
            Salin URL Web App yang berakhiran <code>/exec</code>, tempel ke kolom di bawah, klik{' '}
            <strong>Simpan</strong> lalu <strong>Tes Koneksi</strong>.
          </li>
          <li className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-sky-100 dark:border-slate-800">
            <strong className="text-sky-700 dark:text-sky-400">4. Pastikan Email Petugas Terhubung:</strong>{' '}
            Pastikan setiap petugas di{' '}
            <Link href="/schedule" className="underline font-semibold text-sky-600 dark:text-sky-400">
              /schedule
            </Link>{' '}
            sudah terhubung ke email Gmail-nya agar undangan kalender langsung masuk ke HP masing-masing.
          </li>
        </ol>

        {showScriptCode && (
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-gray-700 dark:text-slate-300">
                Kode <code>Code.gs</code> Siap Tempel:
              </span>
              <button
                type="button"
                onClick={handleCopyScript}
                className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedCode ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedCode ? 'Tersalin!' : 'Salin Kode Apps Script'}</span>
              </button>
            </div>
            <pre className="max-h-60 overflow-auto p-3 rounded-xl bg-slate-950 text-slate-100 text-[11px] font-mono leading-relaxed border border-slate-800">
              {appsScriptCode}
            </pre>
          </div>
        )}
      </div>

      {/* 2. Form Pengaturan Koneksi & Alarm */}
      <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-5 space-y-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-gray-100 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
              <BellRing className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span>Konfigurasi Sinkronisasi &amp; Alarm Pengingat</span>
            </h2>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              Jika diaktifkan, setiap perubahan jadwal di /schedule atau persetujuan tukar shift otomatis memperbarui Google Calendar.
            </p>
          </div>

          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => {
                const next = { ...settings, enabled: e.target.checked };
                setSettings(next);
                void handleSaveSettings(next);
              }}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-gray-200 dark:bg-slate-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:bg-emerald-600 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all relative" />
            <span className="text-xs font-bold text-gray-800 dark:text-slate-200">
              {settings.enabled ? 'Auto-Sync Aktif' : 'Nonaktif'}
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="md:col-span-2 space-y-1.5">
            <label className="text-xs font-semibold text-gray-700 dark:text-slate-300 flex items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5 text-sky-600" />
              <span>URL Web App Google Apps Script (berakhiran /exec)</span>
            </label>
            <input
              type="url"
              value={settings.webhookUrl}
              onChange={(e) => setSettings({ ...settings, webhookUrl: e.target.value })}
              placeholder="https://script.google.com/macros/s/AKfycb.../exec"
              className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-950 text-xs font-mono text-gray-900 dark:text-slate-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-gray-700 dark:text-slate-300 flex items-center gap-1.5">
              <Key className="h-3.5 w-3.5 text-amber-600" />
              <span>Secret Token (harus sama dengan Code.gs)</span>
            </label>
            <input
              type="text"
              value={settings.secretToken}
              onChange={(e) => setSettings({ ...settings, secretToken: e.target.value })}
              className="w-full px-3.5 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-950 text-xs font-mono text-gray-900 dark:text-slate-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-gray-700 dark:text-slate-300">
              Nama Kalender di Google Calendar
            </label>
            <input
              type="text"
              value={settings.calendarName}
              onChange={(e) => setSettings({ ...settings, calendarName: e.target.value })}
              placeholder="Jadwal Piket ICONNET"
              className="w-full px-3.5 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-950 text-xs text-gray-900 dark:text-slate-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-gray-700 dark:text-slate-300">
              Alarm Pengingat Sebelum Jam Mulai Shift
            </label>
            <select
              value={settings.reminderMinutesBefore}
              onChange={(e) =>
                setSettings({ ...settings, reminderMinutesBefore: Number(e.target.value) })
              }
              className="w-full px-3.5 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-950 text-xs text-gray-900 dark:text-slate-100"
            >
              <option value={5}>5 menit sebelum shift</option>
              <option value={10}>10 menit sebelum shift</option>
              <option value={15}>15 menit sebelum shift (Disarankan)</option>
              <option value={30}>30 menit sebelum shift</option>
              <option value={60}>1 jam sebelum shift</option>
              <option value={0}>Tidak perlu pengingat awal</option>
            </select>
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.secondReminderAtStart}
                onChange={(e) =>
                  setSettings({ ...settings, secondReminderAtStart: e.target.checked })
                }
                className="rounded border-gray-300"
              />
              <span>Bunyi alarm kedua tepat saat jam mulai shift (0 menit)</span>
            </label>

            <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.sendGuestInvites}
                onChange={(e) =>
                  setSettings({ ...settings, sendGuestInvites: e.target.checked })
                }
                className="rounded border-gray-300"
              />
              <span>Undang email Gmail petugas (agar muncul langsung di HP masing-masing)</span>
            </label>

            <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.syncFutureOnly}
                onChange={(e) =>
                  setSettings({ ...settings, syncFutureOnly: e.target.checked })
                }
                className="rounded border-gray-300"
              />
              <span>Hanya sinkronkan mulai hari ini ke depan (lewati tanggal lewat)</span>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-100 dark:border-slate-800">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveSettings(settings)}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            <span>Simpan Pengaturan</span>
          </button>

          <button
            type="button"
            disabled={testingConn}
            onClick={() => void handleTestConnection()}
            className="px-4 py-2 rounded-xl bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-800 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {testingConn ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            )}
            <span>Tes Koneksi</span>
          </button>

          <div className="flex items-center gap-1.5 flex-wrap ml-auto">
            <input
              type="email"
              value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              placeholder="Email Gmail tes..."
              className="px-3 py-1.5 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-950 text-xs w-48"
            />
            <button
              type="button"
              disabled={testingEvent || deletingTestEvents}
              onClick={() => void handleSendTestEvent()}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {testingEvent ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>Tes Alarm HP</span>
            </button>
            <button
              type="button"
              disabled={deletingTestEvents || testingEvent}
              onClick={() => void handleDeleteTestEvents()}
              title="Hapus semua event 'TES Pengingat Piket ICONNET' dari Google Calendar"
              className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800 disabled:opacity-50 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {deletingTestEvents ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              <span>Hapus Tes</span>
            </button>
          </div>
        </div>

        {settings.lastSyncStatus && (
          <p className="text-[11px] text-gray-500 dark:text-slate-400">
            Status sync terakhir ({settings.lastSyncMonth || '-'}):{' '}
            <strong className="text-gray-800 dark:text-slate-200">{settings.lastSyncStatus}</strong>
            {settings.lastSyncAt
              ? ` • ${new Date(settings.lastSyncAt).toLocaleString('id-ID', {
                  timeZone: 'Asia/Makassar',
                })} WITA`
              : ''}
          </p>
        )}
      </div>

      {/* 3. Sinkronisasi Bulanan & Status Email Petugas */}
      <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
              <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <span>Sinkronisasi Jadwal Bulan &amp; Cakupan Email Petugas</span>
            </h2>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              Rentang sync aktif: <strong>{preview.rangeStartDate}</strong> s.d.{' '}
              <strong>{preview.rangeEndDate}</strong> • Total{' '}
              <strong>{preview.totalEvents} event</strong> ({preview.eventsWithEmail} punya email,{' '}
              {preview.eventsWithoutEmail} belum ada email).
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => {
                const m = e.target.value;
                setSelectedMonth(m);
                void refreshMonthPreview(m, includePastDays);
              }}
              className="px-3 py-1.5 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-950 text-xs font-semibold"
            />

            <button
              type="button"
              disabled={loadingPreview}
              onClick={() => void refreshMonthPreview(selectedMonth, includePastDays)}
              className="px-3 py-1.5 rounded-xl border border-gray-200 dark:border-slate-700 hover:bg-gray-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingPreview ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>

            <button
              type="button"
              disabled={syncingMonth || clearingMonth}
              onClick={() => void handleSyncMonth()}
              className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {syncingMonth ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CalendarCheck2 className="h-3.5 w-3.5" />
              )}
              <span>
                {syncingMonth
                  ? `Menyinkronkan${syncProgressText ? ` (${syncProgressText})` : '...'}`
                  : 'Sinkronkan Sekarang'}
              </span>
            </button>

            <button
              type="button"
              disabled={clearingMonth || syncingMonth}
              onClick={() => void handleClearMonth()}
              title="Hapus semua event hasil sync bulan ini dari Google Calendar (jalankan sebelum ganti email Apps Script agar tidak double)"
              className="px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800 disabled:opacity-50 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {clearingMonth ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              <span>Bersihkan Sync</span>
            </button>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-gray-600 dark:text-slate-400 cursor-pointer">
          <input
            type="checkbox"
            checked={includePastDays}
            onChange={(e) => {
              const checked = e.target.checked;
              setIncludePastDays(checked);
              void refreshMonthPreview(selectedMonth, checked);
            }}
            className="rounded border-gray-300"
          />
          <span>Sertakan juga tanggal yang sudah lewat di bulan ini dalam sinkronisasi manual</span>
        </label>

        {/* Tabel Petugas & Email Override */}
        <div className="overflow-x-auto border border-gray-200 dark:border-slate-800 rounded-xl">
          <table className="w-full text-xs text-left">
            <thead className="bg-gray-50 dark:bg-slate-800/70 text-gray-600 dark:text-slate-300">
              <tr>
                <th className="px-3 py-2 font-bold">Petugas</th>
                <th className="px-3 py-2 font-bold">Grup</th>
                <th className="px-3 py-2 font-bold text-center">Shift</th>
                <th className="px-3 py-2 font-bold">Email Google Calendar (Otomatis / Override)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
              {preview.memberCoverage.map((m) => {
                const customEmail = settings.customEmails[m.memberId] ?? '';
                return (
                  <tr key={`${m.section}-${m.memberId}`} className="hover:bg-gray-50/70 dark:hover:bg-slate-800/30">
                    <td className="px-3 py-2 font-semibold text-gray-900 dark:text-slate-100">
                      {m.memberName}
                    </td>
                    <td className="px-3 py-2 capitalize text-gray-500 dark:text-slate-400">
                      {m.section}
                    </td>
                    <td className="px-3 py-2 text-center font-mono font-bold text-gray-700 dark:text-slate-300">
                      {m.eventCount}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="email"
                          value={customEmail}
                          onChange={(e) => {
                            const nextMap = { ...settings.customEmails };
                            const val = e.target.value.trim().toLowerCase();
                            if (val) nextMap[m.memberId] = val;
                            else delete nextMap[m.memberId];
                            setSettings({ ...settings, customEmails: nextMap });
                          }}
                          placeholder={m.resolvedEmail || 'Belum ada email — isi email Gmail...'}
                          className="flex-1 min-w-[200px] px-2.5 py-1 rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                        {m.resolvedEmail ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Siap
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 dark:text-amber-400 shrink-0">
                            <AlertTriangle className="h-3.5 w-3.5" /> Kosong
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
