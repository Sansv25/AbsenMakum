import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { toWhatsAppNumber } from '@/lib/phone';
import {
  getPiketWaReminderSettings,
  isUsableWaNumber,
} from '@/lib/data/piket-reminder';
import { getScheduleSettingKey, type MonthlyScheduleData } from '@/lib/schedule/types';
import { todayWITA } from '@/lib/dates';

export const dynamic = 'force-dynamic';

function escapeCsvCell(val: string): string {
  const safe = val.replace(/\r?\n/g, ' ').trim();
  if (/[",]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeVcardValue(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, ' ')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .trim();
}

export async function GET(request: NextRequest) {
  try {
    const profile = await getCurrentUserProfile();
    if (!profile.canManageSettings) {
      return NextResponse.json(
        { error: 'Hanya Owner atau Admin yang dapat mengunduh kontak petugas.' },
        { status: 403 }
      );
    }

    const format = (request.nextUrl.searchParams.get('format') || 'vcf').toLowerCase();
    const supabase = await createClient();
    const yearMonth = todayWITA().slice(0, 7);
    const scheduleKey = getScheduleSettingKey(yearMonth);

    const [{ data: profilesData }, settings, { data: schedRow }] = await Promise.all([
      supabase
        .from('profiles')
        .select('id, full_name, email, phone, roles, is_approved')
        .order('full_name', { ascending: true }),
      getPiketWaReminderSettings(supabase),
      supabase
        .from('ticketing_settings')
        .select('value')
        .eq('key', scheduleKey)
        .maybeSingle(),
    ]);

    type ContactEntry = {
      displayName: string;
      vcardName: string;
      phone: string; // 628...
      roleLabel: string;
    };

    const byPhone = new Map<string, ContactEntry>();

    for (const p of profilesData || []) {
      const wa = toWhatsAppNumber(p.phone);
      if (!isUsableWaNumber(wa)) continue;
      const roles = Array.isArray(p.roles) ? (p.roles as string[]) : [];
      const roleLabel = roles.length > 0 ? roles.join('/') : 'petugas';
      const displayName = (p.full_name || p.email || wa).trim();
      byPhone.set(wa, {
        displayName,
        vcardName: `${displayName} (ICONNET)`,
        phone: wa,
        roleLabel,
      });
    }

    // Sertakan juga nomor custom dari jadwal /schedule bila belum ada di profiles
    const schedVal = schedRow?.value as Partial<MonthlyScheduleData> | null;
    const allSchedMembers = [
      ...(Array.isArray(schedVal?.magangRows) ? schedVal.magangRows : []),
      ...(Array.isArray(schedVal?.freelanceRows) ? schedVal.freelanceRows : []),
    ];
    const memberNameById = new Map<string, string>();
    for (const m of allSchedMembers) {
      if (m?.id && m?.name) {
        memberNameById.set(m.id, m.name);
      }
    }

    for (const [key, rawPhone] of Object.entries(settings.customPhones || {})) {
      const wa = toWhatsAppNumber(rawPhone);
      if (!isUsableWaNumber(wa) || byPhone.has(wa)) continue;
      const resolvedName = memberNameById.get(key) || key;
      byPhone.set(wa, {
        displayName: resolvedName,
        vcardName: `${resolvedName} (ICONNET)`,
        phone: wa,
        roleLabel: 'schedule',
      });
    }

    const contacts = Array.from(byPhone.values()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'id')
    );

    if (format === 'csv') {
      const lines = ['Whatsapp,Name,Variable'];
      for (const c of contacts) {
        lines.push(
          [
            escapeCsvCell(c.phone),
            escapeCsvCell(c.displayName),
            escapeCsvCell(`ICONNET|${c.roleLabel}`),
          ].join(',')
        );
      }
      return new NextResponse(lines.join('\r\n'), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="Kontak-Petugas-ICONNET-Fonnte.csv"',
          'Cache-Control': 'no-store',
        },
      });
    }

    const vcardBlocks = contacts.map((c) =>
      [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `FN:${escapeVcardValue(c.vcardName)}`,
        `N:;${escapeVcardValue(c.vcardName)};;;`,
        'ORG:ICONNET Magang & Piket',
        `TITLE:${escapeVcardValue(c.roleLabel)}`,
        `TEL;TYPE=CELL,VOICE:+${c.phone}`,
        'END:VCARD',
      ].join('\r\n')
    );

    return new NextResponse(vcardBlocks.join('\r\n'), {
      status: 200,
      headers: {
        'Content-Type': 'text/vcard; charset=utf-8',
        'Content-Disposition': 'attachment; filename="Kontak-Petugas-ICONNET.vcf"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Gagal mengekspor kontak petugas';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
