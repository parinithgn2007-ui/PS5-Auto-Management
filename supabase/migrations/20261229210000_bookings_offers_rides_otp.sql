-- PS-5 Migration 5: bookings, live driver presence, sequential offers, rides,
-- cancellation history, and pickup OTP. Critical writes are service-role only.

ALTER TABLE public.drivers
  ADD COLUMN is_online boolean NOT NULL DEFAULT false,
  ADD COLUMN online_updated_at timestamptz;

CREATE TABLE public.driver_presence (
  driver_id uuid PRIMARY KEY REFERENCES public.drivers (id) ON DELETE CASCADE,
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  observed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX driver_presence_observed_idx ON public.driver_presence (observed_at DESC);

CREATE TABLE public.ride_bookings (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  passenger_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'offering', 'awaiting_passenger_confirmation', 'confirmed', 'in_progress', 'completed', 'cancelled', 'routing_unavailable', 'no_driver_available')),
  pickup_label text,
  pickup_latitude numeric(9,6) NOT NULL CHECK (pickup_latitude BETWEEN -90 AND 90),
  pickup_longitude numeric(9,6) NOT NULL CHECK (pickup_longitude BETWEEN -180 AND 180),
  dropoff_label text,
  dropoff_latitude numeric(9,6) NOT NULL CHECK (dropoff_latitude BETWEEN -90 AND 90),
  dropoff_longitude numeric(9,6) NOT NULL CHECK (dropoff_longitude BETWEEN -180 AND 180),
  route_distance_km numeric NOT NULL CHECK (route_distance_km > 0 AND route_distance_km <= 10),
  route_provider text NOT NULL,
  route_provider_reference text,
  fare_rule_id uuid NOT NULL REFERENCES public.fare_rules (id) ON DELETE RESTRICT,
  selected_offer_id uuid,
  driver_id uuid REFERENCES public.drivers (id) ON DELETE RESTRICT,
  vehicle_id uuid REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  assignment_id uuid REFERENCES public.vehicle_driver_assignments (id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  passenger_confirmed_at timestamptz,
  ride_started_at timestamptz,
  ride_completed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  cancellation_reason text,
  fare_policy_version integer NOT NULL,
  fare_snapshot jsonb,
  base_amount numeric,
  night_surcharge_applied boolean,
  surcharge_amount numeric,
  final_fare numeric(12,2),
  fare_calculated_at timestamptz,
  currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  idempotency_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  UNIQUE (passenger_user_id, idempotency_key),
  CHECK (ride_completed_at IS NULL OR ride_started_at IS NOT NULL),
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  CHECK (base_amount IS NULL OR base_amount >= 0),
  CHECK (surcharge_amount IS NULL OR surcharge_amount >= 0),
  CHECK (final_fare IS NULL OR final_fare >= 0)
);
CREATE UNIQUE INDEX ride_bookings_one_active_per_passenger_uidx
  ON public.ride_bookings (passenger_user_id)
  WHERE status IN ('requested', 'offering', 'awaiting_passenger_confirmation', 'confirmed', 'in_progress');
CREATE UNIQUE INDEX ride_bookings_one_active_ride_per_driver_uidx
  ON public.ride_bookings (driver_id)
  WHERE driver_id IS NOT NULL AND status IN ('confirmed', 'in_progress');
CREATE INDEX ride_bookings_passenger_time_idx ON public.ride_bookings (passenger_user_id, requested_at DESC);
CREATE INDEX ride_bookings_driver_time_idx ON public.ride_bookings (driver_id, requested_at DESC) WHERE driver_id IS NOT NULL;
CREATE INDEX ride_bookings_status_time_idx ON public.ride_bookings (status, requested_at DESC);

CREATE TABLE public.ride_offers (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.ride_bookings (id) ON DELETE RESTRICT,
  driver_id uuid NOT NULL REFERENCES public.drivers (id) ON DELETE RESTRICT,
  vehicle_id uuid NOT NULL REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  assignment_id uuid NOT NULL REFERENCES public.vehicle_driver_assignments (id) ON DELETE RESTRICT,
  offer_sequence integer NOT NULL CHECK (offer_sequence > 0),
  proximity_distance_km numeric NOT NULL CHECK (proximity_distance_km >= 0),
  status text NOT NULL DEFAULT 'offered'
    CHECK (status IN ('offered', 'awaiting_passenger_confirmation', 'confirmed', 'declined', 'expired', 'passenger_rejected', 'withdrawn', 'cancelled')),
  offered_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  response_deadline_at timestamptz NOT NULL,
  driver_response text CHECK (driver_response IS NULL OR driver_response IN ('accepted', 'rejected')),
  driver_responded_at timestamptz,
  passenger_confirmation_deadline_at timestamptz,
  passenger_confirmed_at timestamptz,
  passenger_rejected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  UNIQUE (booking_id, offer_sequence),
  UNIQUE (booking_id, driver_id),
  UNIQUE (id, booking_id),
  CHECK (response_deadline_at = offered_at + interval '30 seconds'),
  CHECK (driver_responded_at IS NULL OR driver_responded_at <= response_deadline_at),
  CHECK (passenger_confirmation_deadline_at IS NULL OR
    (driver_responded_at IS NOT NULL AND passenger_confirmation_deadline_at = driver_responded_at + interval '2 minutes')),
  CHECK (passenger_confirmed_at IS NULL OR
    (passenger_confirmation_deadline_at IS NOT NULL AND passenger_confirmed_at <= passenger_confirmation_deadline_at))
);
CREATE UNIQUE INDEX ride_offers_one_open_offer_per_booking_uidx
  ON public.ride_offers (booking_id)
  WHERE status IN ('offered', 'awaiting_passenger_confirmation');
CREATE UNIQUE INDEX ride_offers_one_open_offer_per_driver_uidx
  ON public.ride_offers (driver_id)
  WHERE status IN ('offered', 'awaiting_passenger_confirmation');
CREATE INDEX ride_offers_driver_status_time_idx ON public.ride_offers (driver_id, status, offered_at DESC);
CREATE INDEX ride_offers_booking_sequence_idx ON public.ride_offers (booking_id, offer_sequence);
ALTER TABLE public.ride_bookings ADD CONSTRAINT ride_bookings_selected_offer_same_booking_fk
  FOREIGN KEY (selected_offer_id, id) REFERENCES public.ride_offers (id, booking_id) ON DELETE RESTRICT;

CREATE TABLE public.ride_cancellations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.ride_bookings (id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('passenger', 'driver', 'admin', 'police')),
  reason text NOT NULL,
  cancelled_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX ride_cancellations_booking_time_idx ON public.ride_cancellations (booking_id, cancelled_at DESC);
CREATE INDEX ride_cancellations_actor_time_idx ON public.ride_cancellations (actor_user_id, cancelled_at DESC);
CREATE INDEX ride_cancellations_driver_review_idx ON public.ride_cancellations (actor_user_id, cancelled_at DESC)
  WHERE actor_role = 'driver';

CREATE TABLE public.ride_state_history (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.ride_bookings (id) ON DELETE RESTRICT,
  old_status text,
  new_status text NOT NULL,
  actor_user_id uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  occurred_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  details jsonb
);
CREATE INDEX ride_state_history_booking_time_idx ON public.ride_state_history (booking_id, occurred_at DESC);

CREATE TABLE public.ride_otp_challenges (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.ride_bookings (id) ON DELETE RESTRICT,
  otp_hash bytea NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'consumed', 'expired', 'invalidated', 'locked')),
  incorrect_attempts smallint NOT NULL DEFAULT 0 CHECK (incorrect_attempts BETWEEN 0 AND 5),
  issued_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CHECK (expires_at = issued_at + interval '5 minutes'),
  CHECK ((status = 'consumed') = (consumed_at IS NOT NULL)),
  CHECK ((status = 'invalidated') = (invalidated_at IS NOT NULL)),
  CHECK (status <> 'active' OR incorrect_attempts < 5),
  CHECK (status <> 'locked' OR incorrect_attempts = 5)
);
CREATE UNIQUE INDEX ride_otp_one_active_per_booking_uidx
  ON public.ride_otp_challenges (booking_id) WHERE status = 'active';
CREATE INDEX ride_otp_booking_time_idx ON public.ride_otp_challenges (booking_id, issued_at DESC);

CREATE OR REPLACE FUNCTION public.ps5_haversine_km(
  p_lat_a numeric, p_lon_a numeric, p_lat_b numeric, p_lon_b numeric
)
RETURNS numeric
LANGUAGE sql IMMUTABLE STRICT
SET search_path = ''
AS $function$
  SELECT 6371::numeric * 2 * pg_catalog.asin(pg_catalog.sqrt(
    pg_catalog.sin((pg_catalog.radians(p_lat_b::double precision - p_lat_a::double precision)) / 2)^2
    + pg_catalog.cos(pg_catalog.radians(p_lat_a::double precision))
      * pg_catalog.cos(pg_catalog.radians(p_lat_b::double precision))
      * pg_catalog.sin((pg_catalog.radians(p_lon_b::double precision - p_lon_a::double precision)) / 2)^2
  ))::numeric;
$function$;
REVOKE ALL ON FUNCTION public.ps5_haversine_km(numeric, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ps5_haversine_km(numeric, numeric, numeric, numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.list_next_driver_candidates(p_booking_id uuid)
RETURNS TABLE (driver_id uuid, vehicle_id uuid, assignment_id uuid, proximity_distance_km numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT d.id, v.id, a.id,
    public.ps5_haversine_km(b.pickup_latitude, b.pickup_longitude, p.latitude, p.longitude)
  FROM public.ride_bookings b
  JOIN public.drivers d ON d.status = 'active' AND d.is_online
  JOIN public.user_roles ur ON ur.user_id = d.user_id
    AND ur.role = 'driver' AND ur.revoked_at IS NULL
  JOIN public.vehicle_driver_assignments a ON a.driver_id = d.id AND a.unassigned_at IS NULL
  JOIN public.vehicles v ON v.id = a.vehicle_id AND v.status = 'active'
  JOIN public.driver_presence p ON p.driver_id = d.id
  WHERE b.id = p_booking_id
    AND b.status IN ('requested', 'offering')
    AND public.ps5_haversine_km(b.pickup_latitude, b.pickup_longitude, p.latitude, p.longitude) <= 10
    AND NOT EXISTS (SELECT 1 FROM public.ride_offers ro WHERE ro.booking_id = b.id AND ro.driver_id = d.id)
    AND NOT EXISTS (SELECT 1 FROM public.ride_bookings rb WHERE rb.driver_id = d.id AND rb.status IN ('confirmed', 'in_progress'))
    AND NOT EXISTS (SELECT 1 FROM public.ride_offers ro2 WHERE ro2.driver_id = d.id AND ro2.status IN ('offered', 'awaiting_passenger_confirmation'))
  ORDER BY 4, d.id;
$function$;
REVOKE ALL ON FUNCTION public.list_next_driver_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_next_driver_candidates(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_ride_booking(
  p_passenger_user_id uuid,
  p_pickup_label text,
  p_pickup_latitude numeric,
  p_pickup_longitude numeric,
  p_dropoff_label text,
  p_dropoff_latitude numeric,
  p_dropoff_longitude numeric,
  p_actual_road_distance_km numeric,
  p_route_provider text,
  p_route_provider_reference text,
  p_idempotency_key uuid
)
RETURNS public.ride_bookings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_rule public.fare_rules%ROWTYPE;
  v_booking public.ride_bookings%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = p_passenger_user_id
    AND ur.role = 'passenger' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active passenger role is required';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    p_passenger_user_id::text || ':' || p_idempotency_key::text, 0));
  IF p_actual_road_distance_km IS NULL OR p_route_provider IS NULL OR pg_catalog.btrim(p_route_provider) = '' THEN
    RAISE EXCEPTION 'Trusted routing is unavailable; retry the booking request';
  END IF;
  IF p_actual_road_distance_km <= 0 OR p_actual_road_distance_km > 10 THEN
    RAISE EXCEPTION 'Actual road route distance exceeds the 10 km limit or is invalid';
  END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b
    WHERE b.passenger_user_id = p_passenger_user_id AND b.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_booking.pickup_latitude IS DISTINCT FROM p_pickup_latitude
      OR v_booking.pickup_longitude IS DISTINCT FROM p_pickup_longitude
      OR v_booking.dropoff_latitude IS DISTINCT FROM p_dropoff_latitude
      OR v_booking.dropoff_longitude IS DISTINCT FROM p_dropoff_longitude
      OR v_booking.route_distance_km IS DISTINCT FROM p_actual_road_distance_km THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different booking payload';
    END IF;
    RETURN v_booking;
  END IF;
  SELECT r.* INTO v_rule FROM public.fare_rules r
    WHERE r.status = 'active' AND r.effective_from <= pg_catalog.now()
      AND (r.effective_until IS NULL OR r.effective_until > pg_catalog.now())
    ORDER BY r.policy_version DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'No active approved district fare policy'; END IF;
  INSERT INTO public.ride_bookings (
    passenger_user_id, pickup_label, pickup_latitude, pickup_longitude,
    dropoff_label, dropoff_latitude, dropoff_longitude, route_distance_km,
    route_provider, route_provider_reference, fare_rule_id, fare_policy_version,
    fare_snapshot, idempotency_key
  ) VALUES (
    p_passenger_user_id, p_pickup_label, p_pickup_latitude, p_pickup_longitude,
    p_dropoff_label, p_dropoff_latitude, p_dropoff_longitude, p_actual_road_distance_km,
    p_route_provider, p_route_provider_reference, v_rule.id, v_rule.policy_version,
    pg_catalog.jsonb_build_object(
      'fare_rule_id', v_rule.id,
      'policy_version', v_rule.policy_version,
      'base_fare_inr', v_rule.base_fare,
      'included_distance_km', v_rule.included_distance_km,
      'night_surcharge_percent', v_rule.night_surcharge_percent,
      'night_window_start', v_rule.night_window_start,
      'night_window_end', v_rule.night_window_end,
      'timezone', v_rule.timezone,
      'max_route_distance_km', v_rule.max_route_distance_km,
      'route_distance_km', p_actual_road_distance_km,
      'currency', v_rule.currency),
    p_idempotency_key
  ) RETURNING * INTO v_booking;
  INSERT INTO public.ride_state_history (booking_id, new_status, actor_user_id)
    VALUES (v_booking.id, 'requested', p_passenger_user_id);
  RETURN v_booking;
END;
$function$;
REVOKE ALL ON FUNCTION public.create_ride_booking(uuid,text,numeric,numeric,text,numeric,numeric,numeric,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_ride_booking(uuid,text,numeric,numeric,text,numeric,numeric,numeric,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_ride_offer(
  p_booking_id uuid, p_offer_id uuid, p_passenger_user_id uuid
)
RETURNS public.ride_bookings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_booking public.ride_bookings%ROWTYPE;
  v_offer public.ride_offers%ROWTYPE;
  v_local_time time;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_passenger_user_id AND ur.role = 'passenger' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active passenger role is required';
  END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b
    WHERE b.id = p_booking_id AND b.passenger_user_id = p_passenger_user_id
      AND b.status IN ('awaiting_passenger_confirmation', 'offering') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking is not awaiting passenger confirmation'; END IF;
  SELECT o.* INTO v_offer FROM public.ride_offers o
    WHERE o.id = p_offer_id AND o.booking_id = p_booking_id
      AND o.status = 'awaiting_passenger_confirmation'
      AND o.passenger_confirmation_deadline_at >= pg_catalog.now() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Offer expired or is not awaiting confirmation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = v_offer.driver_id AND d.status = 'active')
    OR NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = v_offer.vehicle_id AND v.status = 'active')
    OR NOT EXISTS (SELECT 1 FROM public.vehicle_driver_assignments a WHERE a.id = v_offer.assignment_id
      AND a.driver_id = v_offer.driver_id AND a.vehicle_id = v_offer.vehicle_id AND a.unassigned_at IS NULL) THEN
    RAISE EXCEPTION 'Driver, vehicle, or assignment is no longer eligible';
  END IF;
  v_local_time := (pg_catalog.clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::time;
  IF v_local_time >= time '22:00' OR v_local_time < time '06:00' THEN
    IF NOT EXISTS (SELECT 1 FROM public.night_permits np WHERE np.driver_id = v_offer.driver_id
      AND np.vehicle_id = v_offer.vehicle_id AND np.status = 'approved'
      AND np.valid_from <= pg_catalog.clock_timestamp() AND np.valid_until > pg_catalog.clock_timestamp()) THEN
      RAISE EXCEPTION 'A currently valid night permit is required';
    END IF;
  END IF;
  UPDATE public.ride_offers SET status = 'confirmed', passenger_confirmed_at = pg_catalog.now()
    WHERE id = v_offer.id;
  UPDATE public.ride_bookings SET status = 'confirmed', passenger_confirmed_at = pg_catalog.now(),
    selected_offer_id = v_offer.id, driver_id = v_offer.driver_id, vehicle_id = v_offer.vehicle_id,
    assignment_id = v_offer.assignment_id
    WHERE id = v_booking.id RETURNING * INTO v_booking;
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (v_booking.id, 'awaiting_passenger_confirmation', 'confirmed', p_passenger_user_id);
  RETURN v_booking;
END;
$function$;
REVOKE ALL ON FUNCTION public.confirm_ride_offer(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_ride_offer(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_pickup_otp(p_booking_id uuid, p_otp_hash bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_id uuid;
BEGIN
  IF p_otp_hash IS NULL OR pg_catalog.octet_length(p_otp_hash) = 0 THEN RAISE EXCEPTION 'OTP hash required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ride_bookings b WHERE b.id = p_booking_id AND b.status = 'confirmed') THEN
    RAISE EXCEPTION 'OTP can only be issued for a confirmed booking';
  END IF;
  UPDATE public.ride_otp_challenges SET status = 'invalidated', invalidated_at = pg_catalog.now()
    WHERE booking_id = p_booking_id AND status = 'active';
  INSERT INTO public.ride_otp_challenges (booking_id, otp_hash, issued_at, expires_at)
    VALUES (p_booking_id, p_otp_hash, pg_catalog.now(), pg_catalog.now() + interval '5 minutes')
    RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.issue_pickup_otp(uuid,bytea) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_pickup_otp(uuid,bytea) TO service_role;

CREATE OR REPLACE FUNCTION public.verify_pickup_otp(
  p_booking_id uuid, p_driver_user_id uuid, p_candidate_hash bytea
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_challenge public.ride_otp_challenges%ROWTYPE;
  v_started_at timestamptz;
  v_fare record;
  v_booking public.ride_bookings%ROWTYPE;
BEGIN
  SELECT c.* INTO v_challenge FROM public.ride_otp_challenges c
    JOIN public.ride_bookings b ON b.id = c.booking_id
    JOIN public.drivers d ON d.id = b.driver_id
    WHERE c.booking_id = p_booking_id AND c.status = 'active'
      AND c.expires_at > pg_catalog.now() AND b.status = 'confirmed'
      AND d.user_id = p_driver_user_id AND d.status = 'active'
      AND EXISTS (SELECT 1 FROM public.user_roles ur
        WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL)
    FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active pickup OTP or assigned driver not found'; END IF;
  IF v_challenge.otp_hash = p_candidate_hash THEN
    v_started_at := pg_catalog.clock_timestamp();
    SELECT b.* INTO v_booking FROM public.ride_bookings b
      WHERE b.id = p_booking_id AND b.status = 'confirmed' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Booking is no longer confirmed'; END IF;
    IF ((v_started_at AT TIME ZONE 'Asia/Kolkata')::time >= time '22:00'
        OR (v_started_at AT TIME ZONE 'Asia/Kolkata')::time < time '06:00')
      AND NOT EXISTS (SELECT 1 FROM public.night_permits np
        WHERE np.driver_id = v_booking.driver_id AND np.vehicle_id = v_booking.vehicle_id
          AND np.status = 'approved' AND np.valid_from <= v_started_at AND np.valid_until > v_started_at) THEN
      RAISE EXCEPTION 'A currently valid night permit is required to start this ride';
    END IF;
    SELECT * INTO v_fare FROM public.calculate_ps5_fare(
      v_booking.fare_rule_id, v_booking.route_distance_km, v_started_at);
    UPDATE public.ride_otp_challenges SET status = 'consumed', consumed_at = pg_catalog.now()
      WHERE id = v_challenge.id;
    UPDATE public.ride_bookings SET status = 'in_progress', ride_started_at = v_started_at,
      fare_policy_version = v_fare.policy_version,
      night_surcharge_applied = v_fare.night_surcharge_applied,
      base_amount = v_fare.base_amount_full_precision,
      surcharge_amount = v_fare.surcharge_amount_full_precision,
      final_fare = v_fare.final_amount,
      fare_calculated_at = v_started_at,
      fare_snapshot = pg_catalog.jsonb_build_object(
        'fare_rule_id', v_fare.fare_rule_id,
        'policy_version', v_fare.policy_version,
        'route_distance_km', v_fare.route_distance_km,
        'ride_started_at', v_fare.ride_started_at,
        'timezone', 'Asia/Kolkata',
        'night_surcharge_applied', v_fare.night_surcharge_applied,
        'base_amount_full_precision', v_fare.base_amount_full_precision,
        'surcharge_percent', CASE WHEN v_fare.night_surcharge_applied THEN 30 ELSE 0 END,
        'surcharge_amount_full_precision', v_fare.surcharge_amount_full_precision,
        'final_amount_inr', v_fare.final_amount)
      WHERE id = p_booking_id;
    INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
      VALUES (p_booking_id, 'confirmed', 'in_progress', p_driver_user_id);
    RETURN true;
  END IF;
  UPDATE public.ride_otp_challenges
    SET incorrect_attempts = incorrect_attempts + 1,
        status = CASE WHEN incorrect_attempts + 1 >= 5 THEN 'locked' ELSE 'active' END
    WHERE id = v_challenge.id;
  RETURN false;
END;
$function$;
REVOKE ALL ON FUNCTION public.verify_pickup_otp(uuid,uuid,bytea) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_pickup_otp(uuid,uuid,bytea) TO service_role;

CREATE TRIGGER ride_bookings_set_updated_at BEFORE UPDATE ON public.ride_bookings
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.driver_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_state_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_otp_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.driver_presence, public.ride_bookings, public.ride_offers,
  public.ride_cancellations, public.ride_state_history, public.ride_otp_challenges
  FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, passenger_user_id, status, pickup_label, pickup_latitude, pickup_longitude,
  dropoff_label, dropoff_latitude, dropoff_longitude, route_distance_km, driver_id, vehicle_id,
  requested_at, passenger_confirmed_at, ride_started_at, ride_completed_at, cancelled_at,
  cancellation_reason, fare_policy_version, fare_snapshot, base_amount, night_surcharge_applied,
  surcharge_amount, final_fare, fare_calculated_at, currency, created_at, updated_at)
  ON public.ride_bookings TO authenticated;
GRANT SELECT ON public.ride_offers, public.ride_cancellations, public.ride_state_history TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.driver_presence, public.ride_bookings,
  public.ride_offers, public.ride_cancellations, public.ride_state_history,
  public.ride_otp_challenges TO service_role;

CREATE POLICY ride_bookings_select_passenger ON public.ride_bookings
  FOR SELECT TO authenticated USING (public.has_active_role('passenger') AND passenger_user_id = (SELECT auth.uid()));
CREATE POLICY ride_bookings_select_assigned_driver ON public.ride_bookings
  FOR SELECT TO authenticated USING (public.has_active_role('driver') AND EXISTS (
    SELECT 1 FROM public.drivers d WHERE d.id = ride_bookings.driver_id AND d.user_id = (SELECT auth.uid())));
CREATE POLICY ride_offers_select_driver ON public.ride_offers
  FOR SELECT TO authenticated USING (public.has_active_role('driver') AND EXISTS (
    SELECT 1 FROM public.drivers d WHERE d.id = ride_offers.driver_id AND d.user_id = (SELECT auth.uid())));
CREATE POLICY ride_offers_select_passenger_confirmable ON public.ride_offers
  FOR SELECT TO authenticated USING (public.has_active_role('passenger') AND status IN ('awaiting_passenger_confirmation', 'confirmed') AND EXISTS (
    SELECT 1 FROM public.ride_bookings b WHERE b.id = ride_offers.booking_id AND b.passenger_user_id = (SELECT auth.uid())));
CREATE POLICY ride_cancellations_select_participant ON public.ride_cancellations
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.ride_bookings b WHERE b.id = ride_cancellations.booking_id
      AND (b.passenger_user_id = (SELECT auth.uid()) OR EXISTS (
        SELECT 1 FROM public.drivers d WHERE d.id = b.driver_id AND d.user_id = (SELECT auth.uid())))));
CREATE POLICY ride_state_history_select_participant ON public.ride_state_history
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.ride_bookings b WHERE b.id = ride_state_history.booking_id
      AND (b.passenger_user_id = (SELECT auth.uid()) OR EXISTS (
        SELECT 1 FROM public.drivers d WHERE d.id = b.driver_id AND d.user_id = (SELECT auth.uid())))));

COMMENT ON TABLE public.driver_presence IS
  'Current driver location only; detailed GPS history/retention is not created by this migration. Candidate distance is proximity only, never route fare distance.';
COMMENT ON TABLE public.ride_bookings IS
  'Actual road routing is trusted. A missing route produces a retryable temporary rejection; straight-line distance is never substituted. Exactly 10 km is permitted.';
COMMENT ON TABLE public.ride_offers IS
  'Sequential nearest-eligible-driver offers, one offer per driver per booking, 30-second response deadline, then two-minute passenger decision period.';
COMMENT ON TABLE public.ride_otp_challenges IS
  'Pickup-only cryptographically generated six-digit OTP hash, five-minute expiry, five incorrect attempts maximum; replacement invalidates prior challenge.';
