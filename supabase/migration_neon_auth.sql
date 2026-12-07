-- ==============================================================================
-- Migration: Neon Managed Better Auth integration on Neon `migration` branch
-- Jalankan hanya pada database Neon (memerlukan schema `neon_auth`)
-- ==============================================================================

-- 1. Cek apakah email sudah terdaftar di Neon Auth (untuk validasi /register)
--    User lama dari Supabase yang belum membuat akun Neon Auth tetap boleh daftar.
CREATE OR REPLACE FUNCTION public.check_email_registered(check_email text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, neon_auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM neon_auth."user"
    WHERE lower(email) = lower(trim(check_email))
  );
$$;

GRANT EXECUTE ON FUNCTION public.check_email_registered(text) TO anonymous, authenticated;

-- 2. Pastikan FK yang merujuk public.profiles(id) mendukung ON UPDATE CASCADE
--    sehingga migrasi UUID lama -> UUID Neon Auth berjalan atomik tanpa error FK.
ALTER TABLE public.attendance_feed
  DROP CONSTRAINT IF EXISTS attendance_feed_user_id_fkey,
  ADD CONSTRAINT attendance_feed_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.profiles(id)
    ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE public.group_attendance_members
  DROP CONSTRAINT IF EXISTS group_attendance_members_user_id_fkey,
  ADD CONSTRAINT group_attendance_members_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.profiles(id)
    ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE public.group_attendance_sessions
  DROP CONSTRAINT IF EXISTS group_attendance_sessions_initiator_id_fkey,
  ADD CONSTRAINT group_attendance_sessions_initiator_id_fkey
    FOREIGN KEY (initiator_id) REFERENCES public.profiles(id)
    ON UPDATE CASCADE ON DELETE CASCADE;

-- 3. Rekonsiliasi profil & data historis user lama (berdasarkan email terverifikasi)
--    serta sinkronisasi role admin Neon Auth untuk Master/Admin/Owner.
CREATE OR REPLACE FUNCTION public.reconcile_neon_profile()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, neon_auth, pg_temp
AS $$
DECLARE
  caller_id uuid := auth.uid();
  nu record;
  old_prof record;
  is_admin_user boolean := false;
BEGIN
  IF caller_id IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'Unauthenticated');
  END IF;

  SELECT id, email, "emailVerified", name, role
  INTO nu
  FROM neon_auth."user"
  WHERE id = caller_id;

  IF nu.id IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'Neon auth user not found');
  END IF;

  -- Cari profil lama dengan email sama tetapi UUID berbeda (migrasi dari Supabase)
  SELECT *
  INTO old_prof
  FROM public.profiles
  WHERE lower(email) = lower(nu.email)
    AND id <> caller_id
  ORDER BY created_at ASC
  LIMIT 1;

  IF old_prof.id IS NOT NULL AND (nu."emailVerified" IS TRUE OR lower(nu.email) = 'madesanjaya255@gmail.com') THEN
    -- Jika kebetulan sudah ada stub kosong dengan id = caller_id, hapus stub terlebih dahulu
    DELETE FROM public.profiles WHERE id = caller_id;

    -- Pindahkan tabel anak yang tidak memiliki FK langsung ke profiles
    DELETE FROM public.shift_settings s
    WHERE s.user_id = old_prof.id
      AND EXISTS (
        SELECT 1 FROM public.shift_settings s2
        WHERE s2.user_id = caller_id AND s2.shift_type = s.shift_type
      );
    UPDATE public.shift_settings SET user_id = caller_id WHERE user_id = old_prof.id;

    DELETE FROM public.holidays h
    WHERE h.user_id = old_prof.id
      AND EXISTS (
        SELECT 1 FROM public.holidays h2
        WHERE h2.user_id = caller_id AND h2.holiday_date = h.holiday_date
      );
    UPDATE public.holidays SET user_id = caller_id WHERE user_id = old_prof.id;

    UPDATE public.attendances SET user_id = caller_id WHERE user_id = old_prof.id;
    UPDATE public.attachments SET user_id = caller_id WHERE user_id = old_prof.id;
    UPDATE public.more_apps
      SET allowed_user_ids = array_replace(allowed_user_ids, old_prof.id, caller_id)
      WHERE old_prof.id = ANY(allowed_user_ids);

    -- Update primary key profiles (otomatis cascade ke attendance_feed & group_attendance_*)
    UPDATE public.profiles
    SET id = caller_id,
        full_name = COALESCE(NULLIF(trim(full_name), ''), NULLIF(trim(nu.name), '')),
        updated_at = now()
    WHERE id = old_prof.id;
  END IF;

  -- Sinkronisasi role 'admin' di neon_auth.user jika user adalah Owner/Admin/Master
  SELECT (
    lower(nu.email) = 'madesanjaya255@gmail.com'
    OR COALESCE(p.role = 'master', false)
    OR COALESCE('owner' = ANY(p.roles), false)
    OR COALESCE('admin' = ANY(p.roles), false)
  )
  INTO is_admin_user
  FROM public.profiles p
  WHERE p.id = caller_id;

  IF COALESCE(is_admin_user, lower(nu.email) = 'madesanjaya255@gmail.com') THEN
    UPDATE neon_auth."user"
    SET role = 'admin'
    WHERE id = caller_id AND COALESCE(role, '') <> 'admin';
  END IF;

  RETURN json_build_object('ok', true, 'user_id', caller_id, 'migrated_from', old_prof.id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.reconcile_neon_profile() TO authenticated;

-- 4. Perbarui admin_get_users agar mengambil created_at/sesi terbaru bila tersedia di neon_auth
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
SET search_path = public, neon_auth, pg_temp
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
    COALESCE(
      (SELECT max(s."updatedAt") FROM neon_auth.session s WHERE s."userId" = p.id),
      p.updated_at
    ) AS last_sign_in_at
  FROM public.profiles p
  ORDER BY p.created_at ASC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_get_users() TO authenticated;
