-- ==============================================================================
-- Migration: Neon-compatible RLS policies & RPC functions (Hybrid Supabase Auth + Neon DB)
-- Jalankan hanya pada database Neon (tidak memerlukan schema auth.users / storage.*)
-- ==============================================================================

-- 1. Policies tambahan pada public.profiles agar user baru dapat membuat baris profilnya
--    (pengganti trigger auth.users) dan Admin/Owner dapat menghapus baris profil user non-owner
DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own" ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = id OR public.is_master(auth.uid()));

DROP POLICY IF EXISTS "profiles_delete_admin" ON public.profiles;
CREATE POLICY "profiles_delete_admin" ON public.profiles
  FOR DELETE USING (public.is_master(auth.uid()) AND NOT public.is_owner(id));

-- 2. RPC: claim_attendance_officer
CREATE OR REPLACE FUNCTION public.claim_attendance_officer(
  target_attendance_id uuid
) RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  caller_id uuid := auth.uid();
  curr_att record;
  other_count int;
BEGIN
  IF caller_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Tidak terautentikasi');
  END IF;

  SELECT * INTO curr_att FROM public.attendances WHERE id = target_attendance_id;
  IF curr_att.id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Data absensi tidak ditemukan');
  END IF;

  IF curr_att.is_locked AND NOT public.is_master(caller_id) THEN
    RETURN json_build_object('success', false, 'error', 'Absensi telah dikunci');
  END IF;

  SELECT count(*) INTO other_count
  FROM public.attachments
  WHERE attendance_id = target_attendance_id AND user_id != caller_id;

  IF other_count > 0 AND NOT public.is_master(caller_id) THEN
    RETURN json_build_object('success', false, 'error', 'Absensi telah diisi oleh rekan petugas lain');
  END IF;

  UPDATE public.attendances
  SET user_id = caller_id,
      updated_at = now()
  WHERE id = target_attendance_id;

  RETURN json_build_object('success', true, 'user_id', caller_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.claim_attendance_officer(uuid) TO authenticated;

-- 3. RPC: get_system_storage_stats (storage fisik tetap di Supabase, db size langsung dari Neon)
CREATE OR REPLACE FUNCTION public.get_system_storage_stats()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  caller_id uuid := auth.uid();
  db_size_bytes bigint := 0;
  storage_file_count bigint := 0;
  storage_size_bytes bigint := 0;
  attendances_count bigint := 0;
  attachments_count bigint := 0;
  profiles_count bigint := 0;
  foto_mulai_count bigint := 0;
  foto_selesai_count bigint := 0;
  foto_aktivitas_count bigint := 0;
  foto_ticket_count bigint := 0;
BEGIN
  IF NOT public.is_master(caller_id) THEN
    RETURN json_build_object('success', false, 'error', 'Hanya Akun Master yang diizinkan melihat metrik sistem.');
  END IF;

  SELECT pg_database_size(current_database()) INTO db_size_bytes;
  SELECT count(*) INTO attendances_count FROM public.attendances;
  SELECT count(*) INTO attachments_count FROM public.attachments;
  SELECT count(*) INTO profiles_count FROM public.profiles;

  storage_file_count := attachments_count;
  storage_size_bytes := storage_file_count * 327680;

  SELECT count(*) INTO foto_mulai_count FROM public.attachments WHERE kind = 'mulai';
  SELECT count(*) INTO foto_selesai_count FROM public.attachments WHERE kind = 'selesai';
  SELECT count(*) INTO foto_aktivitas_count FROM public.attachments WHERE kind = 'aktivitas';
  SELECT count(*) INTO foto_ticket_count FROM public.attachments WHERE kind = 'ticket';

  RETURN json_build_object(
    'success', true,
    'db_size_bytes', db_size_bytes,
    'db_limit_bytes', 536870912,
    'storage_size_bytes', storage_size_bytes,
    'storage_limit_bytes', 1073741824,
    'storage_file_count', storage_file_count,
    'attendances_count', attendances_count,
    'attachments_count', attachments_count,
    'profiles_count', profiles_count,
    'breakdown', json_build_object(
      'mulai', foto_mulai_count,
      'selesai', foto_selesai_count,
      'aktivitas', foto_aktivitas_count,
      'ticket', foto_ticket_count
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_system_storage_stats() TO authenticated;

-- 4. Admin user RPCs pada public.profiles
CREATE OR REPLACE FUNCTION public.admin_get_users()
RETURNS TABLE (
  id uuid,
  email text,
  role public.user_role,
  roles text[],
  full_name text,
  phone text,
  description text,
  is_approved boolean,
  exclude_from_recap boolean,
  created_at timestamptz,
  last_sign_in_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_master(auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.email,
    p.role,
    COALESCE(p.roles, ARRAY['magang']::text[]),
    p.full_name,
    p.phone,
    p.description,
    p.is_approved,
    p.exclude_from_recap,
    p.created_at,
    p.updated_at AS last_sign_in_at
  FROM public.profiles p
  ORDER BY p.created_at ASC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_get_users() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_approve_user(target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_master(auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  UPDATE public.profiles
  SET is_approved = true,
      updated_at = now()
  WHERE id = target_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_approve_user(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_user_role(
  target_user_id uuid,
  target_role public.user_role
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_master(auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  UPDATE public.profiles
  SET role = target_role,
      updated_at = now()
  WHERE id = target_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_set_user_role(uuid, public.user_role) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_user_profile(
  target_user_id uuid,
  new_full_name text,
  new_phone text,
  new_role public.user_role,
  set_approved boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_master(auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  UPDATE public.profiles
  SET full_name = NULLIF(trim(new_full_name), ''),
      phone = NULLIF(trim(new_phone), ''),
      role = new_role,
      is_approved = set_approved,
      updated_at = now()
  WHERE id = target_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_update_user_profile(uuid, text, text, public.user_role, boolean) TO authenticated;
