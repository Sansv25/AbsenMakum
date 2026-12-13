'use client';

import { jsPDF } from 'jspdf';
import type { DailyAttendanceRecapResult } from '@/lib/data/daily-attendance-recap';

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Gagal membaca file PDF menjadi base64.'));
    reader.readAsDataURL(blob);
  });
}

async function fetchImageAsJpegDataUrl(url: string): Promise<{ dataUrl: string; w: number; h: number } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = objUrl;
      });
      const maxDim = 900;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, w, h);
      return { dataUrl: canvas.toDataURL('image/jpeg', 0.78), w, h };
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  } catch {
    return null;
  }
}

export async function buildDailyPhotoPdfBlob(options: {
  workDate: string;
  dateFormatted: string;
  recap: DailyAttendanceRecapResult;
}): Promise<{ blob: Blob; filename: string }> {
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

  // Summary cards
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

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(21, 128, 61);
  doc.text(`1. Daftar Hadir (${hadirList.length})`, MARGIN, curY);
  curY += 4.5;

  if (hadirList.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text('Belum ada anak magang yang tercatat hadir pada tanggal ini.', MARGIN + 2, curY);
    curY += 5;
  } else {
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
  }

  if (tidakHadirList.length > 0) {
    curY += 3;
    if (curY > PAGE_HEIGHT - 25) {
      doc.addPage();
      curY = drawHeader(MARGIN);
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(190, 18, 60);
    doc.text(`2. Belum / Tidak Hadir (${tidakHadirList.length})`, MARGIN, curY);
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

  // Lampiran foto bukti
  const photoRecords = hadirList.filter((r) => Boolean(r.photoUrl));
  if (photoRecords.length > 0) {
    const loadedPhotos = await Promise.all(
      photoRecords.map(async (r) => ({
        rec: r,
        img: r.photoUrl ? await fetchImageAsJpegDataUrl(r.photoUrl) : null,
      }))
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

    for (let i = 0; i < loadedPhotos.length; i += 2) {
      if (curY + boxH > PAGE_HEIGHT - 16) {
        doc.addPage();
        curY = drawHeader(MARGIN);
      }

      for (let col = 0; col < 2; col++) {
        const entry = loadedPhotos[i + col];
        if (!entry) continue;
        const { rec, img } = entry;

        const bx = MARGIN + col * (colW + colGap);
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(bx, curY, colW, boxH, 2, 2, 'FD');

        if (img) {
          const maxW = colW - 4;
          const aspect = img.w / img.h;
          let drawW = maxW;
          let drawH = drawW / aspect;
          if (drawH > imgH) {
            drawH = imgH;
            drawW = drawH * aspect;
          }
          const ix = bx + (colW - drawW) / 2;
          const iy = curY + 2 + (imgH - drawH) / 2;
          doc.addImage(img.dataUrl, 'JPEG', ix, iy, drawW, drawH);
        } else {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(7.5);
          doc.setTextColor(148, 163, 184);
          doc.text('Foto tidak dapat dimuat', bx + colW / 2, curY + imgH / 2, { align: 'center' });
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

  return {
    blob: doc.output('blob'),
    filename: `Backup_Foto_Absen_Harian_${workDate}.pdf`,
  };
}
