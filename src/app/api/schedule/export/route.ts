import { NextRequest, NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import {
  SHIFT_LEGEND_SETTING_KEY,
  SHIFT_TIMES_SETTING_KEY,
  buildScheduleColumns,
  formatMonthTitleID,
  getShiftCategory,
  getShiftMeta,
  getShiftScoreWeight,
  parseShiftLegendSetting,
  splitScheduleCellCodes,
  type MonthlyScheduleData,
  type ScheduleDayColumn,
  type ShiftCodeMeta,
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
  mode: 'magang' | 'freelance',
  shiftLegend?: ShiftCodeMeta[]
): number {
  let r = startRow;
  const totalSummaryCols = mode === 'magang' ? 4 : 3;
  const dateStartCol = 3;
  const lastColIdx = 2 + cols.length + totalSummaryCols;

  // Banner judul section
  ws.mergeCells(r, 1, r, lastColIdx);
  const bannerCell = ws.getCell(r, 1);
  bannerCell.value = sectionTitle;
  styleHeaderCell(bannerCell, '1E293B', 'FFFFFF', true);
  bannerCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  ws.getRow(r).height = 24;
  r++;

  // Header baris 1 (No, Nama + Current Month + Summary headers)
  const hRow1 = r;
  const hRow2 = r + 1;
  const hRow3 = r + 2;

  ws.mergeCells(hRow1, 1, hRow3, 1);
  ws.mergeCells(hRow1, 2, hRow3, 2);
  ws.getCell(hRow1, 1).value = 'No';
  ws.getCell(hRow1, 2).value = 'Nama';
  styleHeaderCell(ws.getCell(hRow1, 1), 'E2E8F0', '0F172A', true);
  styleHeaderCell(ws.getCell(hRow1, 2), 'E2E8F0', '0F172A', true);

  if (cols.length > 0) {
    ws.mergeCells(hRow1, dateStartCol, hRow1, dateStartCol + cols.length - 1);
    const currHeader = ws.getCell(hRow1, dateStartCol);
    currHeader.value = formatMonthTitleID(yearMonth).toUpperCase();
    styleHeaderCell(currHeader, '3B82F6', 'FFFFFF', true);
  }

  const summaryStart = dateStartCol + cols.length;
  const summaryTitles =
    mode === 'magang'
      ? ['M', 'Q', 'T', 'Total']
      : ['Total Hari', 'Akhir Pekan / Libur', 'Hari Kerja'];

  summaryTitles.forEach((title, idx) => {
    ws.mergeCells(hRow1, summaryStart + idx, hRow3, summaryStart + idx);
    const c = ws.getCell(hRow1, summaryStart + idx);
    c.value = title;
    styleHeaderCell(c, 'CBD5E1', '0F172A', true);
  });

  cols.forEach((col, i) => {
    const colIdx = dateStartCol + i;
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
    noCell.value = idx + 1;
    nameCell.value = member.name;
    styleHeaderCell(noCell, 'FFFFFF', '0F172A', false);
    const nameBg = member.nameBgColor ? member.nameBgColor.replace('#', '').toUpperCase() : 'FFFFFF';
    const nameFg = member.nameBgColor
      ? (member.nameTextColor || '#FFFFFF').replace('#', '').toUpperCase()
      : '0F172A';
    styleHeaderCell(nameCell, nameBg, nameFg, true);
    nameCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };

    let m2Count = 0;
    let q2Count = 0;
    let t2Count = 0;
    let totalWorkDays = 0;
    let weekendOrRedDays = 0;
    let weekdayWorkDays = 0;

    cols.forEach((col, i) => {
      const colIdx = dateStartCol + i;
      const code = (member.cells[col.dateStr] || '').trim().toUpperCase();
      const cell = ws.getCell(r, colIdx);
      cell.value = code;
      const meta = getShiftMeta(code, shiftLegend);
      if (meta) {
        styleHeaderCell(cell, meta.excelFillHex, meta.excelFontHex, true);
      } else {
        styleHeaderCell(cell, 'FFFFFF', '0F172A', false);
      }

      if (col.dateStr.startsWith(`${yearMonth}-`) && code) {
        const subCodes = splitScheduleCellCodes(code);
        for (const sub of subCodes) {
          const cat = getShiftCategory(sub, shiftLegend);
          const weight = getShiftScoreWeight(sub);
          if (cat === 'marketer') m2Count += weight;
          if (cat === 'qontak') q2Count += weight;
          if (cat === 'ticket') t2Count += weight;
        }
        if (code !== 'L') {
          totalWorkDays++;
          if (col.isRedDate) weekendOrRedDays++;
          else weekdayWorkDays++;
        }
      }
    });

    const summaryVals =
      mode === 'magang'
        ? [m2Count, q2Count, t2Count, m2Count + q2Count + t2Count]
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
            label: 'Jumlah Marketer (M1/M2/M1-2) per hari',
            match: (code: string) => code === 'M1' || code === 'M2' || code === 'M1-2',
          },
          {
            label: 'Jumlah Qontak (Q1/Q2/Q1-2) per hari',
            match: (code: string) => code === 'Q1' || code === 'Q2' || code === 'Q1-2',
          },
          {
            label: 'Jumlah Ticket (T1/T2/T1-2) per hari',
            match: (code: string) => code === 'T1' || code === 'T2' || code === 'T1-2',
          },
        ]
      : [
          {
            label: 'Jumlah Qontak (Q1/Q2/Q1-2) per hari',
            match: (code: string) => code === 'Q1' || code === 'Q2' || code === 'Q1-2',
          },
          {
            label: 'Jumlah Ticket (T1/T2/T1-2) per hari',
            match: (code: string) => code === 'T1' || code === 'T2' || code === 'T1-2',
          },
        ];

  for (const f of footerDefs) {
    ws.mergeCells(r, 1, r, 2);
    const labelCell = ws.getCell(r, 1);
    labelCell.value = f.label;
    styleHeaderCell(labelCell, 'F1F5F9', '334155', true);
    labelCell.alignment = { horizontal: 'right', vertical: 'middle' };

    cols.forEach((col, i) => {
      let count = 0;
      for (const member of rows) {
        const subCodes = splitScheduleCellCodes(member.cells[col.dateStr]);
        count += subCodes.filter((sub) => f.match(sub)).length;
      }
      const c = ws.getCell(r, dateStartCol + i);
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

    const body = (await request.json()) as MonthlyScheduleData & { shiftLegend?: unknown };
    if (!body?.month || !/^\d{4}-\d{2}$/.test(body.month)) {
      return NextResponse.json({ error: 'Format bulan tidak valid.' }, { status: 400 });
    }

    const supabase = await createClient();
    const { data: settingsRows } = await supabase
      .from('ticketing_settings')
      .select('key, value')
      .in('key', [SHIFT_LEGEND_SETTING_KEY, SHIFT_TIMES_SETTING_KEY]);

    const timesVal = settingsRows?.find((r) => r.key === SHIFT_TIMES_SETTING_KEY)?.value;
    const legendVal = settingsRows?.find((r) => r.key === SHIFT_LEGEND_SETTING_KEY)?.value;
    const customLegend = parseShiftLegendSetting(body.shiftLegend ?? legendVal, timesVal);
    const cols = buildScheduleColumns(body.month, body.redDates || [], false);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Absen Piket ICONNET';
    const ws = wb.addWorksheet('Jadwal', {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 0 }],
    });

    // Set column widths
    ws.getColumn(1).width = 5;
    ws.getColumn(2).width = 18;
    for (let i = 0; i < cols.length; i++) {
      ws.getColumn(3 + i).width = 6.5;
    }
    for (let i = 0; i < 4; i++) {
      ws.getColumn(3 + cols.length + i).width = 14;
    }

    ws.mergeCells(1, 1, 1, 2 + cols.length + 4);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = `SCHEDULE OPERASIONAL ${formatMonthTitleID(body.month).toUpperCase()} — PIKET MAGANG & FREELANCE`;
    titleCell.font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
    titleCell.alignment = { horizontal: 'left', vertical: 'middle' };
    ws.getRow(1).height = 28;

    let nextRow = addSectionTable(
      ws,
      3,
      'D. PIKET ANAK MAGANG — Marketer (M1/M2/M1-2), Qontak (Q1/Q2/Q1-2), Ticket (T1/T2/T1-2)',
      cols,
      body.magangRows || [],
      body.month,
      'magang',
      customLegend
    );

    nextRow += 1;

    addSectionTable(
      ws,
      nextRow,
      'E. FREELANCE — Marketer (M1/M2/M1-2), Qontak (Q1/Q2/Q1-2), Ticket (T1/T2/T1-2), L (Libur)',
      cols,
      body.freelanceRows || [],
      body.month,
      'freelance',
      customLegend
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
