import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { notifyWaGroupTicketOutcome } from '@/lib/ticketing/wa-group-ticket';

function detectTicketCategory(complaint?: string | null): 'gangguan' | 'ubah_data' | 'fix_billing' {
  const raw = String(complaint || '').trim();
  const upper = raw.toUpperCase();
  const lower = raw.toLowerCase();
  if (
    upper.includes('[KATEGORI: UBAH DATA]') ||
    /(?:ubah|ganti)\s*(?:password|pw|kata\s*sandi|nama\s*wifi|ssid|email|e-mail|no\.?\s*(?:hp|telp|wa|telepon)|nomor)/.test(
      lower
    ) ||
    /(?:nama\s*wifi\s*baru|password\s*baru|ssid\s*baru|email\s*baru|nomor\s*baru)/.test(lower)
  ) {
    return 'ubah_data';
  }
  if (
    upper.includes('[KATEGORI: FIX BILLING]') ||
    /(?:fix\s*billing|tanggal\s*bayar\s*terakhir)/.test(lower)
  ) {
    return 'fix_billing';
  }
  return 'gangguan';
}

function extractTicketOutcome(
  text: string,
  ticketCategory: 'gangguan' | 'ubah_data' | 'fix_billing' = 'gangguan'
): { type: string; value: string } | null {
  if (!text) return null;
  const lower = text.toLowerCase();

  const blacklist = new Set([
    'ICONNET', 'WHATSAPP', 'INSTAGRAM', 'INTERNET', 'MODEMNYA',
    'PELAPORAN', 'PELAPORANNYA', 'GANGGUAN', 'INFORMASI', 'PERANGKAT',
    'PERBAIKAN', 'KENDALANYA', 'NOMORNYA', 'TERDAFTAR', 'PENGECEKAN',
    'SEBELUMNYA', 'TERHUBUNG', 'TERPUTUS', 'MENUNGGU', 'BANTUAN',
    'BERIKUT', 'DIBAWAH', 'DIATAS', 'TERSEBUT', 'DENGAN', 'UNTUK',
    'ADALAH', 'YAITU', 'SUDAH', 'TELAH', 'SILAKAN', 'MOHON',
    'DITERUSKAN', 'MELALUI', 'DENPASAR', 'MATARAM', 'TABANAN',
    'GIANYAR', 'BADUNG', 'BULELENG', 'JEMBRANA', 'KLUNGKUNG',
    'BANGLI', 'KARANGASEM', 'SINGARAJA'
  ]);

  // 1. Prioritas Utama: Cari nomor tiket yang didahului kata kunci penanda tiket
  // Mendukung kode alfanumerik maupun kode huruf kapital murni (contoh: RPHJLQEZ, RPHJKWHA)
  const prefixRegex = /(?:id\s*tiket|nomor\s*tiket|no\.?\s*tiket|tiket\s*(?:pelaporan)?|nomor\s*pelaporan|no\.?\s*pelaporan|id\s*pelaporan|nomor\s*laporan|no\.?\s*laporan|id\s*laporan)\s*[:#]?\s*(?:dengan\s*(?:nomor|no)\s*[:#]?)?\s*([A-Za-z0-9]{6,12})\b/gi;
  for (const match of text.matchAll(prefixRegex)) {
    const raw = match[1];
    const candidate = raw.toUpperCase();
    const isAllUpperCode = raw === candidate && /^[A-Z]{6,12}$/.test(raw);
    if ((/\d/.test(candidate) || isAllUpperCode) && !blacklist.has(candidate)) {
      return { type: 'ticket', value: candidate };
    }
  }

  // 1b. Pola kedua: format 6-10 karakter KAPITAL penuh (punya angka, atau pola 8 huruf kapital khas R.../IN...)
  // Abaikan pesan konfirmasi data pelanggan ("Apakah sudah sesuai?") & nilai WiFi/Password/Email
  const isConfirmationPrompt =
    lower.includes('apakah sudah sesuai') ||
    lower.includes('sudah sesuai?') ||
    lower.includes('menyetujui perubahan') ||
    lower.includes('setuju dengan perubahan');

  if (!isConfirmationPrompt) {
    const sanitizedForCode = text.replace(
      /(?:nama\s*wifi|ssid|username|kata\s*sandi|password|sandi|email|e-mail|alamat)\s*(?:baru|terdaftar)?\s*[:=-]\s*[^\n]+/gi,
      ' '
    );
    const standaloneRegex = /\b([A-Z][A-Z0-9]{6,9})\b/g;
    for (const match of sanitizedForCode.matchAll(standaloneRegex)) {
      const candidate = match[1];
      const looksLikeIconnetTicketPrefix =
        candidate.length === 8 && /^(?:R|IN)[A-Z]{6,7}$/.test(candidate);
      if ((/\d/.test(candidate) || looksLikeIconnetTicketPrefix) && !blacklist.has(candidate)) {
        return { type: 'ticket', value: candidate };
      }
    }
  }

  // 2. Cek status tagihan / isolir pelanggan (hindari mencocokkan 'pada tagihan', info siklus tagihan umum, atau 'sudah melakukan pembayaran')
  const strippedForBilling = text
    .replace(/(?:tidak|bukan|sudah\s+tidak|telah\s+tidak)\s+(?:terisolir|diisolir|isolir)/gi, ' ')
    .replace(/(?:sudah|telah)\s+(?:melakukan|lakukan)\s+pembayaran/gi, ' ')
    .replace(/kendala\s+(?:pada\s+)?tagihan/gi, ' ')
    .replace(/jika\s+pembayaran\s+belum\s+dilakukan/gi, ' ')
    .replace(/siklus\s+tagihan[\s\S]{0,260}?(?:tanggal\s+6|akhir\s+bulan|setiap\s+bulan)/gi, ' ');

  const hasExplicitIsolationOrArrears =
    /\b(?:terisolir|diisolir|isolir)\b/i.test(strippedForBilling) ||
    /\b(?:belum\s+(?:melakukan\s+|ada\s+)?pembayaran|tagihan\s+(?:belum\s+(?:dibayar|terbayar|lunas)|tertunggak|menunggak)|masih\s+(?:ada\s+|memiliki\s+)?tunggakan|terdapat\s+tunggakan)\b/i.test(
      strippedForBilling
    ) ||
    /\b(?:ada|terdapat)\s+tagihan\s+(?:yang\s+)?(?:belum|tertunggak|menunggak)\b/i.test(strippedForBilling);

  const hasPaymentInstruction =
    ticketCategory !== 'fix_billing' &&
    /\b(?:menunggu\s+pembayaran|mohon\s+(?:segera\s+)?(?:melakukan|lakukan)\s+pembayaran|silakan\s+(?:melakukan|lakukan)\s+pembayaran|dibantu\s+(?:untuk\s+)?melakukan\s+pembayaran)\b/i.test(
      strippedForBilling
    );

  if (ticketCategory !== 'fix_billing' && (hasExplicitIsolationOrArrears || hasPaymentInstruction)) {
    return { type: 'billing', value: 'Belum Bayar / Tagihan Tertunggak' };
  }

  // 3. Cek hasil restart sistem / refresh port oleh CS ICONNET
  // Hati-hati: JANGAN cocokkan pertanyaan diagnostik CS ("Apakah sudah dibantu restart perangkat modem...")
  const isModemRestartQuestion =
    lower.includes('apakah sudah dibantu restart') ||
    lower.includes('apakah sudah dicoba restart') ||
    lower.includes('apakah sudah di restart') ||
    lower.includes('restart perangkat modem') ||
    lower.includes('melepas pasang adaptor') ||
    lower.includes('adaptor listrik');

  if (
    !isModemRestartQuestion &&
    (lower.includes('perbaikan melalui sistem') ||
      lower.includes('perbaikan sistem') ||
      lower.includes('restart dari sistem') ||
      lower.includes('kami bantu restart') ||
      lower.includes('restart sistem') ||
      lower.includes('refresh sistem') ||
      lower.includes('refresh jaringan') ||
      lower.includes('refresh port') ||
      lower.includes('5-10 menit') ||
      lower.includes('5 hingga 10 menit') ||
      lower.includes('menunggu 5') ||
      lower.includes('10 menit setelah itu bisa mencoba'))
  ) {
    return { type: 'restart', value: 'Perbaikan Sistem (Tunggu 5-10 Menit)' };
  }

  // 4. Cek gangguan massal / pemeliharaan jaringan
  if (lower.includes('gangguan massal') || lower.includes('pemeliharaan jaringan') || lower.includes('maintenance')) {
    return { type: 'mass_outage', value: 'Gangguan Massal di Area' };
  }

  // 4b. Cek perubahan data / ubah password / email / nomor / fix billing sudah selesai diproses CS
  // Abaikan baris/bubble konfirmasi ulang ("Apakah sudah sesuai?") agar tidak memblokir bubble berikutnya saat pesan digabung
  const lowerWithoutPrompts = String(text || '')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => {
      const l = line.toLowerCase();
      return (
        l &&
        !l.includes('apakah sudah sesuai') &&
        !/apakah\s+[^?\n]{0,40}sudah\s+sesuai/i.test(l) &&
        !l.includes('sudah sesuai?') &&
        !l.includes('menyetujui perubahan') &&
        !l.includes('setuju dengan perubahan') &&
        !l.includes('konfirmasi kembali') &&
        !l.includes('kami bantu konfirmasi')
      );
    })
    .join('\n')
    .toLowerCase();
  const lowerWithoutBillingCycle = lowerWithoutPrompts
    .replace(/siklus\s+tagihan[\s\S]{0,260}?(?:tanggal\s+6|akhir\s+bulan|setiap\s+bulan)/gi, ' ')
    .replace(/perubahan\s+pada\s+siklus\s+tagihan/gi, ' ');
  const isPeriodAlreadyMatched =
    lowerWithoutPrompts.length > 0 &&
    !lowerWithoutBillingCycle.includes('lakukan pembayaran terlebih dahulu') &&
    /(?:periode\s+(?:tagihan|penggunaan|pembayaran)|status\s+pembayaran|tagihan(?:nya)?|pembayaran(?:nya)?|billing(?:nya)?)\s+(?:saat\s+ini\s+|memang\s+|juga\s+)?(?:sudah|telah)\s+sesuai\b/i.test(
      lowerWithoutBillingCycle
    );
  const isFixBillingResolvedPhrase =
    lowerWithoutPrompts.length > 0 &&
    (/(?:periode\s+penggunaan|layanan\s+iconnet|jaringan\s+iconnet|status\s+pembayaran|tagihan(?:\s+yang\s+terbit)?)[\s\S]{0,120}(?:sudah|telah)\s+(?:kami\s+|bantu\s+|berhasil\s+)?(?:di\s*)?(?:sesuaikan|aktifkan|normalkan|perbarui|update|proses)/.test(
      lowerWithoutBillingCycle
    ) ||
      /(?:sudah|telah)\s+(?:kami\s+|bantu\s+)?(?:di\s*)?(?:sesuaikan|aktifkan|normalkan)[\s\S]{0,80}(?:periode\s+penggunaan|sampai\s+(?:dengan\s+)?akhir\s+bulan|keadaan\s+aktif|aktif\s+kembali)/.test(
        lowerWithoutBillingCycle
      ) ||
      /\b(?:saat\s+ini\s+)?dalam\s+keadaan\s+aktif\b/.test(lowerWithoutBillingCycle));

  const hasDataActionVerb =
    /(?:sudah|telah)\s+(?:kami\s+|bantu\s+|kami\s+bantu\s+|berhasil\s+)?(?:di\s*)?(?:ubah|perbarui|ganti|update|sesuaikan|proses|aktifkan|normalkan|lakukan\s+(?:perubahan|pergantian|penggantian|pembaruan|pengubahan)|pergantian|penggantian|perubahan|pembaruan)/.test(
      lowerWithoutBillingCycle
    ) ||
    /(?:perubahan|pergantian|penggantian)\s+(?:untuk\s+)?(?:nama\s*wifi|ssid|password|kata\s*sandi|email|e-mail|nomor|data)[\s\S]{0,60}?(?:sudah|telah|berhasil|selesai)/.test(
      lowerWithoutBillingCycle
    );
  const hasDataTargetNoun =
    /(?:password|kata\s*sandi|wifi|ssid|email|e-mail|nomor|no\.?\s*(?:hp|telp|wa|telepon)|data|billing|tagihan|layanan|jaringan)/.test(
      lowerWithoutBillingCycle
    );
  const hasPassiveDataVerb =
    /(?:password\s*(?:wifi)?|kata\s*sandi(?:\s*wifi)?|nama\s*wifi|ssid|email|nomor|data|perubahan|pergantian)\s+(?:sudah|telah)\s+(?:berhasil\s+)?(?:di\s*)?(?:ubah|perbarui|ganti|terubah|proses|lakukan|dilakukan|selesai)/.test(
      lowerWithoutBillingCycle
    );
  const hasWifiReconnectInstruction =
    ticketCategory === 'ubah_data' &&
    /(?:lupakan\s+jaringan|forget\s+network|sambungkan\s+(?:ulang|kembali)|menghubungkan\s+kembali)[\s\S]{0,120}?(?:nama\s*wifi|password|kata\s*sandi|ssid|baru)/.test(
      lowerWithoutBillingCycle
    );
  const isWifiOrPasswordChange =
    ticketCategory === 'ubah_data' &&
    /(?:password|kata\s*sandi|nama\s*wifi|ssid)/.test(lowerWithoutBillingCycle);

  if (
    lowerWithoutPrompts.length > 0 &&
    (isPeriodAlreadyMatched ||
      isFixBillingResolvedPhrase ||
      (ticketCategory !== 'fix_billing' &&
        ((hasDataActionVerb && hasDataTargetNoun) ||
          hasPassiveDataVerb ||
          hasWifiReconnectInstruction)))
  ) {
    return {
      type: 'data_updated',
      value: isPeriodAlreadyMatched
        ? 'Periode Tagihan Sudah Sesuai'
        : ticketCategory === 'fix_billing' || isFixBillingResolvedPhrase
        ? 'Fix Billing Selesai / Layanan Aktif'
        : isWifiOrPasswordChange
        ? 'Berhasil Ganti Password / WiFi'
        : 'Perubahan Data Selesai Diproses',
    };
  }

  // 4c. Cek penolakan eksplisit CS
  const hasExplicitRefusal =
    /(?:tidak|belum|tdk|blm|gak|gk)\s+(?:dapat|bisa)\s+(?:kami\s+|bantu\s+|kami\s+bantu\s+)?(?:tindak\s*lanjuti|diproses|proses|dibuatkan(?:\s*tiket)?|buatkan(?:\s*tiket)?|diajukan|diperpanjang|perpanjang|ubah|ganti|sesuaikan)/i.test(
      text
    ) ||
    /(?:permohonan|permintaan|pengajuan|perubahan|perpanjangan|tiket)\s+(?:tersebut\s+)?(?:tidak|belum)\s+(?:dapat|bisa)\s+(?:kami\s+)?(?:proses|tindak\s*lanjuti|buatkan|setujui|lakukan)/i.test(
      text
    );
  if (hasExplicitRefusal) {
    return { type: 'rejected', value: 'Tidak Dapat Ditindaklanjuti CS' };
  }

  // 5. Cek penutupan sepihak oleh CS
  if (
    lower.includes('chat akan kami akhiri') ||
    lower.includes('chat kami akan akhiri') ||
    lower.includes('percakapan kami akhiri') ||
    lower.includes('sesi kami akhiri') ||
    ((lower.includes('terima kasih telah menghubungi') ||
      lower.includes('terima kasih telah mengubungi')) &&
      (lower.includes('selamat pagi') || lower.includes('selamat siang') || lower.includes('selamat sore') || lower.includes('selamat malam')))
  ) {
    return { type: 'closed_by_cs', value: 'Sesi Diakhiri oleh CS ICONNET' };
  }

  return null;
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();

    let targetTicketId: string | null = null;
    try {
      const body = await request.json();
      targetTicketId = body?.ticketId || null;
    } catch {}

    // 1. Cari tiket: gunakan targetTicketId jika diberikan, atau cari tiket aktif
    let activeTicket = null;
    if (targetTicketId) {
      const { data: t } = await supabase
        .from('tickets')
        .select('*')
        .eq('id', targetTicketId)
        .maybeSingle();
      activeTicket = t;
    } else {
      const { data: t } = await supabase
        .from('tickets')
        .select('*')
        .in('status', ['in_conversation', 'needs_admin'])
        .maybeSingle();
      activeTicket = t;
    }

    if (!activeTicket) {
      return NextResponse.json({
        message: 'Tidak ada tiket aktif yang sedang menunggu balasan.',
      });
    }

    // 2. Periksa pesan masuk terbaru
    const { data: incomingMsgs } = await supabase
      .from('ticket_messages')
      .select('*')
      .eq('ticket_id', activeTicket.id)
      .eq('direction', 'in')
      .order('created_at', { ascending: false })
      .limit(10);

    const combinedIncoming = (incomingMsgs || [])
      .map((m) => m.body || '')
      .filter(Boolean)
      .reverse()
      .join('\n');

    const ticketCategory = detectTicketCategory(activeTicket.complaint);
    const outcome = extractTicketOutcome(combinedIncoming, ticketCategory);

    // 3. Jika outcome ditemukan dan berbeda dari yang tersimpan
    if (outcome && (!activeTicket.ticket_number || activeTicket.ticket_number !== outcome.value)) {
      const updateData: Record<string, unknown> = {
        ticket_number: outcome.value,
        updated_at: new Date().toISOString(),
      };

      if (outcome.type === 'ticket') {
        updateData.status = 'ticket_issued';
        updateData.ticket_issued_at = new Date().toISOString();
      } else {
        // Jika outcome adalah restart sistem, gangguan massal, tagihan, atau CS mengakhiri chat
        updateData.status = 'closed';
      }

      const { data: updatedTicket } = await supabase
        .from('tickets')
        .update(updateData)
        .eq('id', activeTicket.id)
        .select('id, customer_id, name, status, ticket_number')
        .maybeSingle();

      if (updatedTicket) {
        await notifyWaGroupTicketOutcome(supabase, updatedTicket).catch(() => null);
      }

      return NextResponse.json({
        success: true,
        ticket_number: outcome.value,
        message: `Output tiket berhasil dicatat: "${outcome.value}"`,
      });
    }

    return NextResponse.json({
      success: true,
      ticket_number: activeTicket.ticket_number || null,
      message: 'Pemeriksaan chat selesai. Menunggu balasan dari ICONNET.',
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error syncing chat';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
