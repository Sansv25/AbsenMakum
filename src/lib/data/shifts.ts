import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { SHIFT_LEGEND_SETTING_KEY, parseShiftLegendSetting } from '@/lib/schedule/types';
import type { ShiftSetting, ShiftType } from '@/lib/supabase/types';

export const SHIFT_TIMES_SETTING_KEY = 'piket_shift_times';

export interface GlobalShiftTimes {
  pagi: { start: string; end: string };
  malam: { start: string; end: string };
}

const DEFAULT_GLOBAL_SHIFT_TIMES: GlobalShiftTimes = {
  pagi: { start: '08:00', end: '17:00' },
  malam: { start: '18:00', end: '22:00' },
};

const DEFAULT_SETTINGS: { shift_type: ShiftType; start_time: string; end_time: string }[] = [
  { shift_type: 'pagi', start_time: '08:00:00', end_time: '17:00:00' },
  { shift_type: 'malam', start_time: '18:00:00', end_time: '22:00:00' },
];

function formatHhMm(raw?: string | null, fallback = '08:00'): string {
  const match = String(raw || '').match(/(\d{2}:\d{2})/);
  return match ? match[1] : fallback;
}

export function parseGlobalShiftTimes(raw: unknown): GlobalShiftTimes {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const pagiObj = obj?.pagi && typeof obj.pagi === 'object' ? (obj.pagi as Record<string, unknown>) : null;
  const malamObj = obj?.malam && typeof obj.malam === 'object' ? (obj.malam as Record<string, unknown>) : null;

  return {
    pagi: {
      start: formatHhMm(typeof pagiObj?.start === 'string' ? pagiObj.start : null, DEFAULT_GLOBAL_SHIFT_TIMES.pagi.start),
      end: formatHhMm(typeof pagiObj?.end === 'string' ? pagiObj.end : null, DEFAULT_GLOBAL_SHIFT_TIMES.pagi.end),
    },
    malam: {
      start: formatHhMm(typeof malamObj?.start === 'string' ? malamObj.start : null, DEFAULT_GLOBAL_SHIFT_TIMES.malam.start),
      end: formatHhMm(typeof malamObj?.end === 'string' ? malamObj.end : null, DEFAULT_GLOBAL_SHIFT_TIMES.malam.end),
    },
  };
}

export async function getOrInitShiftSettings(): Promise<ShiftSetting[]> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const [{ data, error }, { data: globalRow }] = await Promise.all([
    supabase
      .from('shift_settings')
      .select('*')
      .eq('user_id', user.id),
    supabase
      .from('ticketing_settings')
      .select('value')
      .eq('key', SHIFT_TIMES_SETTING_KEY)
      .maybeSingle(),
  ]);

  if (error) {
    console.error('Error fetching shift settings:', error);
    return [];
  }

  let existing = (data ?? []) as ShiftSetting[];
  if (existing.length < 2) {
    for (const def of DEFAULT_SETTINGS) {
      const exists = existing.some((s) => s.shift_type === def.shift_type);
      if (!exists) {
        await supabase.from('shift_settings').insert({
          user_id: user.id,
          shift_type: def.shift_type,
          start_time: def.start_time,
          end_time: def.end_time,
        });
      }
    }

    const { data: fresh } = await supabase
      .from('shift_settings')
      .select('*')
      .eq('user_id', user.id);
    existing = (fresh ?? []) as ShiftSetting[];
  }

  // Gunakan jam shift global agar semua Admin/Owner melihat nilai aktif yang seragam
  if (globalRow?.value) {
    const globalTimes = parseGlobalShiftTimes(globalRow.value);
    return existing.map((row) => {
      const t = row.shift_type === 'pagi' ? globalTimes.pagi : globalTimes.malam;
      return {
        ...row,
        start_time: `${t.start}:00`,
        end_time: `${t.end}:00`,
      };
    });
  }

  return existing;
}

export async function updateShiftSetting(
  shift_type: ShiftType,
  start_time: string,
  end_time: string
): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient();
  const { isMaster, userId } = await getCurrentUserProfile();
  if (!isMaster || !userId) return { success: false, error: 'Hanya Akun Master yang diizinkan mengubah jam shift.' };

  const cleanStart = formatHhMm(start_time, shift_type === 'pagi' ? '08:00' : '18:00');
  const cleanEnd = formatHhMm(end_time, shift_type === 'pagi' ? '17:00' : '22:00');

  const { error } = await supabase
    .from('shift_settings')
    .upsert({
      user_id: userId,
      shift_type,
      start_time: `${cleanStart}:00`,
      end_time: `${cleanEnd}:00`,
    }, {
      onConflict: 'user_id,shift_type',
    });

  if (error) {
    return { success: false, error: error.message };
  }

  // Simpan juga ke setting global & sinkronkan legend jadwal piket agar pengingat WA selalu sesuai
  const { data: settingRows } = await supabase
    .from('ticketing_settings')
    .select('key, value')
    .in('key', [SHIFT_TIMES_SETTING_KEY, SHIFT_LEGEND_SETTING_KEY]);

  const currentGlobalRaw = settingRows?.find((r) => r.key === SHIFT_TIMES_SETTING_KEY)?.value;
  const nextGlobal = parseGlobalShiftTimes(currentGlobalRaw);
  nextGlobal[shift_type] = { start: cleanStart, end: cleanEnd };

  const legendRaw = settingRows?.find((r) => r.key === SHIFT_LEGEND_SETTING_KEY)?.value;
  const currentLegend = parseShiftLegendSetting(legendRaw);
  const nextLegend = currentLegend.map((item) => {
    const code = String(item.code || '').toUpperCase();
    if (code === 'M1' || code === 'Q1' || code === 'T1') {
      return { ...item, shortDesc: `${nextGlobal.pagi.start} - ${nextGlobal.pagi.end}` };
    }
    if (code === 'M2' || code === 'Q2' || code === 'T2') {
      return { ...item, shortDesc: `${nextGlobal.malam.start} - ${nextGlobal.malam.end}` };
    }
    if (code === 'M1-2' || code === 'Q1-2' || code === 'T1-2') {
      return { ...item, shortDesc: `${nextGlobal.pagi.start} - ${nextGlobal.malam.end}` };
    }
    return item;
  });

  await supabase.from('ticketing_settings').upsert(
    [
      {
        key: SHIFT_TIMES_SETTING_KEY,
        value: nextGlobal,
        updated_at: new Date().toISOString(),
      },
      {
        key: SHIFT_LEGEND_SETTING_KEY,
        value: nextLegend,
        updated_at: new Date().toISOString(),
      },
    ],
    { onConflict: 'key' }
  );

  return { success: true };
}
