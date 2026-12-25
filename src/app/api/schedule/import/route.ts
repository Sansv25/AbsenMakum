import { NextRequest, NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { isAllowedShiftCode, type MonthlyScheduleData, type ScheduleMember } from '@/lib/schedule/types';

function cellToText(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((t) => t.text || '').join('').trim();
    }
    if ('text' in val) {
      return String(val.text || '').trim();
    }
    return '';
  }
  return String(val).trim();
}

function resolveDateHeaderMap(
  ws: ExcelJS.Worksheet,
  headerRowIdx: number,
  targetYearMonth: string
): Map<number, string> {
  // Cari baris angka tanggal (1..31) di sekitar headerRowIdx..headerRowIdx+4
  let dayNumRow = -1;
  let startDateCol = 3;
  for (let r = headerRowIdx; r <= Math.min(ws.rowCount, headerRowIdx + 4); r++) {
    const row = ws.getRow(r);
    let numericDayCount = 0;
    let firstCol = -1;
    for (let c = 3; c <= Math.min(ws.columnCount, 45); c++) {
      const txt = cellToText(row.getCell(c).value);
      const n = Number(txt);
      if (Number.isInteger(n) && n >= 1 && n <= 31) {
        numericDayCount++;
        if (firstCol === -1) firstCol = c;
      }
    }
    if (numericDayCount >= 15) {
      dayNumRow = r;
      if (firstCol !== -1) startDateCol = firstCol;
      break;
    }
  }

  const colMap = new Map<number, string>();
  if (dayNumRow === -1) return colMap;

  const row = ws.getRow(dayNumRow);
  let seenDayOne = false;

  for (let c = startDateCol; c <= Math.min(ws.columnCount, 45); c++) {
    const txt = cellToText(row.getCell(c).value);
    const n = Number(txt);
    if (!Number.isInteger(n) || n < 1 || n > 31) {
      if (seenDayOne) break;
      continue;
    }
    if (n === 1) seenDayOne = true;
    // Hanya impor tanggal di bulan target (abaikan kolom sisa bulan sebelumnya)
    if (!seenDayOne) continue;
    colMap.set(c, `${targetYearMonth}-${String(n).padStart(2, '0')}`);
  }

  return colMap;
}

function parseSectionRows(
  ws: ExcelJS.Worksheet,
  sectionStartRow: number,
  sectionEndRow: number,
  targetYearMonth: string,
  prefix: 'magang' | 'freelance'
): ScheduleMember[] {
  const dateMap = resolveDateHeaderMap(ws, sectionStartRow, targetYearMonth);
  if (dateMap.size === 0) return [];

  const members: ScheduleMember[] = [];
  for (let r = sectionStartRow + 1; r <= sectionEndRow; r++) {
    const row = ws.getRow(r);
    const colA = cellToText(row.getCell(1).value);
    const colB = cellToText(row.getCell(2).value);
    const colC = cellToText(row.getCell(3).value);

    const lowerA = colA.toLowerCase();
    const lowerB = colB.toLowerCase();
    if (!colB) continue;
    if (
      lowerA === 'no' ||
      lowerB === 'nama' ||
      lowerA.startsWith('jumlah') ||
      lowerA.startsWith('total') ||
      lowerA.startsWith('legenda')
    ) {
      continue;
    }

    const cells: Record<string, string> = {};
    for (const [colIdx, dateStr] of dateMap.entries()) {
      const code = cellToText(row.getCell(colIdx).value).toUpperCase();
      if (isAllowedShiftCode(code, prefix)) {
        cells[dateStr] = code;
      }
    }

    members.push({
      id: `${prefix}-imp-${members.length + 1}-${colB.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
      name: colB,
      roleOrArea: colC || (prefix === 'freelance' ? 'Freelance' : 'Magang'),
      cells,
    });
  }

  return members;
}

export async function POST(request: NextRequest) {
  try {
    const profile = await getCurrentUserProfile();
    if (!profile.isOwner && !profile.isAdmin) {
      return NextResponse.json(
        { error: 'Hanya Admin dan Owner yang memiliki izin mengimpor jadwal.' },
        { status: 403 }
      );
    }

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const monthParam = String(formData.get('month') || '').trim();

    if (!file) {
      return NextResponse.json({ error: 'File Excel wajib diunggah.' }, { status: 400 });
    }
    if (!/^\d{4}-\d{2}$/.test(monthParam)) {
      return NextResponse.json({ error: 'Format bulan target tidak valid (YYYY-MM).' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(arrayBuffer);

    const ws = wb.getWorksheet('Jadwal') || wb.worksheets[0];
    if (!ws) {
      return NextResponse.json({ error: 'Worksheet tidak ditemukan di file Excel.' }, { status: 400 });
    }

    let magangStart = -1;
    let freelanceStart = -1;
    let legendStart = ws.rowCount + 1;

    for (let r = 1; r <= ws.rowCount; r++) {
      const a = cellToText(ws.getRow(r).getCell(1).value).toUpperCase();
      if (a.includes('PIKET SORE ANAK MAGANG') || a.startsWith('D. PIKET')) {
        magangStart = r;
      } else if (a.includes('FREELANCE') && (a.startsWith('E.') || a.includes('FREELANCE —'))) {
        freelanceStart = r;
      } else if (a.startsWith('LEGENDA')) {
        legendStart = r;
        break;
      }
    }

    const magangRows =
      magangStart !== -1
        ? parseSectionRows(
            ws,
            magangStart,
            freelanceStart !== -1 ? freelanceStart - 1 : legendStart - 1,
            monthParam,
            'magang'
          )
        : [];

    const freelanceRows =
      freelanceStart !== -1
        ? parseSectionRows(ws, freelanceStart, legendStart - 1, monthParam, 'freelance')
        : [];

    if (magangRows.length === 0 && freelanceRows.length === 0) {
      return NextResponse.json(
        {
          error:
            'Tidak menemukan bagian tabel "PIKET SORE ANAK MAGANG" atau "FREELANCE" pada file Excel tersebut.',
        },
        { status: 400 }
      );
    }

    const data: MonthlyScheduleData = {
      month: monthParam,
      redDates: monthParam === '2026-12' ? ['2026-12-25'] : [],
      magangRows,
      freelanceRows,
    };

    return NextResponse.json({
      success: true,
      data,
      counts: {
        magang: magangRows.length,
        freelance: freelanceRows.length,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal membaca file Excel';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
