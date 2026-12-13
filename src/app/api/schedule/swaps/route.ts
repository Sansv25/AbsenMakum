import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getCurrentUserProfile } from '@/lib/data/profile';
import {
  SCHEDULE_ROSTER_SETTING_KEY,
  SHIFT_LEGEND_SETTING_KEY,
  getScheduleSettingKey,
  type MonthlyScheduleData,
} from '@/lib/schedule/types';
import {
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

  const requesterDate = String(body.requesterDate || '').trim();
  const targetDate = String(body.targetDate || '').trim();
  const requesterSection = body.requesterSection === 'freelance' ? 'freelance' : 'magang';
  const targetSection = body.targetSection === 'freelance' ? 'freelance' : 'magang';
  const requesterMemberId = String(body.requesterMemberId || '').trim();
  const requesterMemberName = String(body.requesterMemberName || '').trim();
  const targetMemberId = String(body.targetMemberId || '').trim();
  const targetMemberName = String(body.targetMemberName || '').trim();
  const reason = String(body.reason || '').trim().slice(0, 300);

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(requesterDate) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(targetDate) ||
    (!requesterMemberId && !requesterMemberName) ||
    (!targetMemberId && !targetMemberName)
  ) {
    return NextResponse.json(
      { error: 'Lengkapi tanggal, nama Anda di jadwal, dan rekan/tanggal tujuan.' },
      { status: 400 }
    );
  }

  const isSelfSameCell =
    requesterDate === targetDate &&
    requesterMemberId === targetMemberId &&
    requesterMemberName.toLowerCase() === targetMemberName.toLowerCase();
  if (isSelfSameCell) {
    return NextResponse.json(
      { error: 'Tanggal dan petugas tujuan tidak boleh sama persis dengan asal.' },
      { status: 400 }
    );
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
  const tgtMember = findMemberRowInSchedule(
    tgtSchedule,
    targetSection,
    targetMemberId,
    targetMemberName
  );

  if (!reqMember || !tgtMember) {
    return NextResponse.json(
      { error: 'Data petugas di Jadwal Piket tidak ditemukan.' },
      { status: 404 }
    );
  }

  const isAdminOrOwner = profile.isOwner || profile.isAdmin;
  if (!isAdminOrOwner) {
    const reqMatch = matchScheduleMemberToProfile(reqMember, profiles, customPhones);
    const tgtMatch = matchScheduleMemberToProfile(tgtMember, profiles, customPhones);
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
    const ownsTgt = isUserMatchedToMember(
      tgtMember,
      tgtMatch.matchedUserId,
      currentUserCtx,
      customPhones
    );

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
  const tgtCode = String(tgtMember.cells?.[targetDate] || '').trim().toUpperCase() || 'L';

  if (reqCode === 'L' && tgtCode === 'L') {
    return NextResponse.json(
      { error: 'Kedua jadwal asal dan tujuan sama-sama Libur (L). Pilih shift yang aktif.' },
      { status: 400 }
    );
  }

  const duplicatePending = existingSwaps.find(
    (s) =>
      s.status === 'pending' &&
      s.requesterMemberId === reqMember.id &&
      s.requesterDate === requesterDate &&
      s.targetMemberId === tgtMember.id &&
      s.targetDate === targetDate
  );

  if (duplicatePending) {
    return NextResponse.json(
      { error: 'Pengajuan tukar jadwal yang sama masih menunggu persetujuan Admin.' },
      { status: 409 }
    );
  }

  const tgtMatch = matchScheduleMemberToProfile(tgtMember, profiles, customPhones);
  const reqSectionActual = reqSchedule.freelanceRows.some((r) => r.id === reqMember.id)
    ? 'freelance'
    : 'magang';
  const tgtSectionActual = tgtSchedule.freelanceRows.some((r) => r.id === tgtMember.id)
    ? 'freelance'
    : 'magang';

  const newSwap: ScheduleSwapRequest = {
    id: `swap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    requesterUserId: profile.userId,
    requesterName: profile.fullName || profile.email || reqMember.name,
    requesterSection: reqSectionActual,
    requesterMemberId: reqMember.id,
    requesterMemberName: reqMember.name,
    requesterDate,
    requesterCode: reqCode,
    targetSection: tgtSectionActual,
    targetMemberId: tgtMember.id,
    targetMemberName: tgtMember.name,
    targetMatchedUserId: tgtMatch.matchedUserId,
    targetDate,
    targetCode: tgtCode,
    reason,
    status: 'pending',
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
    action?: 'approve' | 'reject' | 'cancel';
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

  if (!id || !['approve', 'reject', 'cancel'].includes(String(action))) {
    return NextResponse.json({ error: 'Parameter aksi tidak valid.' }, { status: 400 });
  }

  const swaps = await getScheduleSwaps(supabase);
  const idx = swaps.findIndex((s) => s.id === id);
  if (idx === -1) {
    return NextResponse.json({ error: 'Pengajuan tukar jadwal tidak ditemukan.' }, { status: 404 });
  }

  const targetSwap = swaps[idx];
  if (targetSwap.status !== 'pending') {
    return NextResponse.json(
      { error: `Pengajuan ini sudah berstatus "${targetSwap.status}".` },
      { status: 409 }
    );
  }

  const isAdminOrOwner = profile.isOwner || profile.isAdmin;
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

  const nowIso = new Date().toISOString();
  const reviewerName = profile.fullName || profile.email || 'Admin';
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

  return NextResponse.json({
    swap: updatedSwap,
    swaps: nextSwaps,
    updatedSchedules,
  });
}
