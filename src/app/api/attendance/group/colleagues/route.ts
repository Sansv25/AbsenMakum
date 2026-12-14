import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

interface ProfileRow {
  id: string;
  full_name: string | null;
  email: string | null;
  roles?: string[] | null;
  is_approved?: boolean | null;
}

async function queryApprovedProfilesViaNeonSql(
  excludeUserId: string
): Promise<ProfileRow[]> {
  const dbUrl = (
    process.env.DATABASE_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    ''
  ).trim();
  if (!dbUrl) return [];

  const host = new URL(dbUrl).hostname;
  const res = await fetch(`https://${host}/sql`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': dbUrl,
    },
    body: JSON.stringify({
      query: `
        SELECT id::text AS id, full_name, email, roles
        FROM public.profiles
        WHERE is_approved = true
          AND id <> $1::uuid
        ORDER BY full_name ASC NULLS LAST
      `,
      params: [excludeUserId],
    }),
  });

  if (!res.ok) return [];
  const json = (await res.json().catch(() => null)) as { rows?: ProfileRow[] } | null;
  return Array.isArray(json?.rows) ? json.rows : [];
}

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: myProfile } = await supabase
      .from('profiles')
      .select('full_name')
      .eq('id', user.id)
      .maybeSingle();

    const { data: rawProfiles } = await supabase
      .from('profiles')
      .select('id, full_name, email, roles, is_approved')
      .eq('is_approved', true)
      .neq('id', user.id)
      .order('full_name');

    let sourceRows: ProfileRow[] = Array.isArray(rawProfiles)
      ? (rawProfiles as ProfileRow[])
      : [];

    if (sourceRows.length === 0) {
      sourceRows = await queryApprovedProfilesViaNeonSql(user.id);
    }

    const colleagues = sourceRows
      .filter((p) => {
        if (!p.id || p.id === user.id) return false;
        const roles = Array.isArray(p.roles) ? p.roles : [];
        return roles.includes('magang');
      })
      .map((p) => ({
        id: p.id,
        full_name: p.full_name || p.email || 'Petugas',
        email: p.email || null,
      }));

    return NextResponse.json({
      currentUserId: user.id,
      currentUserName:
        (myProfile as { full_name?: string | null } | null)?.full_name ||
        user.user_metadata?.full_name ||
        user.email ||
        'Inisiator',
      colleagues,
    });
  } catch (err) {
    console.error('[api/attendance/group/colleagues] GET error:', err);
    return NextResponse.json(
      { error: 'Gagal memuat daftar rekan magang.' },
      { status: 500 }
    );
  }
}
