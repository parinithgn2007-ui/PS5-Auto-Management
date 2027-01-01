-- PS-5 live schema alignment and auth hardening.
-- This migration is additive and preserves existing profile/role rows.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'active';

UPDATE public.profiles AS p
SET display_name = COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), p.full_name),
    email = COALESCE(NULLIF(pg_catalog.lower(pg_catalog.btrim(p.email)), ''), pg_catalog.lower(u.email))
FROM auth.users AS u
WHERE u.id = p.id;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND conname = 'profiles_account_status_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_account_status_check
      CHECK (account_status IN ('active', 'suspended', 'disabled'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_uidx
  ON public.profiles (pg_catalog.lower(email))
  WHERE email IS NOT NULL;

ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

UPDATE public.user_roles
SET granted_by = assigned_by
WHERE granted_by IS NULL AND assigned_by IS NOT NULL;

ALTER TABLE public.user_roles
  DROP CONSTRAINT IF EXISTS user_roles_user_id_role_key;

CREATE UNIQUE INDEX IF NOT EXISTS user_roles_one_active_role_per_user_uidx
  ON public.user_roles (user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS user_roles_user_id_revoked_idx
  ON public.user_roles (user_id, revoked_at);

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
  v_name text := pg_catalog.btrim(COALESCE(p_display_name, ''));
  v_phone text := NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), '');
  v_email text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email, '')));
  v_auth_email text;
BEGIN
  IF p_user_id IS NULL OR v_name = '' OR pg_catalog.char_length(v_name) < 2 OR pg_catalog.char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Valid user ID and full name are required';
  END IF;
  IF p_role NOT IN ('driver', 'passenger') THEN
    RAISE EXCEPTION 'Public registration is limited to driver or passenger accounts';
  END IF;
  SELECT pg_catalog.lower(u.email) INTO v_auth_email
  FROM auth.users AS u WHERE u.id = p_user_id;
  IF v_auth_email IS NULL THEN
    RAISE EXCEPTION 'Matching Supabase Auth user does not exist';
  END IF;
  IF v_email = '' OR v_email <> v_auth_email THEN
    RAISE EXCEPTION 'Registration email must match the Supabase Auth account';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.user_roles AS ur
    WHERE ur.user_id = p_user_id AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'An active role is already assigned to this account';
  END IF;

  INSERT INTO public.profiles (id, full_name, display_name, phone, email, account_status)
  VALUES (p_user_id, v_name, v_name, v_phone, v_email, 'active')
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    display_name = EXCLUDED.display_name,
    phone = EXCLUDED.phone,
    email = EXCLUDED.email,
    updated_at = pg_catalog.now();

  INSERT INTO public.user_roles (user_id, role, assigned_by, granted_by, revoked_at, revoked_by)
  VALUES (p_user_id, p_role, NULL, NULL, NULL, NULL);

  RETURN pg_catalog.jsonb_build_object(
    'userId', p_user_id,
    'role', p_role,
    'accountStatus', 'active',
    'provisioned', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_public_account(uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_public_account(uuid, text, text, text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.ps05_assign_public_role(text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ps05_has_role(p_role text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles AS ur
    WHERE ur.user_id = auth.uid()
      AND ur.role = p_role
      AND ur.revoked_at IS NULL
  );
$function$;

REVOKE ALL ON FUNCTION public.ps05_has_role(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ps05_has_role(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "User can read own roles" ON public.user_roles;
CREATE POLICY "User can read own active role"
  ON public.user_roles FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND revoked_at IS NULL);

REVOKE UPDATE ON public.profiles FROM authenticated;
GRANT UPDATE (full_name, display_name, phone) ON public.profiles TO authenticated;

NOTIFY pgrst, 'reload schema';
