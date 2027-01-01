-- Keep the internal event-trigger helper out of the exposed RPC surface.
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

-- M1 already created the equivalent partial unique index. Keep one copy.
DROP INDEX IF EXISTS public.user_roles_one_active_role_per_user_uidx;
