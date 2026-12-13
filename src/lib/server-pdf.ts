import { jsPDF } from 'jspdf';
import type { Attendance, Attachment, Holiday } from '@/lib/supabase/types';
import type { DailyAttendanceRecapResult } from '@/lib/data/daily-attendance-recap';
import type { PdfAttendanceItem } from '@/lib/pdf';

export interface RecapPdfOptions {
  periodTitle: string; // e.g. "Mingguan (03 Nov 2026 - 09 Nov 2026)"
  periodType: 'mingguan' | 'bulanan';
  startDate: string;
  endDate: string;
  attendances: Attendance[];
  attachments: Attachment[];
  profiles: { id: string; full_name?: string | null; email?: string | null }[];
  holidays: Holiday[];
}

export function generateServerRecapPdf(options: RecapPdfOptions): Buffer {
  const { periodTitle, startDate, endDate, attendances, attachments, profiles, holidays } = options;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const PAGE_WIDTH = 210;
  const PAGE_HEIGHT = 297;
  const MARGIN = 14;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2; // 182 mm

  const holidaySet = new Set(holidays.map((h) => h.holiday_date));
  const profileMap = new Map<string, string>();
  for (const p of profiles) {
    profileMap.set(p.id, p.full_name?.trim() || p.email || 'Petugas');
  }

  // Group attachments by attendance_id
  const attachMap = new Map<string, Attachment[]>();
  for (const att of attachments) {
    if (!attachMap.has(att.attendance_id)) {
      attachMap.set(att.attendance_id, []);
    }
    attachMap.get(att.attendance_id)!.push(att);
  }

  // Hitung statistik per petugas
  interface OfficerStat {
    id: string;
    name: string;
    weekdayShifts: number;
    holidayShifts: number;
    totalShifts: number;
  }

  const officerStatsMap = new Map<string, OfficerStat>();
  for (const p of profiles) {
    officerStatsMap.set(p.id, {
      id: p.id,
      name: p.full_name?.trim() || p.email || 'Petugas',
      weekdayShifts: 0,
      holidayShifts: 0,
      totalShifts: 0,
    });
  }

  const totalScheduled = attendances.length;
  let totalLengkap = 0;
  let totalSebagian = 0;

  for (const a of attendances) {
    const attList = attachMap.get(a.id) ?? [];
    const hasMulai = attList.some((att) => att.kind === 'mulai');
    const hasSelesai = attList.some((att) => att.kind === 'selesai');
    const hasAktivitas = attList.filter((att) => att.kind === 'aktivitas').length >= 2;

    const isLengkap = hasMulai && hasSelesai && hasAktivitas;
    const isSebagian = !isLengkap && (hasMulai || hasSelesai || attList.length > 0 || (a.note && a.note.trim().length > 0));

    if (isLengkap) totalLengkap++;
    else if (isSebagian) totalSebagian++;

    // Tentukan petugas pengisi sebenarnya
    const actualOfficerId = attList.length > 0
      ? (attList.find((att) => att.user_id)?.user_id || a.user_id)
      : (isSebagian ? a.user_id : null);

    if (actualOfficerId && (isLengkap || isSebagian)) {
      if (!officerStatsMap.has(actualOfficerId)) {
        officerStatsMap.set(actualOfficerId, {
          id: actualOfficerId,
          name: profileMap.get(actualOfficerId) || 'Petugas',
          weekdayShifts: 0,
          holidayShifts: 0,
          totalShifts: 0,
        });
      }
      const stat = officerStatsMap.get(actualOfficerId)!;
      stat.totalShifts++;
      if (holidaySet.has(a.work_date)) {
        stat.holidayShifts++;
      } else {
        stat.weekdayShifts++;
      }
    }
  }

  const sortedOfficerStats = Array.from(officerStatsMap.values())
    .sort((a, b) => b.totalShifts - a.totalShifts || a.name.localeCompare(b.name));

  // ===================== DRAW HEADER KOP =====================
  function drawKopHeader(yStart: number) {
    // Brand Top Bar
    doc.setFillColor(0, 59, 112); // Biru ICONNET
    doc.rect(MARGIN, yStart, CONTENT_WIDTH, 2.5, 'F');

    // Title
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42); // slate-900
    doc.text('PT INDONESIA COMNETS PLUS (PLN ICON PLUS)', MARGIN, yStart + 8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105); // slate-600
    doc.text('SBU Regional Bali & Nusa Tenggara • Kantor Perwakilan Denpasar', MARGIN, yStart + 13);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(0, 59, 112);
    doc.text('LAPORAN REKAPITULASI PIKET & KEHADIRAN', MARGIN, yStart + 21);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Periode: ${periodTitle} (${startDate} s/d ${endDate})`, MARGIN, yStart + 26);

    // Separator line
    doc.setDrawColor(226, 232, 240); // slate-200
    doc.setLineWidth(0.5);
    doc.line(MARGIN, yStart + 29, MARGIN + CONTENT_WIDTH, yStart + 29);

    return yStart + 34;
  }

  let curY = drawKopHeader(MARGIN);

  // ===================== SUMMARY STATS CARDS =====================
  const cardW = (CONTENT_WIDTH - 9) / 4;
  const cardH = 16;
  const cards = [
    { label: 'Total Shift', val: `${totalScheduled}`, color: [30, 41, 59] },
    { label: 'Shift Lengkap', val: `${totalLengkap}`, color: [16, 185, 129] },
    { label: 'Shift Sebagian', val: `${totalSebagian}`, color: [245, 158, 11] },
    { label: 'Total Foto Bukti', val: `${attachments.length}`, color: [59, 130, 246] },
  ];

  cards.forEach((c, idx) => {
    const cx = MARGIN + idx * (cardW + 3);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(cx, curY, cardW, cardH, 2, 2, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(c.label, cx + cardW / 2, curY + 5, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(c.color[0], c.color[1], c.color[2]);
    doc.text(c.val, cx + cardW / 2, curY + 12, { align: 'center' });
  });

  curY += cardH + 7;

  // ===================== TABEL 1: REKAP PETUGAS =====================
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('I. Rekapitulasi Jumlah Piket per Petugas', MARGIN, curY);
  curY += 3.5;

  // Table header
  const thY = curY;
  doc.setFillColor(241, 245, 249); // slate-100
  doc.rect(MARGIN, thY, CONTENT_WIDTH, 6, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text('No', MARGIN + 4, thY + 4.2);
  doc.text('Nama Petugas', MARGIN + 18, thY + 4.2);
  doc.text('Hari Biasa', MARGIN + 95, thY + 4.2, { align: 'center' });
  doc.text('Hari Libur', MARGIN + 125, thY + 4.2, { align: 'center' });
  doc.text('Total Piket', MARGIN + 158, thY + 4.2, { align: 'center' });
  curY += 6;

  // Table rows
  sortedOfficerStats.forEach((stat, idx) => {
    // Check if new page needed
    if (curY > PAGE_HEIGHT - 25) {
      doc.addPage();
      curY = drawKopHeader(MARGIN);
    }

    const rowH = 5.5;
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(MARGIN, curY, CONTENT_WIDTH, rowH, 'F');
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);

    doc.text(`${idx + 1}`, MARGIN + 4, curY + 3.8);
    doc.text(stat.name, MARGIN + 18, curY + 3.8);
    doc.text(`${stat.weekdayShifts}`, MARGIN + 95, curY + 3.8, { align: 'center' });
    doc.text(`${stat.holidayShifts}`, MARGIN + 125, curY + 3.8, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(stat.totalShifts > 0 ? 16 : 100, stat.totalShifts > 0 ? 185 : 116, stat.totalShifts > 0 ? 129 : 139);
    doc.text(`${stat.totalShifts}`, MARGIN + 158, curY + 3.8, { align: 'center' });

    curY += rowH;
  });

  curY += 6;

  // ===================== TABEL 2: LOG RINCIAN ABSENSI =====================
  if (curY > PAGE_HEIGHT - 40) {
    doc.addPage();
    curY = drawKopHeader(MARGIN);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('II. Rincian Pelaksanaan Shift & Bukti Foto', MARGIN, curY);
  curY += 3.5;

  // Table header
  const th2Y = curY;
  doc.setFillColor(241, 245, 249);
  doc.rect(MARGIN, th2Y, CONTENT_WIDTH, 6, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Tanggal', MARGIN + 4, th2Y + 4.2);
  doc.text('Shift', MARGIN + 30, th2Y + 4.2);
  doc.text('Posisi', MARGIN + 52, th2Y + 4.2);
  doc.text('Petugas Pengisi', MARGIN + 85, th2Y + 4.2);
  doc.text('Bukti Foto', MARGIN + 140, th2Y + 4.2);
  doc.text('Status', MARGIN + 168, th2Y + 4.2);
  curY += 6;

  attendances.forEach((a, idx) => {
    if (curY > PAGE_HEIGHT - 20) {
      doc.addPage();
      curY = drawKopHeader(MARGIN);
    }

    const attList = attachMap.get(a.id) ?? [];
    const hasMulai = attList.some((att) => att.kind === 'mulai');
    const hasSelesai = attList.some((att) => att.kind === 'selesai');
    const hasAktivitas = attList.filter((att) => att.kind === 'aktivitas').length >= 2;

    const isLengkap = hasMulai && hasSelesai && hasAktivitas;
    const isSebagian = !isLengkap && (hasMulai || hasSelesai || attList.length > 0 || (a.note && a.note.trim().length > 0));

    const statusText = isLengkap ? 'Lengkap' : isSebagian ? 'Sebagian' : 'Kosong';

    const actualOfficerId = attList.length > 0
      ? (attList.find((att) => att.user_id)?.user_id || a.user_id)
      : (isSebagian ? a.user_id : null);
    const officerName = actualOfficerId ? (profileMap.get(actualOfficerId) || 'Petugas') : '- Belum diisi -';

    const rowH = 5.2;
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(MARGIN, curY, CONTENT_WIDTH, rowH, 'F');
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(51, 65, 85);

    doc.text(a.work_date, MARGIN + 4, curY + 3.6);
    doc.text(a.shift_type.toUpperCase(), MARGIN + 30, curY + 3.6);
    doc.text(a.job_type ? a.job_type.toUpperCase() : 'MARKETER', MARGIN + 52, curY + 3.6);
    doc.text(officerName.length > 24 ? `${officerName.slice(0, 23)}..` : officerName, MARGIN + 85, curY + 3.6);
    doc.text(`${attList.length} Foto`, MARGIN + 140, curY + 3.6);

    doc.setFont('helvetica', 'bold');
    if (statusText === 'Lengkap') {
      doc.setTextColor(16, 185, 129);
    } else if (statusText === 'Sebagian') {
      doc.setTextColor(245, 158, 11);
    } else {
      doc.setTextColor(148, 163, 184);
    }
    doc.text(statusText, MARGIN + 168, curY + 3.6);

    curY += rowH;
  });

  // ===================== FOOTER ON ALL PAGES =====================
  const totalPages = doc.getNumberOfPages();
  const printTimeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' });

  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184); // slate-400

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(MARGIN, PAGE_HEIGHT - 10, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 10);

    doc.text(
      `Dicetak Otomatis Sistem Absensi Piket ICONNET • ${printTimeStr} WITA`,
      MARGIN,
      PAGE_HEIGHT - 6.5
    );
    doc.text(`Halaman ${i} dari ${totalPages}`, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 6.5, { align: 'right' });
  }

  const arrayBuf = doc.output('arraybuffer');
  return Buffer.from(arrayBuf);
}

export function generateDailyAttendancePdf(options: {
  workDate: string;
  dateFormatted: string;
  recap: DailyAttendanceRecapResult;
}): Buffer {
  const { workDate, dateFormatted, recap } = options;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const PAGE_WIDTH = 210;
  const PAGE_HEIGHT = 297;
  const MARGIN = 14;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

  function drawHeader(yStart: number) {
    doc.setFillColor(0, 59, 112);
    doc.rect(MARGIN, yStart, CONTENT_WIDTH, 2.5, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('PT INDONESIA COMNETS PLUS (PLN ICON PLUS)', MARGIN, yStart + 8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('SBU Regional Bali & Nusa Tenggara • Absensi Harian Anak Magang', MARGIN, yStart + 13);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(0, 59, 112);
    doc.text('LAPORAN REKAPITULASI ABSENSI HARIAN', MARGIN, yStart + 21);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Tanggal Laporan: ${dateFormatted} (${workDate})`, MARGIN, yStart + 26);

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(MARGIN, yStart + 29, MARGIN + CONTENT_WIDTH, yStart + 29);

    return yStart + 34;
  }

  let curY = drawHeader(MARGIN);

  // Summary cards (3 columns)
  const cardW = (CONTENT_WIDTH - 6) / 3;
  const cardH = 15;
  const summaryCards = [
    { label: 'Total Anak Magang', val: `${recap.totalInterns} orang`, color: [29, 78, 216] },
    { label: `Hadir (${recap.persentaseHadir}%)`, val: `${recap.totalHadir} orang`, color: [21, 128, 61] },
    { label: 'Tidak Hadir', val: `${recap.totalTidakHadir} orang`, color: [190, 18, 60] },
  ];

  summaryCards.forEach((c, idx) => {
    const cx = MARGIN + idx * (cardW + 3);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(cx, curY, cardW, cardH, 2, 2, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(c.label, cx + 3.5, curY + 5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(c.color[0], c.color[1], c.color[2]);
    doc.text(c.val, cx + 3.5, curY + 11.8);
  });

  curY += cardH + 8;

  const hadirList = recap.records.filter((r) => r.isHadir);
  const tidakHadirList = recap.records.filter((r) => !r.isHadir);

  // Table 1: Hadir
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(21, 128, 61);
  doc.text(`1. DAFTAR HADIR (${hadirList.length})`, MARGIN, curY);
  curY += 4;

  const drawHadirHeader = (y: number) => {
    doc.setFillColor(240, 253, 244);
    doc.rect(MARGIN, y, CONTENT_WIDTH, 6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(22, 101, 52);
    doc.text('No', MARGIN + 3, y + 4.2);
    doc.text('Nama Anak Magang', MARGIN + 14, y + 4.2);
    doc.text('Metode', MARGIN + 100, y + 4.2);
    doc.text('Jam Masuk', MARGIN + 150, y + 4.2);
    return y + 6;
  };

  curY = drawHadirHeader(curY);

  if (hadirList.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text('Belum ada anak magang yang hadir pada tanggal ini.', MARGIN + 4, curY + 5);
    curY += 9;
  } else {
    hadirList.forEach((rec, idx) => {
      if (curY > PAGE_HEIGHT - 22) {
        doc.addPage();
        curY = drawHeader(MARGIN);
        curY = drawHadirHeader(curY);
      }
      const rowH = 5.5;
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(MARGIN, curY, CONTENT_WIDTH, rowH, 'F');
      }
      const nameStr = rec.user.full_name || '-';
      const methodStr = rec.methodLabel || 'Absen Foto';
      const timeStr = rec.attendanceTime
        ? rec.attendanceTime.includes('WITA')
          ? rec.attendanceTime
          : `${rec.attendanceTime} WITA`
        : '-';

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);
      doc.text(`${idx + 1}`, MARGIN + 3, curY + 3.8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(nameStr.length > 42 ? `${nameStr.slice(0, 41)}..` : nameStr, MARGIN + 14, curY + 3.8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(methodStr.length > 26 ? `${methodStr.slice(0, 25)}..` : methodStr, MARGIN + 100, curY + 3.8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(21, 128, 61);
      doc.text(timeStr, MARGIN + 150, curY + 3.8);
      curY += rowH;
    });
  }

  curY += 7;
  if (curY > PAGE_HEIGHT - 30) {
    doc.addPage();
    curY = drawHeader(MARGIN);
  }

  // Table 2: Tidak Hadir
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(190, 18, 60);
  doc.text(`2. TIDAK HADIR / BELUM ABSEN (${tidakHadirList.length})`, MARGIN, curY);
  curY += 4;

  const drawAbsenHeader = (y: number) => {
    doc.setFillColor(255, 241, 242);
    doc.rect(MARGIN, y, CONTENT_WIDTH, 6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(159, 18, 57);
    doc.text('No', MARGIN + 3, y + 4.2);
    doc.text('Nama Anak Magang', MARGIN + 14, y + 4.2);
    doc.text('Status', MARGIN + 145, y + 4.2);
    return y + 6;
  };

  curY = drawAbsenHeader(curY);

  if (tidakHadirList.length === 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(21, 128, 61);
    doc.text('Seluruh anak magang hadir lengkap hari ini (100%).', MARGIN + 4, curY + 5);
    curY += 9;
  } else {
    tidakHadirList.forEach((rec, idx) => {
      if (curY > PAGE_HEIGHT - 22) {
        doc.addPage();
        curY = drawHeader(MARGIN);
        curY = drawAbsenHeader(curY);
      }
      const rowH = 5.5;
      if (idx % 2 === 1) {
        doc.setFillColor(255, 247, 247);
        doc.rect(MARGIN, curY, CONTENT_WIDTH, rowH, 'F');
      }
      const nameStr = rec.user.full_name || '-';

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(127, 29, 29);
      doc.text(`${idx + 1}`, MARGIN + 3, curY + 3.8);
      doc.setFont('helvetica', 'bold');
      doc.text(nameStr.length > 55 ? `${nameStr.slice(0, 54)}..` : nameStr, MARGIN + 14, curY + 3.8);
      doc.text('Belum Absen', MARGIN + 145, curY + 3.8);
      curY += rowH;
    });
  }

  // Footer
  const totalPages = doc.getNumberOfPages();
  const printTimeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' });
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(MARGIN, PAGE_HEIGHT - 10, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 10);
    doc.text(`Dicetak Otomatis Sistem Absensi ICONNET • ${printTimeStr} WITA`, MARGIN, PAGE_HEIGHT - 6.5);
    doc.text(`Halaman ${i} dari ${totalPages}`, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 6.5, { align: 'right' });
  }

  return Buffer.from(doc.output('arraybuffer'));
}

async function fetchJpegImageForPdf(url: string): Promise<{ bytes: Uint8Array; format: 'JPEG' | 'PNG' } | null> {
  if (!url) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const arr = await res.arrayBuffer();
    if (arr.byteLength === 0) return null;
    const bytes = new Uint8Array(arr);
    // Deteksi signature PNG (89 50 4E 47) atau JPEG (FF D8)
    const isPng =
      contentType.includes('png') ||
      (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47);
    const isJpeg =
      contentType.includes('jpeg') ||
      contentType.includes('jpg') ||
      (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8);

    if (!isPng && !isJpeg) return null;
    return { bytes, format: isPng ? 'PNG' : 'JPEG' };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchImagesInBatches<T extends { url: string }>(
  items: T[],
  batchSize = 4
): Promise<Map<string, { bytes: Uint8Array; format: 'JPEG' | 'PNG' } | null>> {
  const map = new Map<string, { bytes: Uint8Array; format: 'JPEG' | 'PNG' } | null>();
  const uniqueUrls = Array.from(new Set(items.map((i) => i.url).filter(Boolean)));
  for (let i = 0; i < uniqueUrls.length; i += batchSize) {
    const slice = uniqueUrls.slice(i, i + batchSize);
    const fetched = await Promise.all(slice.map((u) => fetchJpegImageForPdf(u)));
    slice.forEach((u, idx) => {
      map.set(u, fetched[idx]);
    });
  }
  return map;
}

/**
 * Generator PDF server-side untuk Backup Foto Absen Harian ke Google Drive
 */
export async function generateDailyPhotoBackupPdf(options: {
  workDate: string;
  dateFormatted: string;
  recap: DailyAttendanceRecapResult;
}): Promise<Buffer> {
  const { workDate, dateFormatted, recap } = options;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const PAGE_WIDTH = 210;
  const PAGE_HEIGHT = 297;
  const MARGIN = 14;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

  function drawHeader(yStart: number) {
    doc.setFillColor(0, 59, 112);
    doc.rect(MARGIN, yStart, CONTENT_WIDTH, 2.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('PT INDONESIA COMNETS PLUS (PLN ICON PLUS)', MARGIN, yStart + 8);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('Backup Foto & Rekapan Absensi Harian Anak Magang', MARGIN, yStart + 13);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(0, 59, 112);
    doc.text('DOKUMENTASI FOTO ABSEN HARIAN', MARGIN, yStart + 21);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Tanggal: ${dateFormatted} (${workDate})`, MARGIN, yStart + 26);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(MARGIN, yStart + 29, MARGIN + CONTENT_WIDTH, yStart + 29);
    return yStart + 34;
  }

  let curY = drawHeader(MARGIN);

  // Summary bar
  const cardW = (CONTENT_WIDTH - 6) / 3;
  const cardH = 14;
  const cards = [
    { label: 'Total Magang', val: `${recap.totalInterns} orang`, color: [29, 78, 216] },
    { label: `Hadir (${recap.persentaseHadir}%)`, val: `${recap.totalHadir} orang`, color: [21, 128, 61] },
    { label: 'Tidak Hadir', val: `${recap.totalTidakHadir} orang`, color: [190, 18, 60] },
  ];
  cards.forEach((c, idx) => {
    const cx = MARGIN + idx * (cardW + 3);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(cx, curY, cardW, cardH, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(c.label, cx + 3.5, curY + 4.8);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(c.color[0], c.color[1], c.color[2]);
    doc.text(c.val, cx + 3.5, curY + 11.2);
  });
  curY += cardH + 7;

  const hadirList = recap.records.filter((r) => r.isHadir);
  const tidakHadirList = recap.records.filter((r) => !r.isHadir);

  // Daftar ringkas hadir & tidak hadir
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(21, 128, 61);
  doc.text(`Daftar Hadir (${hadirList.length})`, MARGIN, curY);
  curY += 4.5;

  hadirList.forEach((rec, idx) => {
    if (curY > PAGE_HEIGHT - 20) {
      doc.addPage();
      curY = drawHeader(MARGIN);
    }
    const timeStr = rec.attendanceTime
      ? rec.attendanceTime.includes('WITA')
        ? rec.attendanceTime
        : `${rec.attendanceTime} WITA`
      : '-';
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);
    doc.text(
      `${idx + 1}. ${rec.user.full_name || '-'}  •  ${timeStr}  (${rec.methodLabel || 'Absen Foto'})`,
      MARGIN + 2,
      curY
    );
    curY += 4.2;
  });

  if (tidakHadirList.length > 0) {
    curY += 3;
    if (curY > PAGE_HEIGHT - 25) {
      doc.addPage();
      curY = drawHeader(MARGIN);
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(190, 18, 60);
    doc.text(`Belum / Tidak Hadir (${tidakHadirList.length})`, MARGIN, curY);
    curY += 4.5;
    tidakHadirList.forEach((rec, idx) => {
      if (curY > PAGE_HEIGHT - 20) {
        doc.addPage();
        curY = drawHeader(MARGIN);
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(127, 29, 29);
      doc.text(`${idx + 1}. ${rec.user.full_name || '-'}`, MARGIN + 2, curY);
      curY += 4.2;
    });
  }

  // Ambil foto bukti unik untuk yang hadir & punya photoUrl
  const photoRecords = hadirList.filter((r) => Boolean(r.photoUrl));
  if (photoRecords.length > 0) {
    const imgMap = await fetchImagesInBatches(
      photoRecords.map((r) => ({ url: r.photoUrl! })),
      4
    );

    curY += 6;
    if (curY > PAGE_HEIGHT - 85) {
      doc.addPage();
      curY = drawHeader(MARGIN);
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(0, 59, 112);
    doc.text(`Lampiran Foto Bukti Kehadiran (${photoRecords.length} foto)`, MARGIN, curY);
    curY += 5;

    const colGap = 6;
    const colW = (CONTENT_WIDTH - colGap) / 2;
    const imgH = 56;
    const boxH = imgH + 14;

    for (let i = 0; i < photoRecords.length; i += 2) {
      if (curY + boxH > PAGE_HEIGHT - 16) {
        doc.addPage();
        curY = drawHeader(MARGIN);
      }

      for (let col = 0; col < 2; col++) {
        const rec = photoRecords[i + col];
        if (!rec) continue;

        const bx = MARGIN + col * (colW + colGap);
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(bx, curY, colW, boxH, 2, 2, 'FD');

        const loaded = rec.photoUrl ? imgMap.get(rec.photoUrl) : null;
        if (loaded) {
          try {
            doc.addImage(loaded.bytes, loaded.format, bx + 2, curY + 2, colW - 4, imgH);
          } catch {
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(7.5);
            doc.setTextColor(148, 163, 184);
            doc.text('Foto tidak dapat dirender', bx + colW / 2, curY + imgH / 2, { align: 'center' });
          }
        } else {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(7.5);
          doc.setTextColor(148, 163, 184);
          doc.text('Foto tidak tersedia / bukan JPEG/PNG', bx + colW / 2, curY + imgH / 2, { align: 'center' });
        }

        const timeStr = rec.attendanceTime
          ? rec.attendanceTime.includes('WITA')
            ? rec.attendanceTime
            : `${rec.attendanceTime} WITA`
          : '-';
        const capName = (rec.user.full_name || 'Magang').slice(0, 32);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(15, 23, 42);
        doc.text(capName, bx + 3, curY + imgH + 6.5);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.8);
        doc.setTextColor(71, 85, 105);
        doc.text(`${timeStr} • ${rec.methodLabel || 'Absen Foto'}`, bx + 3, curY + imgH + 11);
      }

      curY += boxH + 5;
    }
  }

  const totalPages = doc.getNumberOfPages();
  const printTimeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' });
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(MARGIN, PAGE_HEIGHT - 10, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 10);
    doc.text(`Backup Foto Absen Harian ICONNET • ${printTimeStr} WITA`, MARGIN, PAGE_HEIGHT - 6.5);
    doc.text(`Halaman ${i} dari ${totalPages}`, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 6.5, { align: 'right' });
  }

  return Buffer.from(doc.output('arraybuffer'));
}

/**
 * Generator PDF server-side untuk Backup Foto Absen Piket ke Google Drive (dipakai cron mingguan / backup manual)
 */
export async function generatePiketPhotoBackupPdf(options: {
  periodTitle: string;
  startDate: string;
  endDate: string;
  items: PdfAttendanceItem[];
}): Promise<Buffer> {
  const { periodTitle, startDate, endDate, items } = options;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const PAGE_WIDTH = 210;
  const PAGE_HEIGHT = 297;
  const MARGIN = 14;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

  function drawHeader(yStart: number) {
    doc.setFillColor(0, 59, 112);
    doc.rect(MARGIN, yStart, CONTENT_WIDTH, 2.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('PT INDONESIA COMNETS PLUS (PLN ICON PLUS)', MARGIN, yStart + 8);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text('Arsip Dokumentasi Foto Absensi Piket ICONNET', MARGIN, yStart + 13);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(0, 59, 112);
    doc.text('BACKUP FOTO BUKTI PIKET', MARGIN, yStart + 20.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`${periodTitle} (${startDate} s/d ${endDate})`, MARGIN, yStart + 25.5);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.5);
    doc.line(MARGIN, yStart + 28.5, MARGIN + CONTENT_WIDTH, yStart + 28.5);
    return yStart + 33.5;
  }

  // Kumpulkan semua URL foto piket untuk batch download
  const allUrls: Array<{ url: string }> = [];
  for (const item of items) {
    if (item.mulaiUrl) allUrls.push({ url: item.mulaiUrl });
    if (item.selesaiUrl) allUrls.push({ url: item.selesaiUrl });
    for (const u of item.aktivitasUrls || []) allUrls.push({ url: u });
    for (const u of item.ticketUrls || []) allUrls.push({ url: u });
  }
  const imgMap = await fetchImagesInBatches(allUrls, 4);

  let curY = drawHeader(MARGIN);

  if (items.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Tidak ada dokumentasi foto piket pada rentang tanggal ini.', MARGIN, curY + 6);
  } else {
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      if (idx > 0 && curY > PAGE_HEIGHT - 85) {
        doc.addPage();
        curY = drawHeader(MARGIN);
      }

      const jobText = (item.job_type || 'marketer').toUpperCase();
      const shiftText = item.shift_type === 'pagi' ? 'Shift 1 (Pagi)' : 'Shift 2 (Malam)';
      doc.setFillColor(239, 246, 255);
      doc.setDrawColor(191, 219, 254);
      doc.roundedRect(MARGIN, curY, CONTENT_WIDTH, 11, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(30, 64, 175);
      doc.text(
        `${item.work_date} • ${shiftText} • ${jobText} — ${item.author_name || 'Petugas'}`,
        MARGIN + 3,
        curY + 6.8
      );
      curY += 14;

      if (item.note && item.note.trim()) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(71, 85, 105);
        const noteLine = `Catatan: ${item.note.trim().slice(0, 110)}`;
        doc.text(noteLine, MARGIN, curY);
        curY += 5;
      }

      const photos: Array<{ label: string; url: string }> = [];
      if (item.mulaiUrl) photos.push({ label: 'Mulai Kerja', url: item.mulaiUrl });
      if (item.selesaiUrl) photos.push({ label: 'Selesai Kerja', url: item.selesaiUrl });
      (item.aktivitasUrls || []).forEach((u, aIdx) =>
        photos.push({ label: `Aktivitas #${aIdx + 1}`, url: u })
      );
      (item.ticketUrls || []).forEach((u, tIdx) =>
        photos.push({ label: `Tiket #${tIdx + 1}`, url: u })
      );

      const colGap = 5;
      const colW = (CONTENT_WIDTH - colGap) / 2;
      const imgH = 48;
      const boxH = imgH + 8;

      for (let p = 0; p < photos.length; p += 2) {
        if (curY + boxH > PAGE_HEIGHT - 16) {
          doc.addPage();
          curY = drawHeader(MARGIN);
        }
        for (let c = 0; c < 2; c++) {
          const ph = photos[p + c];
          if (!ph) continue;
          const bx = MARGIN + c * (colW + colGap);
          doc.setFillColor(248, 250, 252);
          doc.setDrawColor(226, 232, 240);
          doc.roundedRect(bx, curY, colW, boxH, 1.5, 1.5, 'FD');

          const loaded = imgMap.get(ph.url);
          if (loaded) {
            try {
              doc.addImage(loaded.bytes, loaded.format, bx + 1.5, curY + 1.5, colW - 3, imgH);
            } catch {
              doc.setFont('helvetica', 'italic');
              doc.setFontSize(7);
              doc.setTextColor(148, 163, 184);
              doc.text('Gagal render foto', bx + colW / 2, curY + imgH / 2, { align: 'center' });
            }
          } else {
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(7);
            doc.setTextColor(148, 163, 184);
            doc.text('Foto tidak tersedia', bx + colW / 2, curY + imgH / 2, { align: 'center' });
          }

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7);
          doc.setTextColor(51, 65, 85);
          doc.text(ph.label, bx + 2.5, curY + imgH + 5.5);
        }
        curY += boxH + 4;
      }

      curY += 4;
    }
  }

  const totalPages = doc.getNumberOfPages();
  const printTimeStr = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' });
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(MARGIN, PAGE_HEIGHT - 10, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 10);
    doc.text(`Backup Foto Piket ICONNET • ${printTimeStr} WITA`, MARGIN, PAGE_HEIGHT - 6.5);
    doc.text(`Halaman ${i} dari ${totalPages}`, MARGIN + CONTENT_WIDTH, PAGE_HEIGHT - 6.5, { align: 'right' });
  }

  return Buffer.from(doc.output('arraybuffer'));
}

