'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { parseCustomerBlock } from '@/lib/ticketing/parseCustomerBlock';
import { parseBillingBlock } from '@/lib/ticketing/parseBillingBlock';
import { ticketInputSchema, ticketBaseIdentitySchema } from '@/lib/ticketing/validation';
import {
  classifyExistingCustomerTickets,
  validateWifiPasswordLength,
} from '@/lib/ticketing/guardrails';
import { TicketImageUploader } from '@/components/ticketing/ticket-image-uploader';
import type { CompressedImageResult } from '@/lib/ticketing/compressImage';
import type { Ticket, TicketCategory, TicketStatus } from '@/lib/ticketing/types';
import {
  X,
  ClipboardPaste,
  Sparkles,
  Ticket as TicketIcon,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Trash2,
  ArrowRight,
  ArrowLeft,
  FileText,
  ImageIcon,
  WifiOff,
  KeyRound,
  Receipt,
  Calendar,
} from 'lucide-react';
import { customSwal, showToast } from '@/lib/swal';
import { broadcastTicketChange } from '@/lib/ticketing/realtime';
import { getStatusLabel, formatDateWITA } from '@/lib/ticketing/format';

interface NewTicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (newTicket: Ticket) => void;
  currentUser: { id: string; name: string } | null;
}

type ChangeDataOption = 'password' | 'email' | 'phone' | 'other';

const EMPTY_FORM_DATA = {
  customer_id: '',
  pln_id: '',
  phone: '',
  alt_phone: '',
  name: '',
  address: '',
  email: '',
  regional: '',
  office: '',
  complaint: '',
  // Khusus Ubah Data
  new_username: '',
  new_password: '',
  new_email: '',
  new_phone: '',
  // Khusus Fix Billing
  last_payment_date: '',
  last_payment_time: '',
  payment_amount: '',
  payment_channel: '',
  billing_status: '',
  billing_month: '',
  invoice_number: '',
  usage_period: '',
};

function formatBillingDateIndonesian(dateStr: string): string {
  if (!dateStr) return '-';
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(dt);
  } catch {
    return dateStr;
  }
}

export function NewTicketModal({
  isOpen,
  onClose,
  onSuccess,
  currentUser,
}: NewTicketModalProps) {
  // Kategori input tiket: Gangguan, Ubah Data, Fix Billing
  const [category, setCategory] = useState<TicketCategory>('gangguan');
  const [changeOptions, setChangeOptions] = useState<ChangeDataOption[]>(['password']);

  // Wizard steps: 1 = Data Mentah, 2 = Form Input Manual, 3 = Upload Gambar Bukti
  const [step, setStep] = useState<1 | 2 | 3>(1);

  const [pasteInput, setPasteInput] = useState('');
  const [billingPasteInput, setBillingPasteInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingDuplicate, setCheckingDuplicate] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [selectedImages, setSelectedImages] = useState<CompressedImageResult[]>([]);

  const [formData, setFormData] = useState(EMPTY_FORM_DATA);

  if (!isOpen) return null;

  const toggleChangeOption = (opt: ChangeDataOption) => {
    setChangeOptions((prev) => {
      if (prev.includes(opt)) {
        return prev.length > 1 ? prev.filter((item) => item !== opt) : prev;
      }
      return [...prev, opt];
    });
    setFormErrors((prev) => {
      const next = { ...prev };
      delete next.change_fields;
      return next;
    });
  };

  const handleCategoryChange = (nextCategory: TicketCategory) => {
    setCategory(nextCategory);
    setErrorMsg(null);
    setFormErrors({});
  };

  const handleParse = (text: string) => {
    setPasteInput(text);
    if (!text.trim()) {
      setFormData((prev) => ({
        ...EMPTY_FORM_DATA,
        // Pertahankan hasil parse data tagihan jika kotak ke-2 Fix Billing masih terisi
        ...(billingPasteInput.trim()
          ? {
              last_payment_date: prev.last_payment_date,
              last_payment_time: prev.last_payment_time,
              payment_amount: prev.payment_amount,
              payment_channel: prev.payment_channel,
              billing_status: prev.billing_status,
              billing_month: prev.billing_month,
              invoice_number: prev.invoice_number,
              usage_period: prev.usage_period,
            }
          : {}),
      }));
      setFormErrors({});
      return;
    }

    const parsed = parseCustomerBlock(text);
    const parsedBillingFromBox1 = parseBillingBlock(text);
    // Deteksi tambahan dari teks mentah untuk kategori Ubah Data & Fix Billing
    const emailNewMatch = text.match(/(?:email\s*baru)\s*[:=-]\s*([^\s\n]+)/i);
    const phoneNewMatch = text.match(/(?:(?:no|nomor)\s*(?:telp|telepon|hp|wa)\s*baru)\s*[:=-]\s*([^\n]+)/i);
    const userNewMatch = text.match(/(?:username|ssid)(?:\s*baru)?\s*[:=-]\s*([^\n]+)/i);
    const passNewMatch = text.match(/(?:password|pw|sandi)(?:\s*baru)?\s*[:=-]\s*([^\n]+)/i);

    setFormData((prev) => ({
      ...prev,
      customer_id: parsed.customer_id || prev.customer_id,
      pln_id: parsed.pln_id || prev.pln_id,
      phone: parsed.phone || prev.phone,
      alt_phone: parsed.alt_phone || prev.alt_phone,
      name: parsed.name || prev.name,
      address: parsed.address || prev.address,
      email: parsed.email || prev.email,
      regional: parsed.regional || prev.regional,
      office: parsed.office || prev.office,
      complaint: parsed.complaint || prev.complaint,
      new_email: emailNewMatch?.[1]?.trim() || prev.new_email,
      new_phone: phoneNewMatch?.[1]?.trim() || prev.new_phone,
      new_username: userNewMatch?.[1]?.trim() || prev.new_username,
      new_password: passNewMatch?.[1]?.trim() || prev.new_password,
      last_payment_date: parsedBillingFromBox1.last_payment_date || prev.last_payment_date,
      last_payment_time: parsedBillingFromBox1.last_payment_time || prev.last_payment_time,
      payment_amount: parsedBillingFromBox1.payment_amount || prev.payment_amount,
      payment_channel: parsedBillingFromBox1.payment_channel || prev.payment_channel,
      billing_status: parsedBillingFromBox1.billing_status || prev.billing_status,
      billing_month: parsedBillingFromBox1.billing_month || prev.billing_month,
      invoice_number: parsedBillingFromBox1.invoice_number || prev.invoice_number,
      usage_period: parsedBillingFromBox1.usage_period || prev.usage_period,
    }));
    setFormErrors({});
  };

  const handleParseBilling = (text: string) => {
    setBillingPasteInput(text);
    if (!text.trim()) {
      setFormData((prev) => ({
        ...prev,
        last_payment_date: '',
        last_payment_time: '',
        payment_amount: '',
        payment_channel: '',
        billing_status: '',
        billing_month: '',
        invoice_number: '',
        usage_period: '',
      }));
      return;
    }

    const parsedBilling = parseBillingBlock(text);
    setFormData((prev) => ({
      ...prev,
      last_payment_date: parsedBilling.last_payment_date || prev.last_payment_date,
      last_payment_time: parsedBilling.last_payment_time || prev.last_payment_time,
      payment_amount: parsedBilling.payment_amount || prev.payment_amount,
      payment_channel: parsedBilling.payment_channel || prev.payment_channel,
      billing_status: parsedBilling.billing_status || prev.billing_status,
      billing_month: parsedBilling.billing_month || prev.billing_month,
      invoice_number: parsedBilling.invoice_number || prev.invoice_number,
      usage_period: parsedBilling.usage_period || prev.usage_period,
    }));
    setFormErrors((prev) => {
      if (!prev.last_payment_date) return prev;
      const next = { ...prev };
      delete next.last_payment_date;
      return next;
    });
  };

  const handlePasteClipboardTo = async (target: 'customer' | 'billing') => {
    try {
      if (!navigator.clipboard?.readText) {
        showToast('Gunakan shortcut keyboard Ctrl+V di kotak teks.', 'info');
        return;
      }
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        showToast('Clipboard masih kosong. Salin teks terlebih dahulu.', 'info');
        return;
      }
      if (target === 'billing') {
        handleParseBilling(text);
      } else {
        handleParse(text);
      }
      showToast('Teks mentah berhasil ditempel!', 'success');
    } catch {
      showToast('Gunakan shortcut keyboard Ctrl+V langsung di kotak teks.', 'info');
    }
  };

  const handleFillDemoData = () => {
    if (category === 'ubah_data') {
      const demoUbah = `ID Pelanggan: 151000663039
ID PLN: 551400201269
Telepon: +6281775447019
Nama: I NYOMAN MUDANA
Email: mudana63@yahoo.com
Username Baru: ICONNET_Mudana
Password Baru: Mudana2026#
Email Baru: mudana.baru@gmail.com
Permintaan ubah password WiFi dan email akun pelanggan.`;
      setChangeOptions(['password', 'email']);
      handleParse(demoUbah);
      return;
    }

    if (category === 'fix_billing') {
      const demoCustomer = `ID Pelanggan: 151000663039
ID PLN: 551400201269
Telepon: +6281775447019
Nama: I NYOMAN MUDANA
Email: mudana63@yahoo.com
Pelanggan sudah melakukan pembayaran namun status tagihan masih muncul / layanan belum aktif.`;
      const demoBillingHistory = `Status
LUNAS
Tahun Bulan
2026-11
No. Invoice
109335576
Rp Total
Rp. 331.890
Tgl Lunas
2026-11-22 18:22
Periode Penggunaan
2026-11-01 - 2026-11-30`;
      handleParse(demoCustomer);
      handleParseBilling(demoBillingHistory);
      return;
    }

    const demo = `ID Pelanggan
151000663039
ID PLN
551400201269
Telepon
+6281775447019
Nama
I NYOMAN MUDANA
Alamat
BANJAR SILADAN DESA TAMANBALI KEC BANGLI KAB BANGLI BALI
Email
mudana63@yahoo.com
Regional
BALI & NUSA TENGGARA
Kantor Perwakilan
BALI

Lampu indikator LOS berkedip merah sejak pagi hari, koneksi internet terputus.`;
    handleParse(demo);
  };

  const buildComposedComplaint = (): string => {
    if (category === 'gangguan') {
      return formData.complaint.trim();
    }

    if (category === 'ubah_data') {
      const labels: Record<ChangeDataOption, string> = {
        password: 'Ubah Password / Username WiFi',
        email: 'Ubah Email',
        phone: 'Ubah No. Telepon / WA',
        other: 'Ubah Data Lainnya',
      };
      const lines: string[] = [
        '[KATEGORI: UBAH DATA]',
        `Jenis Permintaan: ${changeOptions.map((o) => labels[o]).join(', ')}`,
      ];
      if (changeOptions.includes('password')) {
        if (formData.new_username.trim()) {
          lines.push(`• Username / SSID Baru: ${formData.new_username.trim()}`);
        }
        if (formData.new_password.trim()) {
          lines.push(`• Password Baru: ${formData.new_password.trim()}`);
        }
      }
      if (changeOptions.includes('email') && formData.new_email.trim()) {
        lines.push(`• Email Baru: ${formData.new_email.trim()}`);
      }
      if (changeOptions.includes('phone') && formData.new_phone.trim()) {
        lines.push(`• No. Telepon / WA Baru: ${formData.new_phone.trim()}`);
      }
      if (formData.complaint.trim()) {
        lines.push(`Keterangan: ${formData.complaint.trim()}`);
      }
      return lines.join('\n');
    }

    // Fix Billing
    const dateDisplay = formatBillingDateIndonesian(formData.last_payment_date);
    const timeSuffix = formData.last_payment_time.trim() ? ` (${formData.last_payment_time.trim()})` : '';
    const lines: string[] = [
      '[KATEGORI: FIX BILLING]',
      `• Tanggal Bayar Terakhir: ${dateDisplay}${timeSuffix}`,
    ];
    if (formData.billing_status.trim()) {
      lines.push(`• Status Pembayaran: ${formData.billing_status.trim()}`);
    }
    if (formData.billing_month.trim()) {
      lines.push(`• Tahun Bulan Tagihan: ${formData.billing_month.trim()}`);
    }
    if (formData.invoice_number.trim()) {
      lines.push(`• No. Invoice: ${formData.invoice_number.trim()}`);
    }
    if (formData.payment_amount.trim()) {
      lines.push(`• Nominal Pembayaran: ${formData.payment_amount.trim()}`);
    }
    if (formData.usage_period.trim()) {
      lines.push(`• Periode Penggunaan: ${formData.usage_period.trim()}`);
    }
    if (formData.payment_channel.trim()) {
      lines.push(`• Metode / Channel Bayar: ${formData.payment_channel.trim()}`);
    }
    lines.push(
      `Keterangan: ${
        formData.complaint.trim() ||
        'Buatkan Tiket FDB / sinkronisasi status pembayaran pelanggan.'
      }`
    );
    return lines.join('\n');
  };

  const handleNextFromStep1 = () => {
    if (pasteInput.trim()) {
      handleParse(pasteInput);
    }
    if (category === 'fix_billing' && billingPasteInput.trim()) {
      handleParseBilling(billingPasteInput);
    }
    setErrorMsg(null);
    setStep(2);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (formErrors[name]) {
      setFormErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
  };

  const handleNextFromStep2 = async () => {
    setErrorMsg(null);
    setFormErrors({});

    if (category === 'gangguan') {
      const validation = ticketInputSchema.safeParse(formData);
      if (!validation.success) {
        const errors: Record<string, string> = {};
        validation.error.issues.forEach((issue) => {
          const path = issue.path[0] as string;
          errors[path] = issue.message;
        });
        setFormErrors(errors);
        setErrorMsg('Mohon lengkapi kolom wajib: ID Pelanggan, Nama, dan Rincian Keluhan.');
        return;
      }
    } else {
      const baseCheck = ticketBaseIdentitySchema.safeParse(formData);
      const errors: Record<string, string> = {};
      if (!baseCheck.success) {
        baseCheck.error.issues.forEach((issue) => {
          const path = issue.path[0] as string;
          errors[path] = issue.message;
        });
      }

      if (category === 'ubah_data') {
        const hasChangeDetail = Boolean(
          (changeOptions.includes('password') &&
            (formData.new_username.trim() || formData.new_password.trim())) ||
            (changeOptions.includes('email') && formData.new_email.trim()) ||
            (changeOptions.includes('phone') && formData.new_phone.trim()) ||
            formData.complaint.trim()
        );
        if (!hasChangeDetail) {
          errors.change_fields =
            'Isi minimal salah satu data baru (Username/Password, Email baru, No. Telepon baru, atau Catatan perubahan).';
        } else if (changeOptions.includes('password') && formData.new_password.trim()) {
          const pwCheck = validateWifiPasswordLength(formData.new_password);
          if (!pwCheck.valid && pwCheck.error) {
            errors.change_fields = pwCheck.error;
          }
        }
      }

      if (category === 'fix_billing' && !formData.last_payment_date.trim()) {
        errors.last_payment_date = 'Tanggal bayar terakhir wajib diisi untuk Fix Billing.';
      }

      if (Object.keys(errors).length > 0) {
        setFormErrors(errors);
        setErrorMsg(
          errors.change_fields ||
            errors.last_payment_date ||
            'Mohon lengkapi kolom wajib yang ditandai merah.'
        );
        return;
      }
    }

    const cleanCustId = formData.customer_id.trim();
    if (!cleanCustId) {
      setStep(3);
      return;
    }

    setCheckingDuplicate(true);
    try {
      const supabase = createClient();
      const { data: existingTickets, error: checkError } = await supabase
        .from('tickets')
        .select('id, name, customer_id, status, ticket_number, created_at')
        .eq('customer_id', cleanCustId)
        .order('created_at', { ascending: false })
        .limit(5);

      if (checkError) {
        console.error('Error checking duplicate customer_id:', checkError);
      } else if (existingTickets && existingTickets.length > 0) {
        const { activeBlocking, recentWithin7Days } = classifyExistingCustomerTickets(existingTickets);
        const renderTicketCards = (rows: typeof existingTickets) =>
          rows
            .map((t) => {
              const stLabel = getStatusLabel(t.status as TicketStatus);
              const dateFormatted = formatDateWITA(t.created_at);
              const num = t.ticket_number
                ? `<div style="margin-top: 4px; font-size: 11px; font-family: monospace; color: #10b981; font-weight: 700;">No. Tiket: ${t.ticket_number}</div>`
                : '';
              return `
                <div style="background: rgba(148, 163, 184, 0.1); border: 1px solid rgba(148, 163, 184, 0.25); border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; text-align: left;">
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; gap: 8px;">
                    <span style="font-weight: 700; font-size: 12px;">${t.name}</span>
                    <span style="font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 9999px; background: rgba(59, 130, 246, 0.15); color: #2563eb;">${stLabel}</span>
                  </div>
                  <div style="font-size: 11px; opacity: 0.8;">
                    Dibuat: <b>${dateFormatted}</b>
                  </div>
                  ${num}
                </div>
              `;
            })
            .join('');

        if (activeBlocking.length > 0) {
          await customSwal.fire({
            title: 'Tiket Pelanggan Masih Aktif!',
            html: `
              <div style="text-align: left; font-size: 12px; line-height: 1.5;">
                <p style="margin-bottom: 10px;">
                  Pelanggan dengan ID <b style="color: #dc2626; font-family: monospace;">${cleanCustId}</b> masih memiliki tiket aktif yang sedang antre atau ditangani bot/admin:
                </p>
                <div style="max-height: 180px; overflow-y: auto; margin-bottom: 12px;">
                  ${renderTicketCards(activeBlocking)}
                </div>
                <p style="font-weight: 600; color: #dc2626; margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.2);">
                  Tidak dapat membuat tiket baru sebelum tiket aktif tersebut selesai agar tidak terjadi spam chat ke CS ICONNET.
                </p>
              </div>
            `,
            icon: 'error',
            confirmButtonText: 'Mengerti, Tutup',
            buttonsStyling: false,
            customClass: {
              popup: 'rounded-2xl shadow-xl border border-gray-100 dark:border-slate-800 bg-white dark:bg-slate-900 font-sans p-6 text-left',
              title: 'text-base font-bold text-rose-600 dark:text-rose-400 mb-2',
              htmlContainer: 'text-xs text-gray-600 dark:text-slate-300 leading-relaxed',
              confirmButton:
                'px-4 py-2.5 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 shadow-sm mx-1.5 transition-colors',
            },
          });
          return;
        }

        if (recentWithin7Days.length > 0) {
          const confirmProceed = await customSwal.fire({
            title: 'Tiket Pernah Dibuat (< 7 Hari)',
            html: `
              <div style="text-align: left; font-size: 12px; line-height: 1.5;">
                <p style="margin-bottom: 10px;">
                  Pelanggan dengan ID <b style="color: #2563eb; font-family: monospace;">${cleanCustId}</b> sudah pernah dibuatkan tiket dalam 7 hari terakhir:
                </p>
                <div style="max-height: 180px; overflow-y: auto; margin-bottom: 12px;">
                  ${renderTicketCards(recentWithin7Days)}
                </div>
                <p style="font-weight: 600; margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.2);">
                  Apakah Anda yakin ingin tetap membuat tiket baru untuk ID Pelanggan ini?
                </p>
              </div>
            `,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: 'Ya, Tetap Lanjut Buat Tiket',
            cancelButtonText: 'Batal / Periksa Dulu',
            reverseButtons: true,
            focusCancel: true,
            buttonsStyling: false,
            customClass: {
              popup: 'rounded-2xl shadow-xl border border-gray-100 dark:border-slate-800 bg-white dark:bg-slate-900 font-sans p-6 text-left',
              title: 'text-base font-bold text-gray-900 dark:text-slate-100 mb-2',
              htmlContainer: 'text-xs text-gray-600 dark:text-slate-300 leading-relaxed',
              confirmButton:
                'px-4 py-2.5 rounded-xl text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 shadow-sm mx-1.5 transition-colors',
              cancelButton:
                'px-4 py-2.5 rounded-xl text-xs font-semibold text-gray-700 dark:text-slate-300 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 border border-gray-200 dark:border-slate-700 mx-1.5 transition-colors',
            },
          });

          if (!confirmProceed.isConfirmed) {
            return;
          }
        }
      }

      setStep(3);
    } finally {
      setCheckingDuplicate(false);
    }
  };

  const handleSubmit = async () => {
    setErrorMsg(null);
    setLoading(true);

    try {
      const supabase = createClient();

      const composedComplaint = buildComposedComplaint();

      // 1. Simpan tiket baru
      const insertPayload: Record<string, unknown> = {
        customer_id: formData.customer_id.trim(),
        pln_id: formData.pln_id.trim() || null,
        phone: formData.phone.trim() || null,
        alt_phone: formData.alt_phone.trim() || null,
        name: formData.name.trim(),
        address: formData.address.trim() || null,
        email: formData.email.trim() || null,
        regional: formData.regional.trim() || null,
        office: formData.office.trim() || null,
        complaint: composedComplaint,
        status: 'queued' as const,
        mode: 'ai' as const,
        created_by: currentUser?.id || null,
        creator_name: currentUser?.name || null,
      };

      let { data: ticket, error: ticketError } = await supabase
        .from('tickets')
        .insert(insertPayload)
        .select('*')
        .single();

      // Fallback jika database Supabase belum menambahkan kolom alt_phone
      if (ticketError && ticketError.message?.includes('alt_phone')) {
        const fallbackComplaint = formData.alt_phone.trim()
          ? `${composedComplaint}\n\nCP Alt: ${formData.alt_phone.trim()}`
          : composedComplaint;
        const fallbackPayload: Record<string, unknown> = { ...insertPayload, complaint: fallbackComplaint };
        delete fallbackPayload.alt_phone;

        const res = await supabase.from('tickets').insert(fallbackPayload).select('*').single();
        ticket = res.data;
        ticketError = res.error;
      }

      if (ticketError || !ticket) {
        throw new Error(ticketError?.message || 'Gagal menyimpan data tiket.');
      }

      // 2. Unggah foto keluhan jika ada
      if (selectedImages.length > 0) {
        for (let idx = 0; idx < selectedImages.length; idx++) {
          const item = selectedImages[idx];
          const ext = item.file.name.split('.').pop() || 'jpg';
          const fileName = `${ticket.id}/${Date.now()}_${idx + 1}.${ext}`;

          const { error: uploadError } = await supabase.storage
            .from('ticket-images')
            .upload(fileName, item.file, {
              contentType: item.file.type,
              cacheControl: '3600',
              upsert: false,
            });

          if (!uploadError) {
            await supabase.from('ticket_images').insert({
              ticket_id: ticket.id,
              storage_path: fileName,
              mime: item.file.type,
              size_bytes: item.compressedSize,
            });
          }
        }
      }

      // 3. Catat riwayat di ticket_events
      await supabase.from('ticket_events').insert({
        ticket_id: ticket.id,
        event_type: 'created',
        title: 'Tiket Dibuat',
        description: `Tiket dibuat manual oleh ${currentUser?.name || 'Petugas'} dan dimasukkan ke antrean.`,
        created_by: currentUser?.id || null,
        creator_name: currentUser?.name || null,
      });

      // 4. Update antrean di ticketing_settings
      try {
        const { data: currentQueue } = await supabase
          .from('ticketing_settings')
          .select('value')
          .eq('key', 'queue_order')
          .single();

        let newOrder: string[] = [];
        if (currentQueue?.value && Array.isArray(currentQueue.value)) {
          newOrder = [...currentQueue.value, ticket.id];
        } else {
          newOrder = [ticket.id];
        }

        await supabase
          .from('ticketing_settings')
          .upsert({ key: 'queue_order', value: newOrder, updated_at: new Date().toISOString() });
      } catch (queueErr) {
        console.warn('Could not update queue order:', queueErr);
      }

      // Siarkan penambahan tiket baru ke seluruh perangkat lain secara real-time
      await broadcastTicketChange(supabase, 'create', {
        ticketId: ticket.id,
        ticket,
      });

      fetch('/api/ticketing/bot-gate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'wake', reason: 'web_ticket_created' }),
      }).catch(() => {});

      showToast(`Tiket pelanggan ${ticket.name} berhasil dibuat!`, 'success');
      onSuccess(ticket as Ticket);
      handleResetAndClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Terjadi kesalahan sistem.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleResetAndClose = () => {
    setCategory('gangguan');
    setChangeOptions(['password']);
    setStep(1);
    setPasteInput('');
    setBillingPasteInput('');
    setSelectedImages([]);
    setErrorMsg(null);
    setFormErrors({});
    setFormData(EMPTY_FORM_DATA);
    onClose();
  };

  const composedComplaintPreview = buildComposedComplaint();

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/70 backdrop-blur-xs overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 rounded-t-3xl sm:rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden sm:my-6 flex flex-col max-h-[95dvh] sm:max-h-[92vh]">
        {/* MODAL HEADER */}
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-gray-100 dark:border-slate-800 flex items-center justify-between bg-gray-50/50 dark:bg-slate-900/60 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 bg-blue-100 dark:bg-blue-950/80 rounded-xl text-blue-600 dark:text-blue-400 shrink-0">
              <TicketIcon className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-gray-900 dark:text-slate-100 leading-tight truncate">
                Buat Tiket Pelanggan Baru
              </h2>
              <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                Pilih jenis layanan &bull; Data Mentah &bull; Form Input &bull; Bukti Foto
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleResetAndClose}
            className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition shrink-0"
            title="Tutup"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 3 NAVIGASI KATEGORI TIKET */}
        <div className="px-4 sm:px-5 py-2.5 bg-white dark:bg-slate-900 border-b border-gray-100 dark:border-slate-800 shrink-0">
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/60">
            <button
              type="button"
              onClick={() => handleCategoryChange('gangguan')}
              className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                category === 'gangguan'
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700/60'
              }`}
            >
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Gangguan</span>
            </button>

            <button
              type="button"
              onClick={() => handleCategoryChange('ubah_data')}
              className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                category === 'ubah_data'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700/60'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Ubah Data</span>
            </button>

            <button
              type="button"
              onClick={() => handleCategoryChange('fix_billing')}
              className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                category === 'fix_billing'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700/60'
              }`}
            >
              <Receipt className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Fix Billing</span>
            </button>
          </div>
        </div>

        {/* STEP PROGRESS WIZARD */}
        <div className="px-4 sm:px-5 py-2.5 bg-gray-100/70 dark:bg-slate-800/50 border-b border-gray-200/60 dark:border-slate-700/60 grid grid-cols-3 gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setStep(1)}
            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-bold transition text-left ${
              step === 1
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-gray-600 dark:text-slate-300 hover:bg-white/50 dark:hover:bg-slate-800'
            }`}
          >
            <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] shrink-0 ${
              step === 1 ? 'bg-white text-blue-600' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-300'
            }`}>
              1
            </span>
            <span className="truncate">Data Mentah</span>
          </button>

          <button
            type="button"
            onClick={handleNextFromStep1}
            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-bold transition text-left ${
              step === 2
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-gray-600 dark:text-slate-300 hover:bg-white/50 dark:hover:bg-slate-800'
            }`}
          >
            <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] shrink-0 ${
              step === 2 ? 'bg-white text-blue-600' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-300'
            }`}>
              2
            </span>
            <span className="truncate">Form Data</span>
          </button>

          <button
            type="button"
            onClick={handleNextFromStep2}
            disabled={checkingDuplicate}
            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-bold transition text-left ${
              step === 3
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-gray-600 dark:text-slate-300 hover:bg-white/50 dark:hover:bg-slate-800'
            } disabled:opacity-50`}
          >
            <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] shrink-0 ${
              step === 3 ? 'bg-white text-blue-600' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-300'
            }`}>
              3
            </span>
            <span className="truncate">Bukti Foto</span>
          </button>
        </div>

        {/* MODAL BODY (SCROLLABLE) */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {errorMsg && (
            <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-2xl flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-500" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* ================= STEP 1: INPUT DATA MENTAH ================= */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <label className="text-xs font-bold text-gray-800 dark:text-slate-200 flex items-center gap-1.5">
                  <ClipboardPaste className="h-4 w-4 text-blue-600" />
                  <span>
                    {category === 'fix_billing'
                      ? '1. Data Mentah Pelanggan'
                      : 'Tempel Teks Mentah / Chat Pelanggan'}
                  </span>
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handlePasteClipboardTo('customer')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 rounded-lg transition"
                  >
                    <ClipboardPaste className="h-3 w-3" />
                    <span>Tempel Clipboard</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleFillDemoData}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/50 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 rounded-lg transition"
                  >
                    <Sparkles className="h-3 w-3 text-amber-500" />
                    <span>Contoh Data</span>
                  </button>
                  {pasteInput && (
                    <button
                      type="button"
                      onClick={() => handleParse('')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition"
                      title="Bersihkan Teks"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Hapus</span>
                    </button>
                  )}
                </div>
              </div>

              <textarea
                value={pasteInput}
                onChange={(e) => setPasteInput(e.target.value)}
                rows={category === 'fix_billing' ? 5 : 8}
                placeholder={
                  category === 'ubah_data'
                    ? `Tempelkan permintaan ubah data pelanggan di sini...\nContoh format:\nID Pelanggan: 151000xxxxxx\nNama: Budi Santoso\nTelepon: 081234567890\nUsername Baru: ICONNET_Budi\nPassword Baru: Budi2026#\nEmail Baru: budi.baru@gmail.com`
                    : category === 'fix_billing'
                    ? `Tempelkan data identitas pelanggan di sini...\nContoh:\nID Pelanggan: 151000xxxxxx\nID PLN: 551400xxxxxx\nNama: Budi Santoso\nTelepon: 081234567890\nKeluhan: Sudah bayar tapi tagihan masih muncul.`
                    : `Tempelkan chat keluhan pelanggan dari WhatsApp / Telegram / Email di sini...\nContoh format:\nID Pelanggan: 151000xxxxxx\nNama: Budi Santoso\nTelepon: 081234567890\nAlamat: Jl. Raya Denpasar No. 10\nKendala: Lampu LOS merah kedip-kedip, internet tidak bisa connect.`
                }
                className="w-full p-3.5 text-xs font-mono rounded-2xl border border-gray-300 dark:border-slate-700 bg-gray-50/50 dark:bg-slate-800/50 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 leading-relaxed"
              />

              {/* Kotak Data Mentah #2 khusus Fix Billing (Data Riwayat Pembayaran / Tagihan) */}
              {category === 'fix_billing' && (
                <div className="space-y-2.5 p-3.5 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <label className="text-xs font-bold text-amber-950 dark:text-amber-200 flex items-center gap-1.5">
                      <Receipt className="h-4 w-4 text-amber-600" />
                      <span>2. Data Mentah Pembayaran / Tagihan</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handlePasteClipboardTo('billing')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-white hover:bg-amber-100/70 dark:bg-slate-800 dark:hover:bg-slate-700 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800 rounded-lg transition"
                      >
                        <ClipboardPaste className="h-3 w-3" />
                        <span>Tempel Billing</span>
                      </button>
                      {billingPasteInput && (
                        <button
                          type="button"
                          onClick={() => handleParseBilling('')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition"
                          title="Bersihkan Data Billing"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Hapus</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <textarea
                    value={billingPasteInput}
                    onChange={(e) => setBillingPasteInput(e.target.value)}
                    rows={6}
                    placeholder={`Tempelkan hasil copy riwayat pembayaran / tagihan di sini...\nContoh format:\nStatus\nLUNAS\nTahun Bulan\n2026-11\nNo. Invoice\n109335576\nRp Total\nRp. 331.890\nTgl Lunas\n2026-11-22 18:22\nPeriode Penggunaan\n2026-11-01 - 2026-11-30`}
                    className="w-full p-3 text-xs font-mono rounded-xl border border-amber-300/80 dark:border-amber-800 bg-white dark:bg-slate-900/70 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-amber-500 leading-relaxed"
                  />
                </div>
              )}

              <div className="p-3.5 bg-sky-50/70 dark:bg-sky-950/30 border border-sky-100 dark:border-sky-900/60 rounded-2xl space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-bold text-sky-800 dark:text-sky-300">
                  <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                  <span>Ekstraksi Otomatis:</span>
                </div>
                <p className="text-[11px] text-sky-700/90 dark:text-sky-300/80 leading-relaxed">
                  {category === 'fix_billing'
                    ? 'Saat menekan tombol Lanjut, kotak 1 otomatis mengisi Data Pelanggan dan kotak 2 otomatis mengekstrak Status, Tahun Bulan, No. Invoice, Rp Total, Tgl Lunas, dan Periode Penggunaan.'
                    : 'Saat menekan tombol Lanjut, sistem otomatis mendeteksi ID Pelanggan, No PLN, Nama, Telepon WhatsApp, Alamat, dan Keluhan ke kolom isian formulir langkah ke-2.'}
                </p>
              </div>
            </div>
          )}

          {/* ================= STEP 2: INPUT MANUAL TERSTRUKTUR ================= */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-200 flex items-center gap-1.5">
                  <FileText className="h-4 w-4 text-blue-600" />
                  <span>Periksa &amp; Lengkapi Data Tiket</span>
                </span>
                <span className="text-[11px] text-gray-400">
                  Kolom bertanda <span className="text-red-500">*</span> wajib diisi
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* ID Pelanggan */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                    ID Pelanggan <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    name="customer_id"
                    value={formData.customer_id}
                    onChange={handleChange}
                    placeholder="Contoh: 151000663039"
                    className={`w-full px-3 py-2 text-xs rounded-xl border ${
                      formErrors.customer_id
                        ? 'border-red-500 focus:ring-red-500 bg-red-50/30'
                        : 'border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800'
                    } text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono`}
                  />
                  {formErrors.customer_id && (
                    <p className="text-[10px] text-red-500 mt-0.5">{formErrors.customer_id}</p>
                  )}
                </div>

                {/* ID PLN */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                    ID PLN (Opsional)
                  </label>
                  <input
                    type="text"
                    name="pln_id"
                    value={formData.pln_id}
                    onChange={handleChange}
                    placeholder="Contoh: 551400201269"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono"
                  />
                </div>

                {/* Nama Pelanggan */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                    Nama Pelanggan <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    name="name"
                    value={formData.name}
                    onChange={handleChange}
                    placeholder="Contoh: I Nyoman Mudana"
                    className={`w-full px-3 py-2 text-xs rounded-xl border ${
                      formErrors.name
                        ? 'border-red-500 focus:ring-red-500 bg-red-50/30'
                        : 'border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800'
                    } text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500`}
                  />
                  {formErrors.name && (
                    <p className="text-[10px] text-red-500 mt-0.5">{formErrors.name}</p>
                  )}
                </div>

                {/* Nomor Telepon / WhatsApp */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                    No. Telepon / WhatsApp
                  </label>
                  <input
                    type="text"
                    name="phone"
                    value={formData.phone}
                    onChange={handleChange}
                    placeholder="Contoh: 081234567890"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono"
                  />
                </div>
              </div>

              {/* Input Khusus Gangguan (tetap sama) */}
              {category === 'gangguan' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {/* Telepon Alternatif */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        No. Telepon Alternatif (Opsional)
                      </label>
                      <input
                        type="text"
                        name="alt_phone"
                        value={formData.alt_phone}
                        onChange={handleChange}
                        placeholder="Contoh: 089876543210"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono"
                      />
                    </div>

                    {/* Email Pelanggan */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Email Pelanggan (Opsional)
                      </label>
                      <input
                        type="email"
                        name="email"
                        value={formData.email}
                        onChange={handleChange}
                        placeholder="pelanggan@email.com"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>

                    {/* Regional */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Regional (Opsional)
                      </label>
                      <input
                        type="text"
                        name="regional"
                        value={formData.regional}
                        onChange={handleChange}
                        placeholder="BALI & NUSA TENGGARA"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>

                    {/* Kantor Perwakilan */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Kantor Perwakilan (Opsional)
                      </label>
                      <input
                        type="text"
                        name="office"
                        value={formData.office}
                        onChange={handleChange}
                        placeholder="BALI"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>
                  </div>

                  {/* Alamat Lengkap */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                      Alamat Lengkap Pelanggan
                    </label>
                    <textarea
                      name="address"
                      value={formData.address}
                      onChange={handleChange}
                      rows={2}
                      placeholder="Nama jalan, banjar, kelurahan, kecamatan, kabupaten/kota..."
                      className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 leading-relaxed"
                    />
                  </div>

                  {/* Rincian Keluhan / Kendala */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                      Rincian Keluhan / Kendala <span className="text-red-500">*</span>
                    </label>
                    <textarea
                      name="complaint"
                      value={formData.complaint}
                      onChange={handleChange}
                      rows={3}
                      placeholder="Jelaskan kendala koneksi, indikator lampu modem (LOS/PON), atau keluhan pelanggan..."
                      className={`w-full px-3 py-2 text-xs rounded-xl border ${
                        formErrors.complaint
                          ? 'border-red-500 focus:ring-red-500 bg-red-50/30'
                          : 'border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800'
                      } text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500 leading-relaxed`}
                    />
                    {formErrors.complaint && (
                      <p className="text-[10px] text-red-500 mt-0.5">{formErrors.complaint}</p>
                    )}
                  </div>
                </>
              )}

              {/* Input Khusus Ubah Data */}
              {category === 'ubah_data' && (
                <div className="space-y-3.5 p-3.5 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200/80 dark:border-indigo-900/60">
                  <div>
                    <label className="block text-xs font-bold text-indigo-900 dark:text-indigo-200 mb-1.5">
                      Pilih Data yang Ingin Diubah <span className="text-red-500">*</span>
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { id: 'password', label: 'Password / Username WiFi' },
                          { id: 'email', label: 'Email Akun' },
                          { id: 'phone', label: 'No. Telepon / WA' },
                          { id: 'other', label: 'Lainnya' },
                        ] as const
                      ).map((opt) => {
                        const active = changeOptions.includes(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => toggleChangeOption(opt.id)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                              active
                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                                : 'bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-300 border-gray-200 dark:border-slate-700 hover:border-indigo-300'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Email Lama (Opsional) */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Email Terdaftar Saat Ini (Opsional)
                      </label>
                      <input
                        type="email"
                        name="email"
                        value={formData.email}
                        onChange={handleChange}
                        placeholder="email.lama@gmail.com"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      />
                    </div>

                    {changeOptions.includes('password') && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                            Username / SSID WiFi Baru (Opsional)
                          </label>
                          <input
                            type="text"
                            name="new_username"
                            value={formData.new_username}
                            onChange={handleChange}
                            placeholder="Contoh: ICONNET_Rumah"
                            className="w-full px-3 py-2 text-xs rounded-xl border border-indigo-300 dark:border-indigo-800 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                            Password Baru
                          </label>
                          <input
                            type="text"
                            name="new_password"
                            value={formData.new_password}
                            onChange={handleChange}
                            placeholder="Masukkan password baru yang diminta"
                            className="w-full px-3 py-2 text-xs rounded-xl border border-indigo-300 dark:border-indigo-800 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                          />
                        </div>
                      </>
                    )}

                    {changeOptions.includes('email') && (
                      <div>
                        <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                          Email Baru
                        </label>
                        <input
                          type="email"
                          name="new_email"
                          value={formData.new_email}
                          onChange={handleChange}
                          placeholder="email.baru@gmail.com"
                          className="w-full px-3 py-2 text-xs rounded-xl border border-indigo-300 dark:border-indigo-800 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                        />
                      </div>
                    )}

                    {changeOptions.includes('phone') && (
                      <div>
                        <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                          No. Telepon / WA Baru
                        </label>
                        <input
                          type="text"
                          name="new_phone"
                          value={formData.new_phone}
                          onChange={handleChange}
                          placeholder="Contoh: 081234567890"
                          className="w-full px-3 py-2 text-xs rounded-xl border border-indigo-300 dark:border-indigo-800 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                      Catatan / Detail Tambahan (Opsional)
                    </label>
                    <textarea
                      name="complaint"
                      value={formData.complaint}
                      onChange={handleChange}
                      rows={2}
                      placeholder="Contoh: Pelanggan meminta reset password WiFi & verifikasi ulang email..."
                      className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500 leading-relaxed"
                    />
                    {formErrors.change_fields && (
                      <p className="text-[10px] text-red-500 mt-1">{formErrors.change_fields}</p>
                    )}
                  </div>
                </div>
              )}

              {/* Input Khusus Fix Billing */}
              {category === 'fix_billing' && (
                <div className="space-y-3.5 p-3.5 rounded-2xl bg-amber-50/60 dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-900/60">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Tanggal Bayar Terakhir */}
                    <div>
                      <label className="block text-xs font-bold text-amber-950 dark:text-amber-200 mb-1 flex items-center gap-1">
                        <Calendar className="h-3.5 w-3.5 text-amber-600" />
                        <span>Tanggal Bayar Terakhir</span>
                        <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="date"
                        name="last_payment_date"
                        value={formData.last_payment_date}
                        onChange={handleChange}
                        className={`w-full px-3 py-2 text-xs rounded-xl border ${
                          formErrors.last_payment_date
                            ? 'border-red-500 focus:ring-red-500 bg-red-50/30'
                            : 'border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-800'
                        } text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500`}
                      />
                      {formErrors.last_payment_date && (
                        <p className="text-[10px] text-red-500 mt-0.5">
                          {formErrors.last_payment_date}
                        </p>
                      )}
                    </div>

                    {/* Nominal Pembayaran */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Nominal Pembayaran (Opsional)
                      </label>
                      <input
                        type="text"
                        name="payment_amount"
                        value={formData.payment_amount}
                        onChange={handleChange}
                        placeholder="Contoh: Rp 265.000"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>

                    {/* Channel Bayar */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Metode / Channel Bayar (Opsional)
                      </label>
                      <input
                        type="text"
                        name="payment_channel"
                        value={formData.payment_channel}
                        onChange={handleChange}
                        placeholder="Contoh: PLN Mobile / VA BCA / QRIS"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>

                    {/* Status Pembayaran */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Status Pembayaran (Opsional)
                      </label>
                      <input
                        type="text"
                        name="billing_status"
                        value={formData.billing_status}
                        onChange={handleChange}
                        placeholder="Contoh: LUNAS"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>

                    {/* Tahun Bulan */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Tahun Bulan (Opsional)
                      </label>
                      <input
                        type="text"
                        name="billing_month"
                        value={formData.billing_month}
                        onChange={handleChange}
                        placeholder="Contoh: 2026-11"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>

                    {/* No. Invoice */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        No. Invoice (Opsional)
                      </label>
                      <input
                        type="text"
                        name="invoice_number"
                        value={formData.invoice_number}
                        onChange={handleChange}
                        placeholder="Contoh: 109335576"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>

                    {/* Periode Penggunaan */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Periode Penggunaan (Opsional)
                      </label>
                      <input
                        type="text"
                        name="usage_period"
                        value={formData.usage_period}
                        onChange={handleChange}
                        placeholder="Contoh: 2026-11-01 - 2026-11-30"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>

                    {/* Email */}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                        Email Pelanggan (Opsional)
                      </label>
                      <input
                        type="email"
                        name="email"
                        value={formData.email}
                        onChange={handleChange}
                        placeholder="pelanggan@email.com"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                      Keterangan Kendala Billing (Opsional)
                    </label>
                    <textarea
                      name="complaint"
                      value={formData.complaint}
                      onChange={handleChange}
                      rows={2}
                      placeholder="Contoh: Sudah melakukan pembayaran bulan ini namun tagihan masih belum ter-update / masih terisolir..."
                      className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-amber-500 leading-relaxed"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ================= STEP 3: INPUT BUKTI FOTO ================= */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-200 flex items-center gap-1.5">
                  <ImageIcon className="h-4 w-4 text-blue-600" />
                  <span>Lampirkan Foto Bukti / Screenshot Keluhan</span>
                </span>
                <span className="text-[11px] text-gray-400">
                  Opsional (Maksimal 6 foto)
                </span>
              </div>

              {/* Uploader Komponen */}
              <div className="bg-gray-50/60 dark:bg-slate-800/40 p-3.5 rounded-2xl border border-gray-200 dark:border-slate-700">
                <TicketImageUploader
                  images={selectedImages}
                  onChange={setSelectedImages}
                  maxFiles={6}
                />
              </div>

              {/* Ringkasan Tiket Singkat Sebelum Dibuat */}
              <div className="p-3.5 bg-gray-50 dark:bg-slate-800/60 rounded-2xl border border-gray-200 dark:border-slate-700 space-y-2 text-xs">
                <span className="font-bold text-gray-700 dark:text-slate-300 block">
                  Ringkasan Tiket yang Akan Dibuat:
                </span>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-gray-400 block">Pelanggan:</span>
                    <span className="font-bold text-gray-900 dark:text-slate-100">
                      {formData.name || '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-gray-400 block">ID Pelanggan:</span>
                    <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                      {formData.customer_id || '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-gray-400 block">Telepon / WA:</span>
                    <span className="font-mono text-gray-700 dark:text-slate-300">
                      {formData.phone || '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-gray-400 block">Status Awal:</span>
                    <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                      Dalam Antrean
                    </span>
                  </div>
                </div>
                <div className="pt-1 border-t border-gray-200/80 dark:border-slate-700/80">
                  <span className="text-gray-400 block text-[10px]">
                    Detail Permintaan ({category === 'gangguan' ? 'Gangguan' : category === 'ubah_data' ? 'Ubah Data' : 'Fix Billing'}):
                  </span>
                  <p className="text-gray-700 dark:text-slate-300 whitespace-pre-wrap line-clamp-4 text-[11px] mt-0.5">
                    {composedComplaintPreview || '-'}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* MODAL FOOTER */}
        <div className="px-5 py-3.5 border-t border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-900/60 flex items-center justify-between gap-3 shrink-0">
          <div>
            {step === 1 ? (
              <button
                type="button"
                onClick={handleResetAndClose}
                className="px-3.5 py-2 text-xs font-semibold text-gray-600 hover:text-gray-900 dark:text-slate-400 dark:hover:text-slate-100 rounded-xl transition"
              >
                Batal
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setStep((prev) => (prev === 3 ? 2 : 1))}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-gray-700 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-xl transition disabled:opacity-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Kembali</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step === 1 && (
              <button
                type="button"
                onClick={handleNextFromStep1}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition shadow-xs"
              >
                <span>Lanjut ke Form Input</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                onClick={handleNextFromStep2}
                disabled={checkingDuplicate}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition shadow-xs disabled:opacity-50"
              >
                {checkingDuplicate ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Memeriksa Duplikat...</span>
                  </>
                ) : (
                  <>
                    <span>Lanjut ke Upload Foto</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </>
                )}
              </button>
            )}

            {step === 3 && (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs disabled:opacity-50"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Menyimpan Tiket...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Selesai &amp; Buat Tiket</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
