const TIMEZONE = 'Asia/Makassar';

/** Tanggal hari ini di zona WITA sebagai string YYYY-MM-DD */
export function todayWITA(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());
}

/** Format tanggal Indonesia: "Senin, 5 Oktober 2026" */
export function formatIndonesia(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/** Format tanggal pendek: "5 Okt 2026" */
export function formatShort(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/** Nama hari dalam bahasa Indonesia */
export function getDayName(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', { weekday: 'long', timeZone: 'UTC' }).format(date);
}

/** Semua tanggal dalam satu bulan: YYYY-MM */
export function getDatesInMonth(yearMonth: string): string[] {
  const [y, m] = yearMonth.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: daysInMonth }, (_, i) => {
    const day = String(i + 1).padStart(2, '0');
    const mon = String(m).padStart(2, '0');
    return `${y}-${mon}-${day}`;
  });
}

/** YYYY-MM dari string YYYY-MM-DD */
export function toYearMonth(dateStr: string): string {
  return dateStr.slice(0, 7);
}

/** Jam dan menit saat ini di WITA sebagai string "HH.MM.SS" */
export function nowTimeWITA(): string {
  return new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: TIMEZONE,
  })
    .format(new Date())
    .replace(/:/g, '.');
}

/** Tanggal + waktu WITA untuk overlay kamera: "5 Okt 2026 14.22.32" */
export function nowDateTimeWITA(): string {
  const now = new Date();
  const dateStr = new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: TIMEZONE,
  }).format(now);
  const timeStr = new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: TIMEZONE,
  })
    .format(now)
    .replace(/:/g, '.');
  return `${dateStr} ${timeStr}`;
}

/** Format lengkap timestamp kamera: "Kamis, 12 November 2026 14:04:00" */
export function formatCameraTimestamp(): string {
  const now = new Date();
  const datePart = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: TIMEZONE,
  }).format(now);
  const timePart = new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: TIMEZONE,
  }).format(now).replace(/\./g, ':');
  return `${datePart} ${timePart}`;
}

/**
 * Mengecek apakah tanggal absensi masih berada dalam batas toleransi pengisian (maksimal 48 jam).
 * Dihitung dari awal hari piket (00:00:00 WITA).
 * Berguna terutama untuk Shift Malam yang selesai lewat tengah malam (dini hari esoknya).
 */
export function isWithin48Hours(workDate: string): boolean {
  const [y, m, d] = workDate.split('-').map(Number);
  // Jam 00:00:00 WITA = UTC-8 jam
  const workDateTimestamp = Date.UTC(y, m - 1, d, 0, 0, 0) - (8 * 60 * 60 * 1000);
  const now = Date.now();

  // Tanggal masa depan tidak boleh diedit
  const today = todayWITA();
  if (workDate > today) return false;

  const diffMs = now - workDateTimestamp;
  const maxMs = 48 * 60 * 60 * 1000; // 48 jam

  return diffMs <= maxMs && diffMs >= 0;
}

/**
 * Mengembalikan seluruh tanggal (urut terbaru -> terlama) untuk minggu-minggu Senin–Minggu
 * yang hari Minggunya berada di `yearMonth` (plus minggu berjalan jika `todayStr` berada di `yearMonth`),
 * agar minggu lintas bulan (mis. Senin 30 Nov – Minggu 6 Des) bergabung utuh di bulan berikutnya.
 */
export function getMonSunWeekDatesForMonth(yearMonth: string, todayStr: string): string[] {
  const [y, m] = yearMonth.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dateSet = new Set<string>();

  const addWeekDates = (monMs: number) => {
    for (let i = 0; i < 7; i++) {
      const ds = new Date(monMs + i * 86400000).toISOString().slice(0, 10);
      if (ds <= todayStr) dateSet.add(ds);
    }
  };

  // 1. Setiap minggu Senin–Minggu yang hari Minggunya jatuh di bulan ini
  for (let d = 1; d <= daysInMonth; d++) {
    const ms = Date.UTC(y, m - 1, d);
    if (new Date(ms).getUTCDay() === 0) {
      const monMs = ms - 6 * 86400000;
      const monStr = new Date(monMs).toISOString().slice(0, 10);
      if (monStr <= todayStr) {
        addWeekDates(monMs);
      }
    }
  }

  // 2. Jika todayStr berada di bulan ini dan minggunya berakhir di bulan berikutnya, sertakan minggu berjalan
  if (toYearMonth(todayStr) === yearMonth) {
    const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
    const dow = new Date(todayMs).getUTCDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    addWeekDates(todayMs + diffToMon * 86400000);
  }

  return Array.from(dateSet).sort((a, b) => b.localeCompare(a));
}
