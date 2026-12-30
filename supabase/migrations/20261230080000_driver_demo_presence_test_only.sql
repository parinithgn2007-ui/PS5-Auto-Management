-- PS-5 Migration 16: test-only DEMO ONLINE driver presence support.
-- Tracks simulated test-project driver presence with explicit `is_demo` attribution,
-- preserving production `set_driver_presence` behavior and all active verification/vehicle gates.

ALTER TABLE public.driver_presence
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS location_label text;

CREATE OR REPLACE FUNCTION public.set_driver_presence(
  p_driver_user_id uuid, p_is_online boolean, p_latitude numeric DEFAULT NULL, p_longitude numeric DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_driver_id uuid;
BEGIN
  SELECT d.id INTO v_driver_id FROM public.drivers d
  JOIN public.user_roles ur ON ur.user_id = d.user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL
  WHERE d.user_id = p_driver_user_id AND d.status = 'active' FOR UPDATE OF d;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active verified driver role is required'; END IF;
  IF p_is_online AND (p_latitude IS NULL OR p_longitude IS NULL) THEN
    RAISE EXCEPTION 'Current latitude and longitude are required to go online';
  END IF;
  IF p_is_online AND NOT EXISTS (SELECT 1 FROM public.vehicle_driver_assignments a
    JOIN public.vehicles v ON v.id = a.vehicle_id AND v.status = 'active'
    WHERE a.driver_id = v_driver_id AND a.unassigned_at IS NULL) THEN
    RAISE EXCEPTION 'An active verified vehicle assignment is required to go online';
  END IF;
  UPDATE public.drivers SET is_online = p_is_online, online_updated_at = pg_catalog.now()
    WHERE id = v_driver_id;
  IF p_is_online THEN
    INSERT INTO public.driver_presence (driver_id, latitude, longitude, observed_at, is_demo, location_label)
    VALUES (v_driver_id, p_latitude, p_longitude, pg_catalog.now(), false, NULL)
    ON CONFLICT (driver_id) DO UPDATE SET latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude, observed_at = EXCLUDED.observed_at,
      is_demo = false, location_label = NULL, updated_at = pg_catalog.now();
  ELSE
    UPDATE public.driver_presence
    SET is_demo = false, location_label = NULL, updated_at = pg_catalog.now()
    WHERE driver_id = v_driver_id;
  END IF;
  RETURN p_is_online;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_driver_presence(uuid, boolean, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_driver_presence(uuid, boolean, numeric, numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.set_driver_demo_presence(
  p_driver_user_id uuid,
  p_is_online boolean
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_driver_id uuid;
  v_demo_lat constant numeric(9,6) := 13.92899;
  v_demo_lon constant numeric(9,6) := 75.56807;
  v_demo_label constant text := 'Shivamogga Bus Stand, Karnataka';
BEGIN
  SELECT d.id INTO v_driver_id FROM public.drivers d
  JOIN public.user_roles ur ON ur.user_id = d.user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL
  WHERE d.user_id = p_driver_user_id AND d.status = 'active' FOR UPDATE OF d;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active verified driver role is required'; END IF;

  IF p_is_online AND NOT EXISTS (SELECT 1 FROM public.vehicle_driver_assignments a
    JOIN public.vehicles v ON v.id = a.vehicle_id AND v.status = 'active'
    WHERE a.driver_id = v_driver_id AND a.unassigned_at IS NULL) THEN
    RAISE EXCEPTION 'An active verified vehicle assignment is required to go online';
  END IF;

  UPDATE public.drivers
  SET is_online = p_is_online, online_updated_at = pg_catalog.now()
  WHERE id = v_driver_id;

  IF p_is_online THEN
    INSERT INTO public.driver_presence (driver_id, latitude, longitude, observed_at, is_demo, location_label)
    VALUES (v_driver_id, v_demo_lat, v_demo_lon, pg_catalog.now(), true, v_demo_label)
    ON CONFLICT (driver_id) DO UPDATE SET latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude, observed_at = EXCLUDED.observed_at,
      is_demo = true, location_label = v_demo_label, updated_at = pg_catalog.now();
  ELSE
    UPDATE public.driver_presence
    SET is_demo = false, location_label = NULL, updated_at = pg_catalog.now()
    WHERE driver_id = v_driver_id;
  END IF;

  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES (
    p_driver_user_id,
    'driver',
    CASE WHEN p_is_online THEN 'driver.demo_presence_online' ELSE 'driver.demo_presence_offline' END,
    'drivers',
    v_driver_id,
    pg_catalog.jsonb_build_object(
      'is_online', p_is_online,
      'is_demo', p_is_online,
      'location_label', CASE WHEN p_is_online THEN v_demo_label ELSE NULL END
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'driverId', v_driver_id,
    'online', p_is_online,
    'isDemo', p_is_online,
    'latitude', CASE WHEN p_is_online THEN v_demo_lat ELSE NULL END,
    'longitude', CASE WHEN p_is_online THEN v_demo_lon ELSE NULL END,
    'locationLabel', CASE WHEN p_is_online THEN v_demo_label ELSE NULL END
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.set_driver_demo_presence(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_driver_demo_presence(uuid, boolean) TO service_role;
