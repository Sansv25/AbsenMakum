-- Migration: Pastikan reconcile_neon_profile ikut memigrasikan piket_schedule_*, tickets, evidence_files, dan more_apps
CREATE OR REPLACE FUNCTION public.reconcile_neon_profile()
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'neon_auth', 'pg_temp'
AS $function$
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

  SELECT *
  INTO old_prof
  FROM public.profiles
  WHERE lower(email) = lower(nu.email)
    AND id <> caller_id
  ORDER BY created_at ASC
  LIMIT 1;

  IF old_prof.id IS NOT NULL AND (nu."emailVerified" IS TRUE OR lower(nu.email) = 'madesanjaya255@gmail.com') THEN
    DELETE FROM public.profiles WHERE id = caller_id;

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
    UPDATE public.attendances SET locked_by = caller_id WHERE locked_by = old_prof.id;
    UPDATE public.attachments SET user_id = caller_id WHERE user_id = old_prof.id;
    UPDATE public.tickets SET created_by = caller_id WHERE created_by = old_prof.id;
    UPDATE public.evidence_files SET user_id = caller_id WHERE user_id = old_prof.id;
    UPDATE public.more_apps SET created_by = caller_id WHERE created_by = old_prof.id;
    UPDATE public.more_apps
      SET allowed_user_ids = array_replace(allowed_user_ids, old_prof.id, caller_id)
      WHERE old_prof.id = ANY(allowed_user_ids);

    UPDATE public.ticketing_settings
    SET value = replace(value::text, old_prof.id::text, caller_id::text)::jsonb,
        updated_at = now()
    WHERE key LIKE 'piket_schedule_%'
      AND value::text LIKE '%' || old_prof.id::text || '%';

    UPDATE public.profiles
    SET id = caller_id,
        full_name = COALESCE(NULLIF(trim(full_name), ''), NULLIF(trim(nu.name), '')),
        updated_at = now()
    WHERE id = old_prof.id;
  END IF;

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
$function$;
