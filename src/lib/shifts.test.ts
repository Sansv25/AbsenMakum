import { getRequiredShifts } from './shifts';
import {
  ALLOWED_FREELANCE_SHIFT_CODES,
  ALLOWED_MAGANG_SHIFT_CODES,
  SHIFT_OPTIONS,
  doShiftsConflictOnSameDay,
  getMissingScheduleJobsForDay,
  getShiftMeta,
  getShiftScoreWeight,
  getSplitShiftMetas,
  isAllowedShiftCode,
  parseShiftLegendSetting,
  splitScheduleCellCodes,
} from './schedule/types';
import { mapScheduleCodeToAssignments } from './schedule/attendance-lock';
import { buildIncentiveRecapText } from './riwayat-incentive';

function assertEqual(actual: unknown, expected: unknown, testName: string) {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr === expectedStr) {
    console.log(`✓ ${testName} PASSED: ${actualStr}`);
  } else {
    console.error(`✗ ${testName} FAILED! Expected ${expectedStr}, got ${actualStr}`);
    process.exit(1);
  }
}

// 2026-10-07 is Wednesday
const wednesday = '2026-10-07';
// 2026-10-10 is Saturday
const saturday = '2026-10-10';
// 2026-10-11 is Sunday
const sunday = '2026-10-11';

// Test 1: Rabu non-libur -> ['malam']
assertEqual(getRequiredShifts(wednesday, new Set()), ['malam'], 'Rabu non-libur');

// Test 2: Sabtu -> ['pagi', 'malam']
assertEqual(getRequiredShifts(saturday, new Set()), ['pagi', 'malam'], 'Sabtu');

// Test 3: Minggu -> ['pagi', 'malam']
assertEqual(getRequiredShifts(sunday, new Set()), ['pagi', 'malam'], 'Minggu');

// Test 4: Rabu yang dimasukkan ke holidays -> ['pagi', 'malam']
const holidaysWithWed = new Set([wednesday]);
assertEqual(getRequiredShifts(wednesday, holidaysWithWed), ['pagi', 'malam'], 'Rabu tanggal merah');

// Test 5: Validasi kode shift baku Magang vs Freelance
assertEqual(ALLOWED_MAGANG_SHIFT_CODES.length, 9, 'Jumlah kode baku Magang (Q/M/T x 1,2,1-2)');
assertEqual(ALLOWED_FREELANCE_SHIFT_CODES.length, 10, 'Jumlah kode baku Freelance (+ L)');
assertEqual(isAllowedShiftCode('L', 'magang'), false, 'Kode L dilarang untuk Magang');
assertEqual(isAllowedShiftCode('L', 'freelance'), true, 'Kode L diizinkan untuk Freelance');
assertEqual(isAllowedShiftCode('CUSTOM1', 'freelance'), false, 'Kode custom liar ditolak');
assertEqual(isAllowedShiftCode('Q1-2', 'magang'), true, 'Kode Q1-2 diizinkan untuk Magang');

// Test 6: Sinkronisasi jam legenda dari Pengaturan Jam Shift & pembersihan kode liar
const syncedLegend = parseShiftLegendSetting(
  [
    { code: 'OB', label: 'Liar', bgColor: '#000000', textColor: '#FFFFFF' },
    { code: 'M2', label: 'Marketer Sore Custom', bgColor: '#112233', textColor: '#FFFFFF' },
  ],
  { pagi: { start: '09:00', end: '16:30' }, malam: { start: '17:30', end: '21:30' } }
);
assertEqual(syncedLegend.length, 10, 'Legenda selalu hanya memuat 10 kode baku');
assertEqual(syncedLegend.find((x) => x.code === 'M1')?.shortDesc, '09:00 - 16:30', 'Jam M1 ikut shift pagi');
assertEqual(syncedLegend.find((x) => x.code === 'M2')?.shortDesc, '17:30 - 21:30', 'Jam M2 ikut shift malam');
assertEqual(syncedLegend.find((x) => x.code === 'M2')?.label, 'Marketer Sore Custom', 'Label custom kode baku tetap terjaga');
assertEqual(syncedLegend.find((x) => x.code === 'T1-2')?.shortDesc, '09:00 - 21:30', 'Jam T1-2 gabung pagi-malam');

// Test 7: Rekap Insentif mengabaikan shift Sebagian secara default & menghitung tarif hari kerja vs libur
const recapDefault = buildIncentiveRecapText([
  {
    work_date: '2026-12-23', // Rabu (Weekday: 50rb)
    shift_type: 'malam',
    isHoliday: false,
    jobs: {
      marketer: { job_type: 'marketer', status: 'lengkap', userName: 'Davi', isFreelance: false },
      qontak: { job_type: 'qontak', status: 'sebagian', userName: 'Widi', isFreelance: false },
      tiket: { job_type: 'tiket', status: 'lengkap', userName: 'Degus', isFreelance: true },
    },
  },
  {
    work_date: '2026-12-25', // Jumat Tanggal Merah (Holiday: 75rb)
    shift_type: 'pagi',
    isHoliday: true,
    jobs: {
      marketer: { job_type: 'marketer', status: 'lengkap', userName: 'Davi', isFreelance: false },
      qontak: { job_type: 'qontak', status: 'kosong', userName: null, isFreelance: false },
      tiket: { job_type: 'tiket', status: 'lengkap', userName: 'Yoga', isFreelance: true },
    },
  },
]);
assertEqual(recapDefault.magangTotal, 125000, 'Total Magang hanya shift Lengkap (50rb + 75rb)');
assertEqual(recapDefault.freelanceTotal, 125000, 'Total Freelance (50rb + 75rb)');
assertEqual(recapDefault.skippedPartialCount, 1, '1 shift Sebagian tidak ikut dihitung');

const recapWithPartial = buildIncentiveRecapText(
  [
    {
      work_date: '2026-12-23',
      shift_type: 'malam',
      isHoliday: false,
      jobs: {
        marketer: { job_type: 'marketer', status: 'lengkap', userName: 'Davi', isFreelance: false },
        qontak: { job_type: 'qontak', status: 'sebagian', userName: 'Widi', isFreelance: false },
        tiket: { job_type: 'tiket', status: 'kosong', userName: null, isFreelance: false },
      },
    },
  ],
  undefined,
  undefined,
  { includePartial: true }
);
assertEqual(recapWithPartial.magangTotal, 100000, 'Opsi includePartial=true menyertakan shift Sebagian');

// Test 8: T1/T2, M1/M2, Q1/Q2 di orang berbeda di hari sama tidak bentrok; Full (*1-2) bentrok dengan *1 & *2
assertEqual(doShiftsConflictOnSameDay('T1', 'T2'), false, 'T1 dan T2 oleh orang berbeda diperbolehkan');
assertEqual(doShiftsConflictOnSameDay('M1', 'M2'), false, 'M1 dan M2 oleh orang berbeda diperbolehkan');
assertEqual(doShiftsConflictOnSameDay('Q1', 'Q2'), false, 'Q1 dan Q2 oleh orang berbeda diperbolehkan');
assertEqual(doShiftsConflictOnSameDay('T1', 'T1'), true, 'T1 dan T1 bentrok (slot pagi sama)');
assertEqual(doShiftsConflictOnSameDay('T1', 'T1-2'), true, 'T1 dan T1-2 bentrok');
assertEqual(doShiftsConflictOnSameDay('T2', 'T1-2'), true, 'T2 dan T1-2 bentrok');

// Test 9: Split Cell (1 kotak dibagi 2 diagonal hanya untuk job BERBEDA, misal T1/M2; T1+T2 harus pakai T1-2)
assertEqual(isAllowedShiftCode('T1/T2', 'magang'), false, 'Split cell T1/T2 ditolak (gunakan T1-2)');
assertEqual(isAllowedShiftCode('M1/M2', 'magang'), false, 'Split cell M1/M2 ditolak (gunakan M1-2)');
assertEqual(isAllowedShiftCode('Q1/Q2', 'freelance'), false, 'Split cell Q1/Q2 ditolak (gunakan Q1-2)');
assertEqual(isAllowedShiftCode('T1/M2', 'magang'), true, 'Split cell T1/M2 diizinkan di Magang');
assertEqual(isAllowedShiftCode('T1/M2', 'freelance'), true, 'Split cell T1/M2 diizinkan di Freelance');
assertEqual(isAllowedShiftCode('T1/M1', 'magang'), true, 'Split cell T1/M1 beda job diizinkan');
assertEqual(isAllowedShiftCode('T1/T1', 'magang'), false, 'Split cell T1/T1 identik ditolak');
assertEqual(isAllowedShiftCode('T1/T1-2', 'magang'), false, 'Split cell T1/T1-2 overlap ditolak');
assertEqual(isAllowedShiftCode('T1/L', 'freelance'), false, 'Split cell dengan L ditolak');
assertEqual(splitScheduleCellCodes('t1 / m2'), ['T1', 'M2'], 'Split code parse T1/M2');
assertEqual(getSplitShiftMetas('T1/M2', SHIFT_OPTIONS).map((m) => m.code), ['T1', 'M2'], 'Split metas T1/M2');
assertEqual(getShiftMeta('T1/M2', SHIFT_OPTIONS)?.code, 'T1/M2', 'Combined meta T1/M2');
assertEqual(doShiftsConflictOnSameDay('T1/M2', 'T2'), false, 'T1/M2 milik A tidak bentrok dengan T2 milik B');
assertEqual(doShiftsConflictOnSameDay('T1/M2', 'T1'), true, 'T1/M2 milik A bentrok dengan T1 milik B');
assertEqual(doShiftsConflictOnSameDay('T1/M2', 'M2'), true, 'T1/M2 milik A bentrok dengan M2 milik B');
assertEqual(
  mapScheduleCodeToAssignments('T1/M2', SHIFT_OPTIONS).map((a) => ({
    code: a.code,
    jobType: a.jobType,
    shifts: a.shifts,
  })),
  [
    { code: 'T1', jobType: 'tiket', shifts: ['pagi'] },
    { code: 'M2', jobType: 'marketer', shifts: ['malam'] },
  ],
  'Attendance lock membaca kedua shift dari split cell T1/M2'
);

// Test 10: Bobot skor penjumlahan kanan (M1/M2 = 1, M1-2/Q1-2/T1-2 = 2, T1/M2 = 2, L = 0)
assertEqual(getShiftScoreWeight('M1'), 1, 'Skor M1 = 1');
assertEqual(getShiftScoreWeight('M2'), 1, 'Skor M2 = 1');
assertEqual(getShiftScoreWeight('M1-2'), 2, 'Skor M1-2 = 2');
assertEqual(getShiftScoreWeight('Q1-2'), 2, 'Skor Q1-2 = 2');
assertEqual(getShiftScoreWeight('T1-2'), 2, 'Skor T1-2 = 2');
assertEqual(getShiftScoreWeight('T1/M2'), 2, 'Skor split T1/M2 = 2');
assertEqual(getShiftScoreWeight('L'), 0, 'Skor L = 0');

// Test 11: Deteksi shift belum lengkap untuk Hari Biasa vs Tanggal Merah / Akhir Pekan
assertEqual(
  getMissingScheduleJobsForDay(['M2', 'Q2', 'T2'], false),
  [],
  'Hari biasa dengan M2, Q2, T2 lengkap'
);
assertEqual(
  getMissingScheduleJobsForDay(['M2', 'Q2', 'T1'], false),
  ['Ticket (T2)'],
  'Hari biasa T1 saja belum lengkap T2'
);
assertEqual(
  getMissingScheduleJobsForDay(['M2', 'Q1', 'T1-2'], true),
  ['Marketer Shift 1 (M1)', 'Qontak Shift 2 (Q2)'],
  'Tanggal merah wajib Pagi & Malam: M2 & Q1 kurang M1 & Q2, T1-2 lengkap'
);
assertEqual(
  getMissingScheduleJobsForDay(['M1-2', 'Q1', 'Q2', 'T1/M2', 'T2'], true),
  [],
  'Tanggal merah lengkap bila seluruh M/Q/T terisi Pagi & Malam (gabungan 1-2, terpisah, atau split)'
);

console.log('Semua uji shift, legenda & insentif sukses!');
