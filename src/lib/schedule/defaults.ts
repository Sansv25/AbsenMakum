import type { MonthlyScheduleData, ScheduleMember } from './types';

const DEFAULT_MAGANG_ROSTER: Array<{ name: string; roleOrArea: string }> = [
  { name: 'Cahaya', roleOrArea: 'Marketer' },
  { name: 'Davi', roleOrArea: 'Marketer' },
  { name: 'Semadi', roleOrArea: 'Marketer' },
  { name: 'Sanjaya', roleOrArea: 'Ticket' },
  { name: 'Marfin', roleOrArea: 'Ticket' },
  { name: 'Widi', roleOrArea: 'Collection' },
  { name: 'Radit', roleOrArea: 'Collection' },
  { name: 'Hesa', roleOrArea: 'Collection' },
  { name: 'Galih', roleOrArea: 'Collection' },
  { name: 'Ajuz', roleOrArea: 'Collection' },
  { name: 'Chris', roleOrArea: 'Collection' },
  { name: 'Akma', roleOrArea: 'Collection' },
  { name: 'Genta', roleOrArea: 'Collection' },
  { name: 'Krisna', roleOrArea: 'Collection' },
  { name: 'Bagos', roleOrArea: 'Collection' },
  { name: 'Zidan', roleOrArea: 'Collection' },
  { name: 'Sumantara', roleOrArea: 'Collection' },
];

const DEFAULT_FREELANCE_ROSTER: Array<{ name: string; roleOrArea: string }> = [
  { name: 'Kadek Dwi', roleOrArea: 'Freelance' },
  { name: 'Gusdika', roleOrArea: 'Freelance' },
  { name: 'Yoga', roleOrArea: 'Freelance' },
  { name: 'Degus', roleOrArea: 'Freelance' },
];

const DEC_2026_FREELANCE_CELLS: Record<string, Record<string, string>> = {
  'Kadek Dwi': {
    '2026-11-28': 'M1-2', '2026-11-29': 'M1-2', '2026-11-30': 'L',
    '2026-12-01': 'L', '2026-12-02': 'L', '2026-12-03': 'L', '2026-12-04': 'L',
    '2026-12-05': 'L', '2026-12-06': 'M1-2', '2026-12-07': 'L', '2026-12-08': 'L',
    '2026-12-09': 'L', '2026-12-10': 'L', '2026-12-11': 'L', '2026-12-12': 'M1-2',
    '2026-12-13': 'M1-2', '2026-12-14': 'L', '2026-12-15': 'L', '2026-12-16': 'L',
    '2026-12-17': 'L', '2026-12-18': 'L', '2026-12-19': 'L', '2026-12-20': 'M1-2',
    '2026-12-21': 'L', '2026-12-22': 'L', '2026-12-23': 'L', '2026-12-24': 'L',
    '2026-12-25': 'M1-2', '2026-12-26': 'M1-2', '2026-12-27': 'M1-2', '2026-12-28': 'L',
    '2026-12-29': 'L', '2026-12-30': 'L', '2026-12-31': 'L',
  },
  Gusdika: {
    '2026-11-28': 'L', '2026-11-29': 'L', '2026-11-30': 'L',
    '2026-12-01': 'L', '2026-12-02': 'L', '2026-12-03': 'L', '2026-12-04': 'L',
    '2026-12-05': 'Q1', '2026-12-06': 'Q1', '2026-12-07': 'L', '2026-12-08': 'L',
    '2026-12-09': 'L', '2026-12-10': 'L', '2026-12-11': 'L', '2026-12-12': 'Q1',
    '2026-12-13': 'Q1-2', '2026-12-14': 'L', '2026-12-15': 'L', '2026-12-16': 'L',
    '2026-12-17': 'L', '2026-12-18': 'L', '2026-12-19': 'Q2', '2026-12-20': 'Q2',
    '2026-12-21': 'L', '2026-12-22': 'L', '2026-12-23': 'L', '2026-12-24': 'L',
    '2026-12-25': 'Q1', '2026-12-26': 'Q1', '2026-12-27': 'Q1', '2026-12-28': 'L',
    '2026-12-29': 'L', '2026-12-30': 'L', '2026-12-31': 'L',
  },
  Yoga: {
    '2026-11-28': 'T1-2', '2026-11-29': 'T1-2', '2026-11-30': 'L',
    '2026-12-01': 'L', '2026-12-02': 'L', '2026-12-03': 'L', '2026-12-04': 'L',
    '2026-12-05': 'T1-2', '2026-12-06': 'T1-2', '2026-12-07': 'L', '2026-12-08': 'L',
    '2026-12-09': 'L', '2026-12-10': 'L', '2026-12-11': 'L', '2026-12-12': 'T1-2',
    '2026-12-13': 'T1-2', '2026-12-14': 'L', '2026-12-15': 'L', '2026-12-16': 'L',
    '2026-12-17': 'L', '2026-12-18': 'L', '2026-12-19': 'T1-2', '2026-12-20': 'T1-2',
    '2026-12-21': 'L', '2026-12-22': 'L', '2026-12-23': 'L', '2026-12-24': 'L',
    '2026-12-25': 'T1-2', '2026-12-26': 'T1-2', '2026-12-27': 'T1-2', '2026-12-28': 'L',
    '2026-12-29': 'L', '2026-12-30': 'L', '2026-12-31': 'L',
  },
  Degus: {
    '2026-11-28': 'L', '2026-11-29': 'L', '2026-11-30': 'L',
    '2026-12-01': 'T2', '2026-12-02': 'T2', '2026-12-03': 'T2', '2026-12-04': 'T2',
    '2026-12-05': 'Q2', '2026-12-06': 'Q2', '2026-12-07': 'T2', '2026-12-08': 'T2',
    '2026-12-09': 'T2', '2026-12-10': 'T2', '2026-12-11': 'T2', '2026-12-12': 'Q2',
    '2026-12-13': 'L', '2026-12-14': 'T2', '2026-12-15': 'T2', '2026-12-16': 'T2',
    '2026-12-17': 'T2', '2026-12-18': 'T2', '2026-12-19': 'Q1', '2026-12-20': 'Q1',
    '2026-12-21': 'T2', '2026-12-22': 'T2', '2026-12-23': 'T2', '2026-12-24': 'T2',
    '2026-12-25': 'Q2', '2026-12-26': 'Q2', '2026-12-27': 'Q2', '2026-12-28': 'T2',
    '2026-12-29': 'T2', '2026-12-30': 'T2', '2026-12-31': 'T2',
  },
};

export function createDefaultScheduleForMonth(yearMonth: string): MonthlyScheduleData {
  const magangRows: ScheduleMember[] = DEFAULT_MAGANG_ROSTER.map((item, idx) => ({
    id: `magang-${idx + 1}-${item.name.toLowerCase().replace(/\s+/g, '_')}`,
    name: item.name,
    roleOrArea: item.roleOrArea,
    cells: {},
  }));

  const freelanceRows: ScheduleMember[] = DEFAULT_FREELANCE_ROSTER.map((item, idx) => ({
    id: `freelance-${idx + 1}-${item.name.toLowerCase().replace(/\s+/g, '_')}`,
    name: item.name,
    roleOrArea: item.roleOrArea,
    cells: yearMonth === '2026-12' ? { ...(DEC_2026_FREELANCE_CELLS[item.name] || {}) } : {},
  }));

  const redDates = yearMonth === '2026-12' ? ['2026-12-25'] : [];

  return {
    month: yearMonth,
    redDates,
    magangRows,
    freelanceRows,
  };
}
