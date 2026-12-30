import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import { wakeBotGate } from '@/lib/cloudflare/bot-gate-client';
import { syncScheduleMonthsIfCalendarEnabled } from '@/lib/data/calendar-reminder';
import { resolveOriginFromHeaders } from '@/lib/url';
import {
  SCHEDULE_ROSTER_SETTING_KEY,
  SHIFT_LEGEND_SETTING_KEY,
  getScheduleSettingKey,
  type MonthlyScheduleData,
} from '@/lib/schedule/types';
import {
  appendScheduleAuditLog,
  findMemberRowInSchedule,
  getScheduleSwaps,
  isUserMatchedToMember,
  matchScheduleMemberToProfile,
  normalizeMonthlyScheduleRow,
  saveScheduleSwaps,
  type ProfileLookupRow,
  type ScheduleSwapRequest,
} from '@/lib/schedule/attendance-lock';

const PIKET_WA_REMINDER_SETTING_KEY = 'piket_wa_reminder_settings';

export async function GET() {
  const supabase = await createClient();
  const profile = await getCurrentUserProfile();
  if (!profile.userId || !profile.canAccessPiket) {
    return NextResponse.json({ error: 'Tidak memiliki akses.' }, { status: 403 });
  }

  const swaps = await getScheduleSwaps(supabase);
  return NextResponse.json({ swaps });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const profile = await getCurrentUserProfile();
  if (!profile.userId || !profile.canAccessPiket) {
    return NextResponse.json({ error: 'Tidak memiliki akses.' }, { status: 403 });
  }

  let body: {
    mode?: 'direct' | 'replace' | 'open';
    requesterSection?: 'magang' | 'freelance';
    requesterMemberId?: string;
    requesterMemberName?: string;
    requesterDate?: string;
    targetSection?: 'magang' | 'freelance';
    targetMemberId?: string;
    targetMemberName?: string;
    targetDate?: string;
    reason?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
  }

  const mode =
    body.mode === 'open' ? 'open' : body.mode === 'replace' ? 'replace' : 'direct';
  const requesterDate = String(body.requesterDate || '').trim();
  const targetDate =
    mode === 'direct' ? String(body.targetDate || '').trim() : requesterDate;
  const requesterSection = body.requesterSection === 'freelance' ? 'freelance' : 'magang';
  const targetSection = body.targetSection === 'freelance' ? 'freelance' : 'magang';
  const requesterMemberId = String(body.requesterMemberId || '').trim();
  const requesterMemberName = String(body.requesterMemberName || '').trim();
  const targetMemberId = String(body.targetMemberId || '').trim();
  const targetMemberName = String(body.targetMemberName || '').trim();
  const reason = String(body.reason || '').trim().slice(0, 300);

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(requesterDate) ||
    (!requesterMemberId && !requesterMemberName) ||
    (mode !== 'open' && (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || (!targetMemberId && !targetMemberName)))
  ) {
    return NextResponse.json(
      { error: 'Lengkapi tanggal dan nama petugas di jadwal terlebih dahulu.' },
      { status: 400 }
    );
  }

  if (mode === 'direct' || mode === 'replace') {
    const isSelfSameCell =
      requesterDate === targetDate &&
      requesterMemberId === targetMemberId &&
      requesterMemberName.toLowerCase() === targetMemberName.toLowerCase();
    if (isSelfSameCell) {
      return NextResponse.json(
        { error: 'Petugas asal dan tujuan/pengganti tidak boleh sama.' },
        { status: 400 }
      );
    }
  }

  const reqMonth = requesterDate.slice(0, 7);
  const tgtMonth = targetDate.slice(0, 7);
  const keys = Array.from(
    new Set([
      getScheduleSettingKey(reqMonth),
      getScheduleSettingKey(tgtMonth),
      SCHEDULE_ROSTER_SETTING_KEY,
      PIKET_WA_REMINDER_SETTING_KEY,
      SHIFT_LEGEND_SETTING_KEY,
    ])
  );

  const [{ data: settingsRows }, { data: profilesData }, existingSwaps] = await Promise.all([
    supabase.from('ticketing_settings').select('key, value').in('key', keys),
    supabase.from('profiles').select('id, full_name, email, phone, is_approved'),
    getScheduleSwaps(supabase),
  ]);

  const settingsMap = new Map(
    ((settingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value])
  );
  const rosterRaw = settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY);
  const profiles = (profilesData ?? []) as ProfileLookupRow[];

  const waVal = settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY) as
    | { customPhones?: Record<string, string> }
    | undefined;
  const customPhones = waVal?.customPhones || {};

  const reqSchedule = normalizeMonthlyScheduleRow(
    reqMonth,
    settingsMap.get(getScheduleSettingKey(reqMonth)),
    rosterRaw
  );
  const tgtSchedule =
    reqMonth === tgtMonth
      ? reqSchedule
      : normalizeMonthlyScheduleRow(
          tgtMonth,
          settingsMap.get(getScheduleSettingKey(tgtMonth)),
          rosterRaw
        );

  const reqMember = findMemberRowInSchedule(
    reqSchedule,
    requesterSection,
    requesterMemberId,
    requesterMemberName
  );
  const tgtMember =
    mode === 'direct'
      ? findMemberRowInSchedule(
          tgtSchedule,
          targetSection,
          targetMemberId,
          targetMemberName
        )
      : null;

  if (!reqMember || (mode === 'direct' && !tgtMember)) {
    return NextResponse.json(
      { error: 'Data petugas di Jadwal Piket tidak ditemukan.' },
      { status: 404 }
    );
  }

  const isAdminOrOwner = profile.isOwner || profile.isAdmin;
  if (!isAdminOrOwner) {
    const reqMatch = matchScheduleMemberToProfile(reqMember, profiles, customPhones);
    const tgtMatch = tgtMember
      ? matchScheduleMemberToProfile(tgtMember, profiles, customPhones)
      : { matchedUserId: null };
    const currentUserCtx = {
      userId: profile.userId,
      fullName: profile.fullName,
      email: profile.email,
      phone: profile.phone,
    };
    const ownsReq = isUserMatchedToMember(
      reqMember,
      reqMatch.matchedUserId,
      currentUserCtx,
      customPhones
    );
    const ownsTgt = tgtMember
      ? isUserMatchedToMember(
          tgtMember,
          tgtMatch.matchedUserId,
          currentUserCtx,
          customPhones
        )
      : false;

    if (!ownsReq && !ownsTgt) {
      return NextResponse.json(
        {
          error:
            'Anda hanya dapat mengajukan tukar jadwal untuk baris nama Anda sendiri di Jadwal Piket.',
        },
        { status: 403 }
      );
    }
  }

  const reqCode = String(reqMember.cells?.[requesterDate] || '').trim().toUpperCase() || 'L';
  const tgtCode = tgtMember
    ? String(tgtMember.cells?.[targetDate] || '').trim().toUpperCase() || 'L'
    : 'L';

  if ((mode === 'open' || mode === 'replace') && reqCode === 'L') {
    return NextResponse.json(
      { error: 'Pilih tanggal di mana terdapat shift aktif (bukan L/Libur) untuk digantikan/dilepas.' },
      { status: 400 }
    );
  }

  if (mode === 'direct' && reqCode === 'L' && tgtCode === 'L') {
    return NextResponse.json(
      { error: 'Kedua jadwal asal dan tujuan sama-sama Libur (L). Pilih shift yang aktif.' },
      { status: 400 }
    );
  }

  const duplicatePending = existingSwaps.find(
    (s) =>
      (s.status === 'pending' || s.status === 'open') &&
      s.requesterMemberId === reqMember.id &&
      s.requesterDate === requesterDate &&
      s.mode === mode &&
      (mode === 'open'
        ? true
        : s.targetMemberId === tgtMember?.id && s.targetDate === targetDate)
  );

  if (duplicatePending) {
    return NextResponse.json(
      { error: 'Pengajuan untuk jadwal yang sama masih aktif / menunggu persetujuan.' },
      { status: 409 }
    );
  }

  const tgtMatch = tgtMember
    ? matchScheduleMemberToProfile(tgtMember, profiles, customPhones)
    : { matchedUserId: null };
  const reqSectionActual = reqSchedule.freelanceRows.some((r) => r.id === reqMember.id)
    ? 'freelance'
    : 'magang';
  const tgtSectionActual = tgtMember
    ? tgtSchedule.freelanceRows.some((r) => r.id === tgtMember.id)
      ? 'freelance'
      : 'magang'
    : reqSectionActual;

  const newSwap: ScheduleSwapRequest = {
    id: `swap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    mode,
    requesterUserId: profile.userId,
    requesterName: profile.fullName || profile.email || reqMember.name,
    requesterSection: reqSectionActual,
    requesterMemberId: reqMember.id,
    requesterMemberName: reqMember.name,
    requesterDate,
    requesterCode: reqCode,
    targetSection: tgtSectionActual,
    targetMemberId: tgtMember ? tgtMember.id : '',
    targetMemberName: tgtMember ? tgtMember.name : 'Mencari Pengganti',
    targetMatchedUserId: tgtMatch.matchedUserId,
    targetDate,
    targetCode: tgtCode,
    reason,
    status: mode === 'open' ? 'open' : 'pending',
    createdAt: new Date().toISOString(),
  };

  const nextSwaps = [newSwap, ...existingSwaps];
  const saved = await saveScheduleSwaps(nextSwaps, supabase);
  if (!saved.success) {
    return NextResponse.json(
      { error: saved.error || 'Gagal menyimpan pengajuan tukar jadwal.' },
      { status: 500 }
    );
  }

  await appendScheduleAuditLog(
    {
      actorUserId: profile.userId,
      actorName: profile.fullName || profile.email || reqMember.name,
      category: 'swap',
      summary:
        mode === 'open'
          ? `Melepas shift ${reqMember.name} (${reqCode} pd ${requesterDate}) untuk cari pengganti terbuka`
          : mode === 'replace'
          ? `Mengajukan ganti petugas: ${reqMember.name} (${reqCode} pd ${requesterDate}) digantikan ${tgtMember?.name}`
          : `Mengajukan tukar jadwal ${reqMember.name} (${reqCode}, ${requesterDate}) ⇄ ${tgtMember?.name} (${tgtCode}, ${targetDate})`,
    },
    supabase
  );

  await wakeBotGate({ bumpSchedule: true, reason: 'schedule_swap_create' }).catch(() => {});

  return NextResponse.json({ swap: newSwap, swaps: nextSwaps });
}

export async function PATCH(request: Request) {
  const supabase = await createClient();
  const profile = await getCurrentUserProfile();
  if (!profile.userId || !profile.canAccessPiket) {
    return NextResponse.json({ error: 'Tidak memiliki akses.' }, { status: 403 });
  }

  let body: {
    id?: string;
    action?: 'approve' | 'reject' | 'cancel' | 'claim_open';
    reviewNote?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Payload tidak valid.' }, { status: 400 });
  }

  const id = String(body.id || '').trim();
  const action = body.action;
  const reviewNote = String(body.reviewNote || '').trim().slice(0, 250);

  if (!id || !['approve', 'reject', 'cancel', 'claim_open'].includes(String(action))) {
    return NextResponse.json({ error: 'Parameter aksi tidak valid.' }, { status: 400 });
  }

  const swaps = await getScheduleSwaps(supabase);
  const idx = swaps.findIndex((s) => s.id === id);
  if (idx === -1) {
    return NextResponse.json({ error: 'Pengajuan tukar jadwal tidak ditemukan.' }, { status: 404 });
  }

  const targetSwap = swaps[idx];
  const isAdminOrOwner = profile.isOwner || profile.isAdmin;
  const nowIso = new Date().toISOString();
  const actorName = profile.fullName || profile.email || 'Petugas';

  if (action === 'claim_open') {
    if (targetSwap.status !== 'open') {
      return NextResponse.json(
        { error: 'Shift terbuka ini sudah diambil atau ditutup.' },
        { status: 409 }
      );
    }

    const reqMonth = targetSwap.requesterDate.slice(0, 7);
    const schedKey = getScheduleSettingKey(reqMonth);
    const [{ data: settingsRows }, { data: profilesData }] = await Promise.all([
      supabase
        .from('ticketing_settings')
        .select('key, value')
        .in('key', [schedKey, SCHEDULE_ROSTER_SETTING_KEY, PIKET_WA_REMINDER_SETTING_KEY]),
      supabase.from('profiles').select('id, full_name, email, phone, is_approved'),
    ]);

    const settingsMap = new Map(
      ((settingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value])
    );
    const schedule = normalizeMonthlyScheduleRow(
      reqMonth,
      settingsMap.get(schedKey),
      settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY)
    );
    const profiles = (profilesData ?? []) as ProfileLookupRow[];
    const waVal = settingsMap.get(PIKET_WA_REMINDER_SETTING_KEY) as
      | { customPhones?: Record<string, string> }
      | undefined;
    const customPhones = waVal?.customPhones || {};

    const allWithSec = [
      ...schedule.magangRows.map((m) => ({ sec: 'magang' as const, m })),
      ...schedule.freelanceRows.map((m) => ({ sec: 'freelance' as const, m })),
    ];
    const currentUserCtx = {
      userId: profile.userId,
      fullName: profile.fullName,
      email: profile.email,
      phone: profile.phone,
    };
    const claimerEntry = allWithSec.find(({ m }) => {
      const match = matchScheduleMemberToProfile(m, profiles, customPhones);
      return isUserMatchedToMember(m, match.matchedUserId, currentUserCtx, customPhones);
    });

    if (!claimerEntry) {
      return NextResponse.json(
        {
          error:
            'Akun Anda belum terhubung ke baris petugas di Jadwal Piket. Minta Admin menghubungkan email Anda di jadwal.',
        },
        { status: 400 }
      );
    }

    if (claimerEntry.m.id === targetSwap.requesterMemberId) {
      return NextResponse.json(
        { error: 'Anda tidak bisa mengambil shift yang Anda lepas sendiri.' },
        { status: 400 }
      );
    }

    const claimerCode =
      String(claimerEntry.m.cells?.[targetSwap.requesterDate] || '')
        .trim()
        .toUpperCase() || 'L';

    const claimedSwap: ScheduleSwapRequest = {
      ...targetSwap,
      targetSection: claimerEntry.sec,
      targetMemberId: claimerEntry.m.id,
      targetMemberName: claimerEntry.m.name,
      targetMatchedUserId: profile.userId,
      targetDate: targetSwap.requesterDate,
      targetCode: claimerCode,
      status: 'pending',
    };

    const nextSwaps = swaps.map((s, i) => (i === idx ? claimedSwap : s));
    const saved = await saveScheduleSwaps(nextSwaps, supabase);
    if (!saved.success) {
      return NextResponse.json({ error: saved.error || 'Gagal menyimpan.' }, { status: 500 });
    }

    await appendScheduleAuditLog(
      {
        actorUserId: profile.userId,
        actorName,
        category: 'swap',
        summary: `${claimerEntry.m.name} mengambil shift terbuka milik ${targetSwap.requesterMemberName} (${targetSwap.requesterCode} pd ${targetSwap.requesterDate})`,
      },
      supabase
    );

    return NextResponse.json({ swap: claimedSwap, swaps: nextSwaps, updatedSchedules: [] });
  }

  if (targetSwap.status !== 'pending' && targetSwap.status !== 'open') {
    return NextResponse.json(
      { error: `Pengajuan ini sudah berstatus "${targetSwap.status}".` },
      { status: 409 }
    );
  }

  if (action === 'approve' && targetSwap.status === 'open') {
    return NextResponse.json(
      { error: 'Belum ada petugas pengganti yang mengambil shift terbuka ini.' },
      { status: 400 }
    );
  }

  if (action === 'approve' || action === 'reject') {
    if (!isAdminOrOwner) {
      return NextResponse.json(
        { error: 'Hanya Admin atau Owner yang dapat menyetujui/menolak tukar jadwal.' },
        { status: 403 }
      );
    }
  } else if (action === 'cancel') {
    if (!isAdminOrOwner && targetSwap.requesterUserId !== profile.userId) {
      return NextResponse.json(
        { error: 'Anda hanya dapat membatalkan pengajuan Anda sendiri.' },
        { status: 403 }
      );
    }
  }

  const reviewerName = actorName;
  const updatedSchedules: MonthlyScheduleData[] = [];

  if (action === 'approve') {
    const reqMonth = targetSwap.requesterDate.slice(0, 7);
    const tgtMonth = targetSwap.targetDate.slice(0, 7);
    const keys = Array.from(
      new Set([
        getScheduleSettingKey(reqMonth),
        getScheduleSettingKey(tgtMonth),
        SCHEDULE_ROSTER_SETTING_KEY,
      ])
    );

    const { data: settingsRows } = await supabase
      .from('ticketing_settings')
      .select('key, value')
      .in('key', keys);

    const settingsMap = new Map(
      ((settingsRows ?? []) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value])
    );
    const rosterRaw = settingsMap.get(SCHEDULE_ROSTER_SETTING_KEY);

    const reqSchedule = normalizeMonthlyScheduleRow(
      reqMonth,
      settingsMap.get(getScheduleSettingKey(reqMonth)),
      rosterRaw
    );
    const tgtSchedule =
      reqMonth === tgtMonth
        ? reqSchedule
        : normalizeMonthlyScheduleRow(
            tgtMonth,
            settingsMap.get(getScheduleSettingKey(tgtMonth)),
            rosterRaw
          );

    const reqMember = findMemberRowInSchedule(
      reqSchedule,
      targetSwap.requesterSection,
      targetSwap.requesterMemberId,
      targetSwap.requesterMemberName
    );
    const tgtMember = findMemberRowInSchedule(
      tgtSchedule,
      targetSwap.targetSection,
      targetSwap.targetMemberId,
      targetSwap.targetMemberName
    );

    if (!reqMember || !tgtMember) {
      return NextResponse.json(
        { error: 'Petugas pada Jadwal Piket tidak lagi ditemukan untuk ditukar.' },
        { status: 404 }
      );
    }

    const liveReqCode = String(reqMember.cells?.[targetSwap.requesterDate] || '').trim().toUpperCase();
    const liveTgtCode = String(tgtMember.cells?.[targetSwap.targetDate] || '').trim().toUpperCase();

    const nextReqCells = { ...(reqMember.cells || {}) };
    const nextTgtCells =
      reqMember === tgtMember ? nextReqCells : { ...(tgtMember.cells || {}) };

    if (targetSwap.mode === 'replace' || targetSwap.mode === 'open') {
      // Penggantian satu arah: petugas asal menjadi Libur (L), pengganti mengambil shift asal
      delete nextReqCells[targetSwap.requesterDate];
      if (!liveReqCode || liveReqCode === 'L') {
        delete nextTgtCells[targetSwap.targetDate];
      } else {
        nextTgtCells[targetSwap.targetDate] = liveReqCode;
      }
    } else {
      // Tukar jadwal 2 arah: saling menukar kode shift masing-masing
      if (!liveTgtCode || liveTgtCode === 'L') {
        delete nextReqCells[targetSwap.requesterDate];
      } else {
        nextReqCells[targetSwap.requesterDate] = liveTgtCode;
      }

      if (!liveReqCode || liveReqCode === 'L') {
        delete nextTgtCells[targetSwap.targetDate];
      } else {
        nextTgtCells[targetSwap.targetDate] = liveReqCode;
      }
    }

    reqMember.cells = nextReqCells;
    tgtMember.cells = nextTgtCells;

    reqSchedule.updatedAt = nowIso;
    reqSchedule.updatedBy = reviewerName;
    if (tgtSchedule !== reqSchedule) {
      tgtSchedule.updatedAt = nowIso;
      tgtSchedule.updatedBy = reviewerName;
    }

    const toSave = reqMonth === tgtMonth ? [reqSchedule] : [reqSchedule, tgtSchedule];
    for (const sched of toSave) {
      const { error: saveErr } = await supabase.from('ticketing_settings').upsert({
        key: getScheduleSettingKey(sched.month),
        value: sched,
        updated_at: nowIso,
      });
      if (saveErr) {
        return NextResponse.json(
          { error: `Gagal memperbarui jadwal bulan ${sched.month}: ${saveErr.message}` },
          { status: 500 }
        );
      }
      updatedSchedules.push(sched);
    }
  }

  const nextStatus =
    action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'cancelled';

  const updatedSwap: ScheduleSwapRequest = {
    ...targetSwap,
    status: nextStatus,
    reviewedBy: profile.userId,
    reviewedByName: reviewerName,
    reviewedAt: nowIso,
    reviewNote: reviewNote || null,
  };

  const nextSwaps = swaps.map((s, i) => (i === idx ? updatedSwap : s));
  const saved = await saveScheduleSwaps(nextSwaps, supabase);
  if (!saved.success) {
    return NextResponse.json(
      { error: saved.error || 'Gagal memperbarui status tukar jadwal.' },
      { status: 500 }
    );
  }

  const swapChanges =
    action === 'approve'
      ? targetSwap.mode === 'replace' || targetSwap.mode === 'open'
        ? [
            {
              dateStr: targetSwap.requesterDate,
              memberName: targetSwap.requesterMemberName,
              fromCode: targetSwap.requesterCode,
              toCode: 'L',
            },
            {
              dateStr: targetSwap.requesterDate,
              memberName: targetSwap.targetMemberName || '-',
              fromCode: 'L',
              toCode: targetSwap.requesterCode,
            },
          ]
        : Array.from(
            new Set([targetSwap.requesterDate, targetSwap.targetDate].filter(Boolean))
          ).flatMap((d) => {
            const list: Array<{
              dateStr: string;
              memberName: string;
              fromCode: string;
              toCode: string;
            }> = [];
            if (d === targetSwap.requesterDate) {
              list.push({
                dateStr: d,
                memberName: targetSwap.requesterMemberName,
                fromCode: targetSwap.requesterCode,
                toCode: targetSwap.targetCode || 'L',
              });
            }
            if (d === targetSwap.targetDate && targetSwap.targetMemberName) {
              list.push({
                dateStr: d,
                memberName: targetSwap.targetMemberName,
                fromCode: targetSwap.targetCode || 'L',
                toCode: targetSwap.requesterCode,
              });
            }
            return list;
          })
      : [];

  const swapDates = Array.from(
    new Set(
      (swapChanges.length > 0
        ? swapChanges.map((c) => c.dateStr)
        : [targetSwap.requesterDate, targetSwap.targetDate]
      ).filter(Boolean)
    )
  ).sort();

  await appendScheduleAuditLog(
    {
      actorUserId: profile.userId,
      actorName: reviewerName,
      category: 'swap',
      month: targetSwap.requesterDate.slice(0, 7),
      ...(swapDates.length > 0 ? { dates: swapDates } : {}),
      ...(swapChanges.length > 0 ? { changes: swapChanges } : {}),
      summary:
        action === 'approve'
          ? targetSwap.mode === 'replace' || targetSwap.mode === 'open'
            ? `Menyetujui ganti petugas: ${targetSwap.requesterMemberName} (${targetSwap.requesterCode}, ${targetSwap.requesterDate}) digantikan ${targetSwap.targetMemberName}`
            : `Menyetujui tukar jadwal ${targetSwap.requesterMemberName} (${targetSwap.requesterCode}, ${targetSwap.requesterDate}) ⇄ ${targetSwap.targetMemberName} (${targetSwap.targetCode}, ${targetSwap.targetDate})`
          : action === 'reject'
          ? `Menolak pengajuan jadwal ${targetSwap.requesterMemberName} (${targetSwap.requesterDate})`
          : `Membatalkan pengajuan jadwal ${targetSwap.requesterMemberName} (${targetSwap.requesterDate})`,
    },
    supabase
  );

  await wakeBotGate({ bumpSchedule: true, reason: 'schedule_swap_patch' }).catch(() => {});
  if (action === 'approve' && updatedSchedules.length > 0) {
    await syncScheduleMonthsIfCalendarEnabled(
      updatedSchedules.map((s) => s.month),
      supabase,
      resolveOriginFromHeaders(request.headers, request.url),
      {
        onlyDates: swapDates.length > 0 ? swapDates : undefined,
        expectedUpdatedAt: nowIso,
      }
    );
  }

  return NextResponse.json({
    swap: updatedSwap,
    swaps: nextSwaps,
    updatedSchedules,
  });
}
