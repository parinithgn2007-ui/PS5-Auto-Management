-- PS-5 Migration 12: trusted public registration provisioning RPC.
-- Callable strictly by service_role from the register-account Edge Function.
-- Only permits initial canonical roles 'driver' and 'passenger'. Never permits
-- self-registration as 'admin' or 'police'.

CREATE OR REPLACE FUNCTION public.provision_public_account(
  p_user_id uuid,
  p_display_name text,
  p_phone text,
  p_email text,
  p_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_clean_name text := pg_catalog.btrim(p_display_name);
  v_clean_phone text := NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), '');
  v_clean_email text := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email, ''))), '');
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Auth user UUID is required';
  END IF;
  IF p_role NOT IN ('driver', 'passenger') THEN
    RAISE EXCEPTION 'Public registration is limited to driver or passenger accounts';
  END IF;
  IF v_clean_name IS NULL OR pg_catalog.char_length(v_clean_name) < 2 THEN
    RAISE EXCEPTION 'Full name must be at least 2 characters';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id) THEN
    RAISE EXCEPTION 'Matching Supabase Auth user does not exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = p_user_id AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'An active role is already assigned to this account';
  END IF;

  INSERT INTO public.profiles (id, display_name, phone, email, account_status)
  VALUES (p_user_id, v_clean_name, v_clean_phone, v_clean_email, 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role, granted_by)
  VALUES (p_user_id, p_role, NULL);

  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES (
    p_user_id,
    p_role,
    'account.public_registered',
    'profiles',
    p_user_id,
    pg_catalog.jsonb_build_object('role', p_role, 'account_status', 'active')
  );

  RETURN pg_catalog.jsonb_build_object('userId', p_user_id, 'role', p_role, 'accountStatus', 'active');
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_public_account(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_public_account(uuid, text, text, text, text) TO service_role;
