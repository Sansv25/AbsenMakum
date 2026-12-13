'use client';

import { useState } from 'react';
import Link from 'next/link';
import type {
  PiketWaReminderSettings,
  TodayPiketReminderCandidate,
  TodayPiketReminderEvaluation,
} from '@/lib/data/piket-reminder';
import { showAlert, showToast } from '@/lib/swal';
import {
  MessageCircle,
  Key,
  Clock,
  Send,
  Save,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Loader2,
  Calendar,
  ExternalLink,
  History,
  Phone,
  Ticket,
  Download,
  Copy,
  Webhook,
} from 'lucide-react';

interface PiketReminderClientProps {
  initialSettings: PiketWaReminderSettings;
  initialEvaluation: TodayPiketReminderEvaluation;
  hasEnvToken: boolean;
}

export function PiketReminderClient({
  initialSettings,
  initialEvaluation,
  hasEnvToken,
}: PiketReminderClientProps) {
  const [settings, setSettings] = useState<PiketWaReminderSettings>(initialSettings);
  const [evaluation, setEvaluation] = useState<TodayPiketReminderEvaluation>(initialEvaluation);
  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [sendingAll, setSendingAll] = useState(false);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [testPhone, setTestPhone] = useState('');
  const [testingSend, setTestingSend] = useState(false);

  const missingCandidates = evaluation.candidates.filter((c) => !c.hasMulai && c.attendanceStatus === 'belum_absen');
  const eligibleWithPhone = missingCandidates.filter((c) => Boolean(c.waTarget));

  async function refreshPreview() {
    setRefreshing(true);
    try {
      const res = await fetch('/api/schedule/reminders', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memuat status jadwal');
      if (data.settings) setSettings(data.settings);
      if (data.evaluation) setEvaluation(data.evaluation);
    } catch (err: unknown) {
      showAlert('Gagal Memuat', err instanceof Error ? err.message : 'Gagal memuat status', 'error');
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSaveSettings(nextSettings = settings) {
    setSaving(true);
    try {
      const res = await fetch('/api/schedule/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_settings',
          settings: nextSettings,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan pengaturan');
      if (data.settings) setSettings(data.settings);
      if (data.evaluation) setEvaluation(data.evaluation);
      showToast('Pengaturan Fonnte tersimpan!', 'success');
    } catch (err: unknown) {
      showAlert('Gagal Menyimpan', err instanceof Error ? err.message : 'Error menyimpan', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSend() {
    if (!testPhone.trim()) {
      showAlert('Nomor Kosong', 'Masukkan nomor WhatsApp tujuan tes terlebih dahulu.', 'warning');
      return;
    }
    setTestingSend(true);
    try {
      const res = await fetch('/api/schedule/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test_send',
          testPhone: testPhone.trim(),
          settings: { fonnteToken: settings.fonnteToken },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal mengirim pesan tes');
      showAlert('Tes Fonnte Berhasil', data.message || 'Pesan tes terkirim!', 'success');
    } catch (err: unknown) {
      showAlert('Tes Fonnte Gagal', err instanceof Error ? err.message : 'Gagal kirim', 'error');
    } finally {
      setTestingSend(false);
    }
  }

  async function handleSendReminders(targetKeys?: string[]) {
    if (targetKeys && targetKeys.length === 1) {
      setSendingKey(targetKeys[0]);
    } else {
      setSendingAll(true);
    }
    try {
      const res = await fetch('/api/schedule/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_now',
          targetKeys,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal mengirim pengingat');

      if (data.settings) setSettings(data.settings);
      if (data.evaluation) setEvaluation(data.evaluation);

      if (data.sentCount > 0 && data.failedCount === 0) {
        showToast(`Berhasil kirim ${data.sentCount} pengingat WA!`, 'success');
      } else if (data.sentCount > 0 || data.failedCount > 0) {
        showAlert(
          'Hasil Pengiriman',
          `Terkirim: ${data.sentCount}, Gagal: ${data.failedCount}${
            data.results?.[0]?.detail ? `\nDetail: ${data.results[0].detail}` : ''
          }`,
          data.failedCount > 0 ? 'warning' : 'success'
        );
      } else {
        showAlert('Tidak Ada yang Dikirim', data.skippedReason || 'Semua petugas sudah absen atau nomor WA belum tersedia.', 'info');
      }
    } catch (err: unknown) {
      showAlert('Gagal Kirim Pengingat', err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setSendingAll(false);
      setSendingKey(null);
    }
  }

  function updateCustomPhone(member: TodayPiketReminderCandidate, value: string) {
    setSettings((prev) => ({
      ...prev,
      customPhones: {
        ...prev.customPhones,
        [member.memberId]: value,
      },
    }));
  }

  return (
    <div className="space-y-5">
      {/* Status Banner + Switch Otomatis */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 shrink-0">
              <MessageCircle className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                Pengingat Otomatis Fonnte WhatsApp
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                Mengecek jadwal <Link href="/schedule" className="text-blue-600 dark:text-blue-400 hover:underline font-semibold">/schedule</Link> hari ini ({evaluation.dateStr}, {evaluation.witaTimeStr} WITA). Jika petugas belum absen piket / tiket setelah jam target, bot kirim chat pengingat ke WA petugas.
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-2xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/70 cursor-pointer shrink-0 self-start sm:self-center">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => {
                const next = { ...settings, enabled: e.target.checked };
                setSettings(next);
                handleSaveSettings(next);
              }}
              className="w-4 h-4 accent-emerald-600 rounded"
            />
            <span className="text-xs font-bold text-gray-800 dark:text-slate-200">
              {settings.enabled ? 'Aktif Otomatis' : 'Nonaktif'}
            </span>
          </label>
        </div>

        {/* Token Fonnte & Jadwal Jam */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-gray-100 dark:border-slate-800">
          <div className="md:col-span-2 space-y-1.5">
            <label className="text-xs font-bold text-gray-700 dark:text-slate-300 flex items-center gap-1.5">
              <Key className="w-3.5 h-3.5 text-emerald-600" />
              <span>Fonnte API Device Token</span>
              {hasEnvToken && !settings.fonnteToken && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-semibold">
                  Menggunakan Env Server (FONNTE_TOKEN)
                </span>
              )}
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  type={showToken ? 'text' : 'password'}
                  value={settings.fonnteToken}
                  onChange={(e) => setSettings((s) => ({ ...s, fonnteToken: e.target.value }))}
                  placeholder="Tempel token device dari dashboard fonnte.com..."
                  className="w-full pl-3 pr-10 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 p-1"
                  title={showToken ? 'Sembunyikan Token' : 'Lihat Token'}
                >
                  {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <a
                href="https://md.fonnte.com/new/device.php"
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700 inline-flex items-center gap-1 shrink-0"
              >
                <span>Fonnte</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-700 dark:text-slate-300 flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-emerald-600" />
              <span>Nomor WhatsApp Bot Pengirim Fonnte</span>
            </label>
            <input
              type="text"
              value={settings.senderPhone}
              onChange={(e) => setSettings((s) => ({ ...s, senderPhone: e.target.value }))}
              placeholder="Contoh: 6285151670374"
              className="w-full px-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
            />
            <p className="text-[11px] text-gray-500 dark:text-slate-400">
              Dipakai untuk tombol <strong>Chat Bot WA</strong> dan kartu kontak <code>.vcf</code> petugas.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-700 dark:text-slate-300 flex items-center gap-1.5">
              <Webhook className="w-3.5 h-3.5 text-indigo-500" />
              <span>Webhook Auto-Reply Fonnte</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                suppressHydrationWarning
                value={
                  typeof window !== 'undefined'
                    ? `${window.location.origin}/api/fonnte/webhook`
                    : 'https://absen-icnt.madesanjaya255.workers.dev/api/fonnte/webhook'
                }
                className="flex-1 px-3 py-2 text-[11px] rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-100 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 font-mono"
              />
              <button
                type="button"
                onClick={() => {
                  const url = `${window.location.origin}/api/fonnte/webhook`;
                  navigator.clipboard?.writeText(url);
                  showToast('URL Webhook Fonnte disalin!', 'success');
                }}
                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Salin</span>
              </button>
            </div>
            <p className="text-[11px] text-gray-500 dark:text-slate-400">
              Di Fonnte → Device → Edit: nyalakan <strong>Auto Read = On</strong> &amp; tempel URL ini agar petugas yang chat duluan dibalas otomatis sesuai nama sistem.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-700 dark:text-slate-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-blue-500" />
              <span>Jam Pengingat Shift Pagi (M1/Q1/T1) — WITA</span>
            </label>
            <input
              type="time"
              value={settings.pagiReminderTime}
              onChange={(e) => setSettings((s) => ({ ...s, pagiReminderTime: e.target.value }))}
              className="w-full px-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-gray-700 dark:text-slate-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-indigo-500" />
              <span>Jam Pengingat Shift Sore/Malam (M2/Q2/T2) — WITA</span>
            </label>
            <input
              type="time"
              value={settings.malamReminderTime}
              onChange={(e) => setSettings((s) => ({ ...s, malamReminderTime: e.target.value }))}
              className="w-full px-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        {/* Opsi Tambahan */}
        <div className="flex flex-wrap items-center gap-4 pt-1">
          <label className="inline-flex items-center gap-2 text-xs text-gray-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.includeTicketWarning}
              onChange={(e) =>
                setSettings((s) => ({ ...s, includeTicketWarning: e.target.checked }))
              }
              className="w-4 h-4 accent-blue-600 rounded"
            />
            <span>Sertakan info antrean tiket aktif bagi petugas Piket Tiket (T1/T2)</span>
          </label>

          <label className="inline-flex items-center gap-2 text-xs text-gray-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.skipDayOff}
              onChange={(e) => setSettings((s) => ({ ...s, skipDayOff: e.target.checked }))}
              className="w-4 h-4 accent-blue-600 rounded"
            />
            <span>Lewati pengingat saat Akhir Pekan / Tanggal Merah</span>
          </label>

          <label className="inline-flex items-center gap-2 text-xs text-gray-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.webhookAutoReplyEnabled}
              onChange={(e) =>
                setSettings((s) => ({ ...s, webhookAutoReplyEnabled: e.target.checked }))
              }
              className="w-4 h-4 accent-indigo-600 rounded"
            />
            <span>Balas otomatis chat masuk petugas via Webhook (arahan simpan kontak)</span>
          </label>
        </div>

        {/* Sinkronisasi Kontak Anti-463 */}
        <div className="p-3.5 rounded-2xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
              Sinkronisasi Kontak Petugas (Cegah Error 463 WhatsApp)
            </p>
            <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
              Export semua nama &amp; nomor WA petugas dari sistem untuk di-import ke HP WhatsApp bot (<code>.vcf</code>) atau Phone Book Fonnte (<code>.csv</code>).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href="/api/schedule/reminders/contacts?format=vcf"
              download="Kontak-Petugas-ICONNET.vcf"
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Kontak HP (.vcf)</span>
            </a>
            <a
              href="/api/schedule/reminders/contacts?format=csv"
              download="Kontak-Petugas-ICONNET-Fonnte.csv"
              className="px-3 py-1.5 rounded-xl text-xs font-semibold border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/40 transition inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Phone Book (.csv)</span>
            </a>
          </div>
        </div>

        {/* Template Pesan */}
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-700 dark:text-slate-300 block">
            Template Chat Pengingat WhatsApp
          </label>
          <textarea
            rows={5}
            value={settings.messageTemplate}
            onChange={(e) => setSettings((s) => ({ ...s, messageTemplate: e.target.value }))}
            className="w-full px-3 py-2.5 text-xs rounded-2xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
          />
          <p className="text-[11px] text-gray-500 dark:text-slate-400">
            Variabel: <code>{'{name}'}</code>, <code>{'{shiftCode}'}</code>, <code>{'{jobLabel}'}</code>, <code>{'{shiftLabel}'}</code>, <code>{'{date}'}</code>, <code>{'{scheduleTime}'}</code>, <code>{'{absenUrl}'}</code>, <code>{'{ticketNote}'}</code>
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-2 flex-1 min-w-[220px]">
            <input
              type="text"
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
              placeholder="No WA tes (misal: 081234567890)"
              className="flex-1 max-w-xs px-3 py-2 text-xs rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white"
            />
            <button
              type="button"
              onClick={handleTestSend}
              disabled={testingSend}
              className="px-3.5 py-2 rounded-xl text-xs font-bold border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {testingSend ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Tes Kirim WA</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleSaveSettings()}
            disabled={saving}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition inline-flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Simpan Pengaturan</span>
          </button>
        </div>
      </div>

      {/* Preview Jadwal Piket Hari Ini & Status Absen */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-blue-500" />
              <span>Jadwal Piket Hari Ini ({evaluation.dateStr})</span>
              {evaluation.isDayOff && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300">
                  {evaluation.holidayName || 'Akhir Pekan'}
                </span>
              )}
            </h2>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
              <span>Terjadwal: <strong>{evaluation.candidates.length}</strong> slot</span>
              <span>•</span>
              <span className={missingCandidates.length > 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-emerald-600 dark:text-emerald-400 font-semibold'}>
                Belum absen: {missingCandidates.length}
              </span>
              {(evaluation.ticketsSummary.queued > 0 || evaluation.ticketsSummary.needsAdmin > 0) && (
                <>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-semibold">
                    <Ticket className="w-3.5 h-3.5" />
                    Tiket aktif: {evaluation.ticketsSummary.queued} antrean / {evaluation.ticketsSummary.needsAdmin} butuh admin
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={refreshPreview}
              disabled={refreshing}
              className="px-3 py-2 rounded-xl text-xs font-semibold border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh Status</span>
            </button>

            <button
              type="button"
              onClick={() => handleSendReminders()}
              disabled={sendingAll || eligibleWithPhone.length === 0}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition inline-flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
            >
              {sendingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Kirim Semua Belum Absen ({eligibleWithPhone.length})</span>
            </button>
          </div>
        </div>

        {evaluation.candidates.length === 0 ? (
          <div className="p-6 text-center rounded-2xl bg-gray-50 dark:bg-slate-800/50 border border-dashed border-gray-200 dark:border-slate-700 text-xs text-gray-500 dark:text-slate-400">
            Belum ada petugas yang dijadwalkan di <code>/schedule</code> untuk tanggal {evaluation.dateStr}.
          </div>
        ) : (
          <div className="divide-y divide-gray-100 dark:divide-slate-800 rounded-2xl border border-gray-200 dark:border-slate-800 overflow-hidden">
            {evaluation.candidates.map((c) => {
              const isMissing = !c.hasMulai && c.attendanceStatus === 'belum_absen';
              return (
                <div
                  key={c.key}
                  className="p-3.5 bg-white dark:bg-slate-900 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-gray-900 dark:text-slate-100">
                        {c.memberName}
                      </span>
                      <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">
                        {c.shiftCode} • {c.jobLabelText}
                      </span>
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {c.shiftLabelText} ({c.reminderTimeStr} WITA)
                      </span>
                      {isMissing ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                          <AlertTriangle className="w-3 h-3" />
                          Belum Absen Piket
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="w-3 h-3" />
                          {c.attendanceStatus === 'lengkap' ? 'Absen Lengkap' : 'Sudah Absen Mulai'}
                        </span>
                      )}
                      {c.alreadySentToday && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                          ✓ Sudah diingatkan hari ini
                        </span>
                      )}
                      {c.waActivated && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800">
                          ✓ Aktif Chat Bot
                        </span>
                      )}
                    </div>

                    <p className="text-[11px] text-gray-500 dark:text-slate-400">
                      {c.waTarget ? (
                        <>
                          WA: <strong className="font-mono text-gray-700 dark:text-slate-200">{c.waTarget}</strong>
                          {c.matchedProfileName ? ` (${c.matchedProfileName})` : ''}
                        </>
                      ) : (
                        <span className="text-rose-600 dark:text-rose-400 font-semibold">
                          Nomor WA belum ditemukan di profil — isi nomor manual di samping lalu klik Simpan Pengaturan
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="relative">
                      <Phone className="w-3 h-3 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={settings.customPhones[c.memberId] || ''}
                        onChange={(e) => updateCustomPhone(c, e.target.value)}
                        placeholder={c.rawPhone ? `Profil: ${c.rawPhone}` : 'Isi No WA manual...'}
                        className="pl-7 pr-2.5 py-1.5 text-[11px] rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 w-44"
                        title="Opsional: isi nomor WA manual jika nama di schedule belum cocok dengan akun"
                      />
                    </div>

                    {isMissing && (
                      <button
                        type="button"
                        disabled={!c.waTarget || sendingKey === c.key || sendingAll}
                        onClick={() => handleSendReminders([c.key])}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        {sendingKey === c.key ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        <span>Ingatkan WA</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Log Pengiriman Terakhir */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-200 dark:border-slate-800 p-5 shadow-xs space-y-3">
        <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
          <History className="w-4 h-4 text-slate-500" />
          <span>Riwayat Pengiriman Fonnte Terakhir</span>
        </h2>

        {settings.lastLogs.length === 0 ? (
          <p className="text-xs text-gray-500 dark:text-slate-400 italic">
            Belum ada riwayat pengingat WA yang dikirim.
          </p>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {settings.lastLogs.map((log) => (
              <div
                key={log.id}
                className="p-2.5 rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-gray-900 dark:text-slate-100">
                      {log.memberName}
                    </span>
                    <span className="text-[11px] font-mono text-gray-500">{log.targetPhone}</span>
                    <span className="text-[11px] text-blue-600 dark:text-blue-400 font-semibold">
                      {log.jobLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400">{log.detail}</p>
                </div>

                <div className="text-right">
                  <span
                    className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      log.status === 'success'
                        ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {log.status === 'success' ? 'Terkirim' : 'Gagal'}
                  </span>
                  <p className="text-[10px] text-gray-400 mt-0.5">
                    {new Date(log.sentAt).toLocaleString('id-ID', { timeZone: 'Asia/Makassar' })} WITA
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
