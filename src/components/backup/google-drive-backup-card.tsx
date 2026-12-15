'use client';

import { useEffect, useState } from 'react';
import {
  CloudUpload,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  ExternalLink,
  Loader2,
  FolderOpen,
  Code2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Save,
  Sparkles,
} from 'lucide-react';
import { showAlert, showToast } from '@/lib/swal';
import { todayWITA } from '@/lib/dates';
import { blobToBase64, generateSingleFormPdf } from '@/lib/pdf';

interface DriveSettingsState {
  webhookUrl: string;
  secretToken: string;
  rootFolderName: string;
  rootFolderId: string;
  autoBackupDailyEnabled: boolean;
  autoBackupWeeklyPiketEnabled: boolean;
  lastBackupAt?: string | null;
  lastBackupFileName?: string | null;
  lastBackupFileUrl?: string | null;
  lastBackupFolderUrl?: string | null;
  lastBackupStatus?: string | null;
}

export function GoogleDriveBackupCard() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [backingUpPiket, setBackingUpPiket] = useState(false);
  const [backupProgress, setBackupProgress] = useState<string | null>(null);
  const [piketStartDate, setPiketStartDate] = useState(() => todayWITA());
  const [piketEndDate, setPiketEndDate] = useState(() => todayWITA());
  const [officerFilter, setOfficerFilter] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [showScript, setShowScript] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [appsScriptCode, setAppsScriptCode] = useState('');

  const [settings, setSettings] = useState<DriveSettingsState>({
    webhookUrl: '',
    secretToken: 'icnt-drive-2026',
    rootFolderName: 'Backup Foto Absen ICONNET',
    rootFolderId: '',
    autoBackupDailyEnabled: false,
    autoBackupWeeklyPiketEnabled: false,
  });

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/backup/google-drive', { cache: 'no-store' });
        const json = await res.json().catch(() => ({}));
        if (active && res.ok && json.settings) {
          setSettings(json.settings);
          setAppsScriptCode(json.appsScriptCode || '');
          if (!json.settings.webhookUrl) {
            setShowScript(true);
          }
        }
      } catch {
        // ignore
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function saveSettingsNow(override?: Partial<DriveSettingsState>, toastMsg?: string) {
    setSaving(true);
    try {
      const payload = { ...settings, ...override, action: 'save_settings' };
      const res = await fetch('/api/backup/google-drive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showAlert('Gagal Menyimpan', json.error || 'Terjadi kesalahan saat menyimpan pengaturan.', 'error');
        return false;
      }
      if (json.settings) setSettings(json.settings);
      if (json.appsScriptCode) setAppsScriptCode(json.appsScriptCode);
      if (toastMsg) showToast(toastMsg, 'success');
      return true;
    } catch {
      showAlert('Error', 'Gagal terhubung ke server.', 'error');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    if (!settings.webhookUrl.trim()) {
      showAlert(
        'URL Apps Script Kosong',
        'Tempelkan URL Web App dari Google Apps Script (akhiran /exec) terlebih dahulu.',
        'warning'
      );
      return;
    }
    setTesting(true);
    try {
      await saveSettingsNow();
      const res = await fetch('/api/backup/google-drive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test_connection',
          webhookUrl: settings.webhookUrl,
          secretToken: settings.secretToken,
          rootFolderName: settings.rootFolderName,
          rootFolderId: settings.rootFolderId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        if (json.folderUrl) {
          setSettings((prev) => ({ ...prev, lastBackupFolderUrl: json.folderUrl }));
        }
        const vNote = json.supportsPhotoPdf
          ? 'Versi Apps Script: v2 (siap backup manual & cron otomatis).'
          : 'Catatan: Apps Script Anda masih versi v1 (backup manual sudah bisa, tetapi untuk cron otomatis silakan salin Code.gs terbaru & Deploy New version).';
        showAlert(
          'Koneksi Drive Berhasil!',
          `${json.message || 'Google Apps Script terhubung dan folder siap menerima file PDF.'}\n\n${vNote}`,
          'success'
        );
      } else {
        showAlert('Tes Koneksi Gagal', json.error || 'Tidak dapat terhubung ke Apps Script.', 'error');
      }
    } catch {
      showAlert('Error', 'Gagal menghubungi endpoint tes Google Drive.', 'error');
    } finally {
      setTesting(false);
    }
  }

  async function handleBackupPiketPerShift() {
    if (!settings.webhookUrl.trim()) {
      showAlert('Belum Terhubung', 'Simpan URL Web App Google Apps Script terlebih dahulu.', 'warning');
      return;
    }
    setBackingUpPiket(true);
    setBackupProgress('Mengambil daftar form piket...');
    try {
      const dataRes = await fetch('/api/backup/google-drive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'get_piket_pdf_data',
          startDate: piketStartDate,
          endDate: piketEndDate,
          filterMode: 'all_with_photos',
        }),
      });
      const dataJson = await dataRes.json().catch(() => ({}));
      if (!dataRes.ok || !dataJson.success) {
        showAlert('Backup Piket Gagal', dataJson.error || 'Gagal mengambil data foto piket.', 'error');
        return;
      }

      const rawItems = Array.isArray(dataJson.items) ? dataJson.items : [];
      const filterText = officerFilter.trim().toLowerCase();
      const filteredItems = filterText
        ? rawItems.filter((it: { author_name?: string }) =>
            String(it.author_name || '').toLowerCase().includes(filterText)
          )
        : rawItems;

      if (filteredItems.length === 0) {
        showAlert(
          'Tidak Ada Form Piket',
          filterText
            ? `Tidak ditemukan absen piket untuk petugas "${officerFilter}" pada ${piketStartDate} s/d ${piketEndDate}.`
            : `Tidak ditemukan foto piket pada rentang ${piketStartDate} s/d ${piketEndDate}.`,
          'info'
        );
        return;
      }

      let uploadedCount = 0;
      let lastFileName = '';
      let lastFileUrl: string | null = null;
      let lastFolderUrl: string | null = null;

      for (let idx = 0; idx < filteredItems.length; idx++) {
        const item = filteredItems[idx];
        const officerName = String(item.author_name || 'Petugas').trim();
        setBackupProgress(
          `Membuat & upload PDF ${idx + 1}/${filteredItems.length}: ${officerName} (${item.work_date})...`
        );

        const { blob, filename } = await generateSingleFormPdf(
          item,
          undefined,
          { skipDownload: true }
        );
        const fileBase64 = await blobToBase64(blob);
        const officerFolder = officerName
          .replace(/[\\/:*?"<>|]+/g, ' ')
          .replace(/\s+/g, ' ');
        const subFolderName = `Absen Piket/${String(item.work_date).slice(0, 7)}/${officerFolder}`;

        const uploadRes = await fetch('/api/backup/google-drive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'upload_base64',
            filename,
            subFolderName,
            fileBase64,
          }),
        });
        const uploadJson = await uploadRes.json().catch(() => ({}));
        if (!uploadRes.ok || !uploadJson.success) {
          showAlert(
            'Sebagian / Gagal Upload Drive',
            `Gagal saat mengunggah ${filename}: ${uploadJson.error || 'Error Drive'}`,
            'error'
          );
          return;
        }

        uploadedCount++;
        lastFileName = uploadJson.fileName || filename;
        lastFileUrl = uploadJson.fileUrl || lastFileUrl;
        lastFolderUrl = uploadJson.folderUrl || lastFolderUrl;
      }

      const summaryMsg = `Berhasil backup ${uploadedCount} file PDF piket per shift (masing-masing fokus per petugas)`;
      setSettings((prev) => ({
        ...prev,
        lastBackupAt: new Date().toISOString(),
        lastBackupFileName: lastFileName || prev.lastBackupFileName,
        lastBackupFileUrl: lastFileUrl || prev.lastBackupFileUrl,
        lastBackupFolderUrl: lastFolderUrl || prev.lastBackupFolderUrl,
        lastBackupStatus: summaryMsg,
      }));
      showAlert('Backup Piket Berhasil!', `${summaryMsg} ke Google Drive.`, 'success');
    } catch {
      showAlert('Error', 'Gagal menjalankan backup PDF piket per shift.', 'error');
    } finally {
      setBackingUpPiket(false);
      setBackupProgress(null);
    }
  }

  async function handleCopyScript() {
    if (!appsScriptCode) return;
    await navigator.clipboard.writeText(appsScriptCode);
    setCopiedCode(true);
    showToast('Kode Apps Script (Code.gs) disalin!', 'success');
    setTimeout(() => setCopiedCode(false), 2500);
  }

  const isConnected = Boolean(settings.webhookUrl && settings.webhookUrl.trim());

  return (
    <div
      id="drive-backup"
      className="bg-white dark:bg-slate-900 rounded-2xl p-5 border-2 border-emerald-500/35 dark:border-emerald-700/60 shadow-xs space-y-4"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 shrink-0">
            <CloudUpload className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                Backup Foto Absen (PDF) ke Google Drive
              </h3>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                  isConnected
                    ? 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {isConnected ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" />
                    <span>URL Terpasang</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3 w-3" />
                    <span>Belum Diatur</span>
                  </>
                )}
              </span>
            </div>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 leading-relaxed">
              Hubungkan Google Drive lewat <strong>Google Apps Script Web App</strong> untuk mengarsipkan <strong>1 PDF terpisah per petugas &amp; per shift piket</strong> (fokus ke bukti foto &amp; aktivitas petugas tersebut saja).
            </p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Memuat konfigurasi Google Drive...</span>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3">
            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                URL Web App Google Apps Script <span className="text-rose-500">*</span>
              </label>
              <input
                type="url"
                value={settings.webhookUrl}
                onChange={(e) => setSettings({ ...settings, webhookUrl: e.target.value })}
                placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                className="w-full px-3.5 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                  Secret Token Keamanan
                </label>
                <div className="relative flex items-center gap-1.5">
                  <input
                    type={showSecret ? 'text' : 'password'}
                    value={settings.secretToken}
                    onChange={(e) => setSettings({ ...settings, secretToken: e.target.value })}
                    className="w-full pl-3 pr-9 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecret((v) => !v)}
                    className="absolute right-2.5 text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 cursor-pointer"
                    title="Lihat / Sembunyikan token"
                  >
                    {showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <p className="text-[10px] text-gray-400 dark:text-slate-500 mt-1">
                  Harus sama dengan variabel <code>SECRET_TOKEN</code> di script Apps Script Anda.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                  Nama Folder Induk di Drive
                </label>
                <input
                  type="text"
                  value={settings.rootFolderName}
                  onChange={(e) => setSettings({ ...settings, rootFolderName: e.target.value })}
                  placeholder="Backup Foto Absen ICONNET"
                  className="w-full px-3.5 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <p className="text-[10px] text-gray-400 dark:text-slate-500 mt-1">
                  Atau isi Folder ID spesifik jika sudah punya folder:
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                Google Drive Folder ID (Opsional)
              </label>
              <input
                type="text"
                value={settings.rootFolderId}
                onChange={(e) => setSettings({ ...settings, rootFolderId: e.target.value })}
                placeholder="Kosongkan untuk membuat folder otomatis di My Drive, atau tempel ID folder..."
                className="w-full px-3.5 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
              />
            </div>
          </div>

          {/* Toggle Backup Otomatis */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 space-y-2.5">
            <p className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
              Jadwal Backup Otomatis (via Cron)
            </p>
            <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoBackupDailyEnabled}
                onChange={(e) =>
                  setSettings({ ...settings, autoBackupDailyEnabled: e.target.checked })
                }
                className="mt-0.5 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                <strong>Backup Otomatis Harian (Piket per Shift):</strong> Tiap malam (22:15 WITA), simpan 1 PDF per petugas untuk setiap shift piket hari ini ke folder <code>Absen Piket/YYYY-MM/Nama Petugas</code>.
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoBackupWeeklyPiketEnabled}
                onChange={(e) =>
                  setSettings({ ...settings, autoBackupWeeklyPiketEnabled: e.target.checked })
                }
                className="mt-0.5 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                <strong>Backup Otomatis Mingguan (Arsip Piket per Shift):</strong> Tiap hari Senin pagi, pastikan seluruh shift piket 7 hari sebelumnya tersimpan per petugas di folder <code>Absen Piket/YYYY-MM/Nama Petugas</code>.
              </span>
            </label>
          </div>

          {/* Filter Manual Backup Piket per Shift */}
          <div className="p-3.5 rounded-2xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/70 dark:border-indigo-900/50 space-y-3">
            <p className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
              Backup Manual PDF Piket per Shift (1 PDF = 1 Petugas &amp; 1 Shift)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Dari Tanggal
                </label>
                <input
                  type="date"
                  value={piketStartDate}
                  onChange={(e) => setPiketStartDate(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Sampai Tanggal
                </label>
                <input
                  type="date"
                  value={piketEndDate}
                  onChange={(e) => setPiketEndDate(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Filter Nama Petugas (Opsional)
                </label>
                <input
                  type="text"
                  value={officerFilter}
                  onChange={(e) => setOfficerFilter(e.target.value)}
                  placeholder="Mis. Marfin (kosong = semua)"
                  className="w-full px-3 py-1.5 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100"
                />
              </div>
            </div>
            {backupProgress && (
              <p className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                {backupProgress}
              </p>
            )}
          </div>

          {/* Tombol Aksi */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => saveSettingsNow(undefined, 'Pengaturan Google Drive tersimpan!')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 transition shadow-2xs cursor-pointer"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span>Simpan Pengaturan</span>
            </button>

            <button
              type="button"
              disabled={testing}
              onClick={handleTestConnection}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900 border border-emerald-200 dark:border-emerald-800 transition cursor-pointer"
            >
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              <span>Tes Koneksi Drive</span>
            </button>

            <button
              type="button"
              disabled={backingUpPiket}
              onClick={handleBackupPiketPerShift}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 transition cursor-pointer"
            >
              {backingUpPiket ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />}
              <span>Backup PDF Piket per Shift</span>
            </button>
          </div>

          {/* Info Status Backup Terakhir */}
          {(settings.lastBackupAt || settings.lastBackupFolderUrl) && (() => {
            const isFailed = Boolean(settings.lastBackupStatus?.startsWith('Gagal'));
            return (
              <div
                className={`p-3 rounded-xl border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                  isFailed
                    ? 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/60 text-rose-800 dark:text-rose-200'
                    : 'bg-emerald-50/50 dark:bg-emerald-950/25 border-emerald-200/70 dark:border-emerald-900/50 text-slate-600 dark:text-slate-300'
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  {isFailed && <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-rose-600 dark:text-rose-400" />}
                  <div>
                    <span
                      className={`font-semibold ${
                        isFailed
                          ? 'text-rose-800 dark:text-rose-300'
                          : 'text-emerald-800 dark:text-emerald-300'
                      }`}
                    >
                      {settings.lastBackupStatus || 'Siap'}
                    </span>
                    {settings.lastBackupAt && (
                      <span className="ml-2 text-slate-500 dark:text-slate-400">
                        ({new Date(settings.lastBackupAt).toLocaleString('id-ID', { timeZone: 'Asia/Makassar' })} WITA)
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {settings.lastBackupFileUrl && (
                    <a
                      href={settings.lastBackupFileUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-300 hover:underline"
                    >
                      <span>Buka File</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {settings.lastBackupFolderUrl && (
                    <a
                      href={settings.lastBackupFolderUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-bold text-blue-700 dark:text-blue-300 hover:underline"
                    >
                      <FolderOpen className="h-3 w-3" />
                      <span>Buka Folder Drive</span>
                    </a>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Panduan & Kode Apps Script Siap Pakai */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setShowScript((v) => !v)}
              className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <Code2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Panduan Setup &amp; Kode Google Apps Script (Code.gs)
              </span>
              {showScript ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>

            {showScript && (
              <div className="p-4 space-y-3 text-xs bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800">
                <ol className="list-decimal pl-4 space-y-1 text-slate-600 dark:text-slate-300 leading-relaxed">
                  <li>
                    Buka{' '}
                    <a
                      href="https://script.google.com/home/projects/create"
                      target="_blank"
                      rel="noreferrer"
                      className="text-blue-600 dark:text-blue-400 font-semibold underline inline-flex items-center gap-0.5"
                    >
                      script.google.com <ExternalLink className="h-3 w-3" />
                    </a>{' '}
                    menggunakan akun Google pemilik Drive.
                  </li>
                  <li>Hapus semua isi bawaan, lalu salin dan tempelkan kode di bawah ini ke editor <code>Code.gs</code>.</li>
                  <li>
                    Klik <strong>Deploy</strong> &rarr; <strong>New deployment</strong> &rarr; ikon roda gigi pilih <strong>Web app</strong>.
                  </li>
                  <li>
                    Set <strong>Execute as: Me</strong> dan <strong>Who has access: Anyone</strong> (wajib <em>Anyone</em> agar server bisa mengirim file tanpa login browser), lalu klik <strong>Deploy</strong> &amp; izinkan akses Drive.
                  </li>
                  <li>Salin <strong>Web app URL</strong> (berakhiran <code>/exec</code>), tempel ke kolom URL di atas, lalu klik <strong>Simpan</strong> &amp; <strong>Tes Koneksi Drive</strong>.</li>
                </ol>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    Code.gs (sudah menyertakan Token &amp; Nama Folder Anda)
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyScript}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold bg-slate-800 hover:bg-slate-900 text-white transition cursor-pointer"
                  >
                    {copiedCode ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedCode ? 'Tersalin!' : 'Salin Kode Code.gs'}</span>
                  </button>
                </div>

                <pre className="p-3 rounded-xl bg-slate-950 text-emerald-300 text-[11px] font-mono overflow-x-auto max-h-64 leading-relaxed">
                  {appsScriptCode}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
