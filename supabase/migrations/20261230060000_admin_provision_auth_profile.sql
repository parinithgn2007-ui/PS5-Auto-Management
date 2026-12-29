-- PS-5 Migration 14: trusted administrator-only profile provisioning for
-- pre-existing Supabase Auth users (for example Police accounts created in
-- Authentication -> Users without a public.profiles row).
-- Preserves Admin-only role assignment via admin_set_user_role and never writes user_roles.

CREATE OR REPLACE FUNCTION public.admin_provision_user_profile(
  p_admin_user_id uuid,
  p_target_user_id uuid,
  p_display_name text DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_user record;
  v_existing public.profiles%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_clean_name text;
  v_clean_email text;
  v_clean_phone text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target Auth user UUID is required';
  END IF;

  SELECT p.* INTO v_existing FROM public.profiles p WHERE p.id = p_target_user_id;
  IF FOUND THEN
    RETURN v_existing;
  END IF;

  SELECT u.id, u.email, u.phone, u.raw_user_meta_data
  INTO v_auth_user
  FROM auth.users u
  WHERE u.id = p_target_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target Supabase Auth user not found';
  END IF;

  v_clean_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(v_auth_user.email, ''))), '');
  v_clean_phone := NULLIF(pg_catalog.btrim(COALESCE(v_auth_user.phone, '')), '');
  v_clean_name := COALESCE(
    NULLIF(pg_catalog.btrim(COALESCE(p_display_name, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(v_auth_user.raw_user_meta_data ->> 'full_name', '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(v_auth_user.raw_user_meta_data ->> 'display_name', '')), ''),
    NULLIF(pg_catalog.split_part(COALESCE(v_clean_email, ''), '@', 1), ''),
    'PS-5 Official'
  );

  INSERT INTO public.profiles (id, display_name, phone, email, account_status)
  VALUES (p_target_user_id, v_clean_name, v_clean_phone, v_clean_email, 'active')
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_profile;

  IF v_profile.id IS NULL THEN
    SELECT p.* INTO v_profile FROM public.profiles p WHERE p.id = p_target_user_id;
    RETURN v_profile;
  END IF;

  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES (
    p_admin_user_id,
    'admin',
    'profile.admin_provisioned',
    'profiles',
    p_target_user_id,
    pg_catalog.jsonb_build_object('account_status', 'active')
  );

  RETURN v_profile;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_provision_user_profile(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_provision_user_profile(uuid, uuid, text) TO service_role;
