import { NextRequest, NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { getCurrentUserProfile } from '@/lib/data/profile';
import {
  buildScheduleColumns,
  formatMonthTitleID,
  getShiftMeta,
  type MonthlyScheduleData,
  type ScheduleDayColumn,
} from '@/lib/schedule/types';

function styleHeaderCell(cell: ExcelJS.Cell, bgHex: string, fontHex = 'FFFFFF', bold = true) {
  cell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: `FF${bgHex}` },
  };
  cell.font = {
    bold,
    size: 10,
    color: { argb: `FF${fontHex}` },
  };
  cell.alignment = { horizontal: 'center', vertical: 'middle' };
  cell.border = {
    top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  };
}

function addSectionTable(
  ws: ExcelJS.Worksheet,
  startRow: number,
  sectionTitle: string,
  cols: ScheduleDayColumn[],
  rows: MonthlyScheduleData['magangRows'],
  yearMonth: string,
  mode: 'magang' | 'freelance'
): number {
  let r = startRow;
  const totalSummaryCols = 3;
  const lastColIdx = 3 + cols.length + totalSummaryCols;

  // Banner judul section
  ws.mergeCells(r, 1, r, lastColIdx);
  const bannerCell = ws.getCell(r, 1);
  bannerCell.value = sectionTitle;
  styleHeaderCell(bannerCell, '1E293B', 'FFFFFF', true);
  bannerCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  ws.getRow(r).height = 24;
  r++;

  // Header baris 1 (No, Nama, Wilayah/Fungsi + Prev Month + Current Month + Summary headers)
  const hRow1 = r;
  const hRow2 = r + 1;
  const hRow3 = r + 2;

  ws.mergeCells(hRow1, 1, hRow3, 1);
  ws.mergeCells(hRow1, 2, hRow3, 2);
  ws.mergeCells(hRow1, 3, hRow3, 3);
  ws.getCell(hRow1, 1).value = 'No';
  ws.getCell(hRow1, 2).value = 'Nama';
  ws.getCell(hRow1, 3).value = 'Wilayah / Fungsi';
  styleHeaderCell(ws.getCell(hRow1, 1), 'E2E8F0', '0F172A', true);
  styleHeaderCell(ws.getCell(hRow1, 2), 'E2E8F0', '0F172A', true);
  styleHeaderCell(ws.getCell(hRow1, 3), 'E2E8F0', '0F172A', true);

  const prevCols = cols.filter((c) => c.isPrevMonthOverflow);
  const currCols = cols.filter((c) => !c.isPrevMonthOverflow);

  if (prevCols.length > 0) {
    ws.mergeCells(hRow1, 4, hRow1, 3 + prevCols.length);
    const prevHeader = ws.getCell(hRow1, 4);
    prevHeader.value = prevCols[0].monthLabel;
    styleHeaderCell(prevHeader, '94A3B8', 'FFFFFF', true);
  }
  if (currCols.length > 0) {
    const startCurr = 4 + prevCols.length;
    ws.mergeCells(hRow1, startCurr, hRow1, startCurr + currCols.length - 1);
    const currHeader = ws.getCell(hRow1, startCurr);
    currHeader.value = currCols[0].monthLabel;
    styleHeaderCell(currHeader, '3B82F6', 'FFFFFF', true);
  }

  const summaryStart = 4 + cols.length;
  const summaryTitles =
    mode === 'magang'
      ? ['M2', 'Q2', 'Total']
      : ['Total Hari', 'Akhir Pekan / Libur', 'Hari Kerja'];

  summaryTitles.forEach((title, idx) => {
    ws.mergeCells(hRow1, summaryStart + idx, hRow3, summaryStart + idx);
    const c = ws.getCell(hRow1, summaryStart + idx);
    c.value = title;
    styleHeaderCell(c, 'CBD5E1', '0F172A', true);
  });

  cols.forEach((col, i) => {
    const colIdx = 4 + i;
    const dayCell = ws.getCell(hRow2, colIdx);
    dayCell.value = col.shortDay;
    styleHeaderCell(dayCell, col.isRedDate ? 'FEE2E2' : 'F1F5F9', '0F172A', false);

    const numCell = ws.getCell(hRow3, colIdx);
    numCell.value = col.dayNum;
    styleHeaderCell(
      numCell,
      col.isRedDate ? 'EF4444' : 'FEF08A',
      col.isRedDate ? 'FFFFFF' : '0F172A',
      true
    );
  });

  r = hRow3 + 1;

  // Data rows
  rows.forEach((member, idx) => {
    const noCell = ws.getCell(r, 1);
    const nameCell = ws.getCell(r, 2);
    const roleCell = ws.getCell(r, 3);
    noCell.value = idx + 1;
    nameCell.value = member.name;
    roleCell.value = member.roleOrArea;
    styleHeaderCell(noCell, 'FFFFFF', '0F172A', false);
    styleHeaderCell(nameCell, 'FFFFFF', '0F172A', true);
    nameCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    styleHeaderCell(roleCell, 'FFFFFF', '334155', false);

    let m2Count = 0;
    let q2Count = 0;
    let totalWorkDays = 0;
    let weekendOrRedDays = 0;
    let weekdayWorkDays = 0;

    cols.forEach((col, i) => {
      const colIdx = 4 + i;
      const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
      const cell = ws.getCell(r, colIdx);
      cell.value = code;
      const meta = getShiftMeta(code);
      if (meta) {
        styleHeaderCell(cell, meta.excelFillHex, meta.excelFontHex, true);
      } else {
        styleHeaderCell(cell, 'FFFFFF', '0F172A', false);
      }

      if (col.dateStr.startsWith(`${yearMonth}-`) && code) {
        if (code === 'M2') m2Count++;
        if (code === 'Q2') q2Count++;
        if (code !== 'L') {
          totalWorkDays++;
          if (col.isRedDate) weekendOrRedDays++;
          else weekdayWorkDays++;
        }
      }
    });

    const summaryVals =
      mode === 'magang'
        ? [m2Count, q2Count, m2Count + q2Count]
        : [totalWorkDays, weekendOrRedDays, weekdayWorkDays];

    summaryVals.forEach((val, idx2) => {
      const c = ws.getCell(r, summaryStart + idx2);
      c.value = val;
      styleHeaderCell(c, 'F8FAFC', '0F172A', true);
    });

    ws.getRow(r).height = 20;
    r++;
  });

  // Footer daily counts
  const footerDefs =
    mode === 'magang'
      ? [
          {
            label: 'Jumlah M2 (Piket Marketer) per hari',
            match: (code: string) => code === 'M2',
          },
          {
            label: 'Jumlah Q2 (Piket Qontak) per hari',
            match: (code: string) => code === 'Q2',
          },
        ]
      : [
          {
            label: 'Jumlah Qontak (Q1/Q2/Q1-2) per hari',
            match: (code: string) => code === 'Q1' || code === 'Q2' || code === 'Q1-2',
          },
          {
            label: 'Jumlah Ticket (T1-2/T2) per hari',
            match: (code: string) => code === 'T1' || code === 'T2' || code === 'T1-2',
          },
        ];

  for (const f of footerDefs) {
    ws.mergeCells(r, 1, r, 3);
    const labelCell = ws.getCell(r, 1);
    labelCell.value = f.label;
    styleHeaderCell(labelCell, 'F1F5F9', '334155', true);
    labelCell.alignment = { horizontal: 'right', vertical: 'middle' };

    cols.forEach((col, i) => {
      let count = 0;
      for (const member of rows) {
        const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
        if (f.match(code)) count++;
      }
      const c = ws.getCell(r, 4 + i);
      c.value = count > 0 ? count : '';
      styleHeaderCell(c, 'F8FAFC', '0F172A', false);
    });

    for (let s = 0; s < totalSummaryCols; s++) {
      styleHeaderCell(ws.getCell(r, summaryStart + s), 'F8FAFC', '0F172A', false);
    }
    r++;
  }

  return r;
}

export async function POST(request: NextRequest) {
  try {
    const profile = await getCurrentUserProfile();
    if (!profile.canAccessPiket) {
      return NextResponse.json({ error: 'Tidak memiliki akses ke Schedule.' }, { status: 403 });
    }

    const body = (await request.json()) as MonthlyScheduleData;
    if (!body?.month || !/^\d{4}-\d{2}$/.test(body.month)) {
      return NextResponse.json({ error: 'Format bulan tidak valid.' }, { status: 400 });
    }

    const cols = buildScheduleColumns(body.month, body.redDates || [], true);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Absen Piket ICONNET';
    const ws = wb.addWorksheet('Jadwal', {
      views: [{ state: 'frozen', xSplit: 3, ySplit: 0 }],
    });

    // Set column widths
    ws.getColumn(1).width = 5;
    ws.getColumn(2).width = 18;
    ws.getColumn(3).width = 16;
    for (let i = 0; i < cols.length; i++) {
      ws.getColumn(4 + i).width = 6.5;
    }
    for (let i = 0; i < 3; i++) {
      ws.getColumn(4 + cols.length + i).width = 14;
    }

    ws.mergeCells(1, 1, 1, 3 + cols.length + 3);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = `SCHEDULE OPERASIONAL ${formatMonthTitleID(body.month).toUpperCase()} — PIKET MAGANG & FREELANCE`;
    titleCell.font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
    titleCell.alignment = { horizontal: 'left', vertical: 'middle' };
    ws.getRow(1).height = 28;

    let nextRow = addSectionTable(
      ws,
      3,
      'D. PIKET SORE ANAK MAGANG — M2 = Piket Marketer, Q2 = Piket Qontak',
      cols,
      body.magangRows || [],
      body.month,
      'magang'
    );

    nextRow += 1;

    addSectionTable(
      ws,
      nextRow,
      'E. FREELANCE — Marketer (M1-2), Qontak (Q1 / Q2 / Q1-2), Ticket (T1-2 / T2)',
      cols,
      body.freelanceRows || [],
      body.month,
      'freelance'
    );

    const buffer = await wb.xlsx.writeBuffer();
    return new NextResponse(Buffer.from(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="Schedule_${body.month}.xlsx"`,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal export Excel jadwal';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
