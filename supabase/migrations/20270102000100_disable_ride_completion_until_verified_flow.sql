CREATE OR REPLACE FUNCTION public.ps05_update_ride_progress(p_ride_id uuid, p_next_status text)
RETURNS public.ride_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  d public.driver_profiles%rowtype;
  r public.ride_requests%rowtype;
BEGIN
  IF auth.uid() IS NULL OR NOT public.ps05_has_role('driver') THEN
    RAISE EXCEPTION 'Driver role required';
  END IF;

  -- Ride completion is intentionally disabled until the approved OTP and
  -- passenger-acknowledgement completion flow is deployed.
  IF p_next_status NOT IN ('DRIVER_ARRIVING', 'IN_PROGRESS', 'CANCELLED_BY_DRIVER') THEN
    RAISE EXCEPTION 'Invalid progress; ride completion is not enabled';
  END IF;

  SELECT * INTO d
  FROM public.driver_profiles
  WHERE user_id = auth.uid()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Driver profile not found';
  END IF;

  SELECT * INTO r
  FROM public.ride_requests
  WHERE id = p_ride_id AND assigned_driver_id = d.id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride not assigned';
  END IF;

  IF NOT (
    (r.status = 'CONFIRMED' AND p_next_status IN ('DRIVER_ARRIVING', 'CANCELLED_BY_DRIVER'))
    OR (r.status = 'DRIVER_ARRIVING' AND p_next_status IN ('IN_PROGRESS', 'CANCELLED_BY_DRIVER'))
    OR (r.status = 'IN_PROGRESS' AND p_next_status = 'CANCELLED_BY_DRIVER')
  ) THEN
    RAISE EXCEPTION 'Invalid state transition';
  END IF;

  UPDATE public.ride_requests
  SET status = p_next_status, updated_at = now()
  WHERE id = r.id
  RETURNING * INTO r;

  IF p_next_status = 'CANCELLED_BY_DRIVER' THEN
    UPDATE public.driver_profiles
    SET available = (
      online
      AND verification_status = 'VERIFIED'
      AND vehicle_status = 'APPROVED'
      AND license_valid_until >= (now() AT TIME ZONE 'Asia/Kolkata')::date
      AND insurance_valid_until >= (now() AT TIME ZONE 'Asia/Kolkata')::date
      AND NOT EXISTS (
        SELECT 1
        FROM public.ride_requests active
        WHERE active.assigned_driver_id = d.id
          AND active.id <> r.id
          AND active.status IN ('DRIVER_ACCEPTED', 'CONFIRMED', 'DRIVER_ARRIVING', 'IN_PROGRESS')
      )
    )
    WHERE id = d.id;
  END IF;

  RETURN r;
END;
$function$;

REVOKE ALL ON FUNCTION public.ps05_update_ride_progress(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ps05_update_ride_progress(uuid, text) TO authenticated, service_role;
