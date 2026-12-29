-- PS-5 Phase 5 support operations.
-- All functions in this migration are callable only by the trusted service
-- role. Edge Functions must authenticate the caller and pass the verified
-- auth.users UUID; client-supplied role claims are never used.

CREATE TABLE public.edge_rate_limits (
  actor_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (pg_catalog.btrim(operation) <> ''),
  window_started_at timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (actor_user_id, operation)
);
ALTER TABLE public.edge_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.edge_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.edge_rate_limits TO service_role;

CREATE TABLE public.razorpay_webhook_events (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  provider_event_id text NOT NULL UNIQUE,
  provider_order_reference text,
  provider_payment_reference text,
  result text NOT NULL CHECK (result IN ('succeeded', 'failed')),
  processing_result text NOT NULL DEFAULT 'processing'
    CHECK (processing_result IN ('processing', 'applied', 'unmatched')),
  received_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  processed_at timestamptz
);
CREATE INDEX razorpay_webhook_events_received_idx ON public.razorpay_webhook_events (received_at DESC);
ALTER TABLE public.razorpay_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.razorpay_webhook_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.razorpay_webhook_events TO service_role;

CREATE OR REPLACE FUNCTION public.consume_ps5_rate_limit(
  p_actor_user_id uuid,
  p_operation text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_actor_user_id IS NULL OR pg_catalog.btrim(p_operation) = ''
    OR p_limit < 1 OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'Rate-limit parameters are invalid';
  END IF;
  INSERT INTO public.edge_rate_limits AS current_limit
    (actor_user_id, operation, window_started_at, request_count, updated_at)
  VALUES (p_actor_user_id, p_operation, v_now, 1, v_now)
  ON CONFLICT (actor_user_id, operation) DO UPDATE
    SET window_started_at = CASE
          WHEN current_limit.window_started_at
            <= v_now - pg_catalog.make_interval(secs => p_window_seconds)
          THEN v_now ELSE current_limit.window_started_at END,
        request_count = CASE
          WHEN current_limit.window_started_at
            <= v_now - pg_catalog.make_interval(secs => p_window_seconds)
          THEN 1 ELSE current_limit.request_count + 1 END,
        updated_at = v_now
  RETURNING request_count INTO v_count;
  RETURN v_count <= p_limit;
END;
$function$;
REVOKE ALL ON FUNCTION public.consume_ps5_rate_limit(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ps5_rate_limit(uuid, text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_review_driver(
  p_admin_user_id uuid, p_driver_id uuid, p_decision text, p_remarks text DEFAULT NULL
)
RETURNS public.drivers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_driver public.drivers%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_decision NOT IN ('approve', 'reject') THEN RAISE EXCEPTION 'Decision must be approve or reject'; END IF;
  SELECT d.* INTO v_driver FROM public.drivers d WHERE d.id = p_driver_id FOR UPDATE;
  IF NOT FOUND OR v_driver.status NOT IN ('pending', 'rejected') THEN
    RAISE EXCEPTION 'Driver is not in a reviewable state';
  END IF;
  INSERT INTO public.driver_review_history (driver_id, reviewer_id, reviewer_role, review_remarks)
  VALUES (p_driver_id, p_admin_user_id, 'admin', p_remarks);
  UPDATE public.drivers SET status = CASE p_decision WHEN 'approve' THEN 'active' ELSE 'rejected' END,
    verified_by = p_admin_user_id, verified_at = pg_catalog.now()
  WHERE id = p_driver_id RETURNING * INTO v_driver;
  RETURN v_driver;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_review_driver(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_driver(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_review_vehicle(
  p_admin_user_id uuid, p_vehicle_id uuid, p_decision text, p_remarks text DEFAULT NULL
)
RETURNS public.vehicles
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_vehicle public.vehicles%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_decision NOT IN ('approve', 'reject') THEN RAISE EXCEPTION 'Decision must be approve or reject'; END IF;
  SELECT v.* INTO v_vehicle FROM public.vehicles v WHERE v.id = p_vehicle_id FOR UPDATE;
  IF NOT FOUND OR v_vehicle.status NOT IN ('pending', 'rejected') THEN
    RAISE EXCEPTION 'Vehicle is not in a reviewable state';
  END IF;
  INSERT INTO public.vehicle_review_history (vehicle_id, reviewer_id, reviewer_role, review_remarks)
  VALUES (p_vehicle_id, p_admin_user_id, 'admin', p_remarks);
  UPDATE public.vehicles SET status = CASE p_decision WHEN 'approve' THEN 'active' ELSE 'rejected' END,
    verified_by = p_admin_user_id, verified_at = pg_catalog.now()
  WHERE id = p_vehicle_id RETURNING * INTO v_vehicle;
  RETURN v_vehicle;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_review_vehicle(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_vehicle(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.police_record_driver_review(
  p_officer_user_id uuid, p_driver_id uuid, p_remarks text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  UPDATE public.drivers SET police_reviewed_by = p_officer_user_id,
    police_reviewed_at = pg_catalog.now() WHERE id = p_driver_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Driver not found'; END IF;
  INSERT INTO public.driver_review_history (driver_id, reviewer_id, reviewer_role, review_remarks)
  VALUES (p_driver_id, p_officer_user_id, 'police', p_remarks);
  RETURN p_driver_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_record_driver_review(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_record_driver_review(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.police_record_vehicle_review(
  p_officer_user_id uuid, p_vehicle_id uuid, p_remarks text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  UPDATE public.vehicles SET police_reviewed_by = p_officer_user_id,
    police_reviewed_at = pg_catalog.now() WHERE id = p_vehicle_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vehicle not found'; END IF;
  INSERT INTO public.vehicle_review_history (vehicle_id, reviewer_id, reviewer_role, review_remarks)
  VALUES (p_vehicle_id, p_officer_user_id, 'police', p_remarks);
  RETURN p_vehicle_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_record_vehicle_review(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_record_vehicle_review(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.police_review_driver_document(
  p_officer_user_id uuid, p_document_id uuid, p_decision text, p_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_driver_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  IF p_decision NOT IN ('approve', 'reject') THEN RAISE EXCEPTION 'Decision must be approve or reject'; END IF;
  UPDATE public.driver_documents SET status = CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END,
    reviewed_by = p_officer_user_id, reviewed_at = pg_catalog.now(), rejection_reason = p_reason
  WHERE id = p_document_id AND status IN ('pending', 'rejected')
    AND (p_decision <> 'approve' OR expires_on IS NULL
      OR expires_on >= (pg_catalog.now() AT TIME ZONE 'Asia/Kolkata')::date) RETURNING driver_id INTO v_driver_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Driver document is not reviewable'; END IF;
  RETURN p_document_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_review_driver_document(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_review_driver_document(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.police_review_vehicle_document(
  p_officer_user_id uuid, p_document_id uuid, p_decision text, p_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_vehicle_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  IF p_decision NOT IN ('approve', 'reject') THEN RAISE EXCEPTION 'Decision must be approve or reject'; END IF;
  UPDATE public.vehicle_documents SET status = CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END,
    reviewed_by = p_officer_user_id, reviewed_at = pg_catalog.now(), rejection_reason = p_reason
  WHERE id = p_document_id AND status IN ('pending', 'rejected')
    AND (p_decision <> 'approve' OR expires_on IS NULL
      OR expires_on >= (pg_catalog.now() AT TIME ZONE 'Asia/Kolkata')::date) RETURNING vehicle_id INTO v_vehicle_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vehicle document is not reviewable'; END IF;
  RETURN p_document_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_review_vehicle_document(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_review_vehicle_document(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_driver_night_permit_request(
  p_driver_user_id uuid,
  p_vehicle_id uuid,
  p_valid_from timestamptz,
  p_valid_until timestamptz,
  p_purpose text
)
RETURNS public.night_permits
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_driver_id uuid; v_permit public.night_permits%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  SELECT d.id INTO v_driver_id FROM public.drivers d
    WHERE d.user_id = p_driver_user_id AND d.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Active verified driver record is required'; END IF;
  IF p_valid_from IS NULL OR p_valid_until IS NULL OR p_valid_until <= p_valid_from
    OR p_purpose IS NULL OR pg_catalog.btrim(p_purpose) = '' THEN
    RAISE EXCEPTION 'Permit request fields are invalid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.vehicle_driver_assignments a
    JOIN public.vehicles v ON v.id = a.vehicle_id AND v.status = 'active'
    WHERE a.driver_id = v_driver_id AND a.vehicle_id = p_vehicle_id AND a.unassigned_at IS NULL) THEN
    RAISE EXCEPTION 'An active verified vehicle assignment is required';
  END IF;
  INSERT INTO public.night_permits (driver_id, vehicle_id, valid_from, valid_until, purpose)
  VALUES (v_driver_id, p_vehicle_id, p_valid_from, p_valid_until, pg_catalog.btrim(p_purpose))
  RETURNING * INTO v_permit;
  RETURN v_permit;
END;
$function$;
REVOKE ALL ON FUNCTION public.submit_driver_night_permit_request(uuid, uuid, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_driver_night_permit_request(uuid, uuid, timestamptz, timestamptz, text) TO service_role;

CREATE OR REPLACE FUNCTION public.grant_inspection_document_access(
  p_police_user_id uuid,
  p_inspection_id uuid,
  p_document_type text,
  p_document_id uuid,
  p_duration_seconds integer
)
RETURNS public.document_access_grants
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_grant public.document_access_grants%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_police_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  IF p_duration_seconds IS NULL OR p_duration_seconds < 1
    OR p_document_type NOT IN ('driver', 'vehicle') THEN
    RAISE EXCEPTION 'Document grant parameters are invalid';
  END IF;
  INSERT INTO public.document_access_grants (
    police_user_id, inspection_id, driver_document_id, vehicle_document_id,
    expires_at
  ) VALUES (
    p_police_user_id, p_inspection_id,
    CASE WHEN p_document_type = 'driver' THEN p_document_id ELSE NULL END,
    CASE WHEN p_document_type = 'vehicle' THEN p_document_id ELSE NULL END,
    pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_duration_seconds)
  ) RETURNING * INTO v_grant;
  RETURN v_grant;
END;
$function$;
REVOKE ALL ON FUNCTION public.grant_inspection_document_access(uuid, uuid, text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_inspection_document_access(uuid, uuid, text, uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_inspection_document_access(
  p_police_user_id uuid, p_grant_id uuid
)
RETURNS public.document_access_grants
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_grant public.document_access_grants%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_police_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  UPDATE public.document_access_grants SET revoked_at = pg_catalog.clock_timestamp(),
    revoked_by = p_police_user_id
  WHERE id = p_grant_id AND police_user_id = p_police_user_id AND revoked_at IS NULL
  RETURNING * INTO v_grant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active document grant was not found for this officer'; END IF;
  RETURN v_grant;
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_inspection_document_access(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_inspection_document_access(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_assign_vehicle(
  p_admin_user_id uuid, p_driver_id uuid, p_vehicle_id uuid
)
RETURNS public.vehicle_driver_assignments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_assignment public.vehicle_driver_assignments%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  PERFORM 1 FROM public.drivers d WHERE d.id = p_driver_id AND d.status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Driver must be active and verified'; END IF;
  PERFORM 1 FROM public.vehicles v WHERE v.id = p_vehicle_id AND v.status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vehicle must be active and verified'; END IF;
  IF EXISTS (SELECT 1 FROM public.ride_bookings b
    WHERE (b.driver_id = p_driver_id OR b.vehicle_id = p_vehicle_id)
      AND b.status IN ('confirmed', 'in_progress')) THEN
    RAISE EXCEPTION 'Cannot change assignment during an active ride';
  END IF;
  UPDATE public.vehicle_driver_assignments SET unassigned_at = pg_catalog.now(), unassigned_by = p_admin_user_id
    WHERE unassigned_at IS NULL AND (driver_id = p_driver_id OR vehicle_id = p_vehicle_id);
  INSERT INTO public.vehicle_driver_assignments (driver_id, vehicle_id, assigned_by)
  VALUES (p_driver_id, p_vehicle_id, p_admin_user_id) RETURNING * INTO v_assignment;
  RETURN v_assignment;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_assign_vehicle(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_assign_vehicle(uuid, uuid, uuid) TO service_role;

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
    INSERT INTO public.driver_presence (driver_id, latitude, longitude, observed_at)
    VALUES (v_driver_id, p_latitude, p_longitude, pg_catalog.now())
    ON CONFLICT (driver_id) DO UPDATE SET latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude, observed_at = EXCLUDED.observed_at, updated_at = pg_catalog.now();
  END IF;
  RETURN p_is_online;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_driver_presence(uuid, boolean, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_driver_presence(uuid, boolean, numeric, numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.offer_next_driver(p_booking_id uuid)
RETURNS public.ride_offers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_booking public.ride_bookings%ROWTYPE;
  v_candidate record;
  v_offer public.ride_offers%ROWTYPE;
  v_sequence integer;
BEGIN
  SELECT b.* INTO v_booking FROM public.ride_bookings b WHERE b.id = p_booking_id FOR UPDATE;
  IF NOT FOUND OR v_booking.status NOT IN ('requested', 'offering') THEN
    RAISE EXCEPTION 'Booking is not eligible for driver dispatch';
  END IF;
  SELECT o.* INTO v_offer FROM public.ride_offers o WHERE o.booking_id = p_booking_id
    AND o.status IN ('offered', 'awaiting_passenger_confirmation') LIMIT 1;
  IF FOUND THEN RETURN v_offer; END IF;
  SELECT c.* INTO v_candidate FROM public.list_next_driver_candidates(p_booking_id) c LIMIT 1;
  IF NOT FOUND THEN
    UPDATE public.ride_bookings SET status = 'no_driver_available' WHERE id = p_booking_id;
    INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (p_booking_id, v_booking.status, 'no_driver_available', NULL);
    RETURN NULL;
  END IF;
  SELECT COALESCE(pg_catalog.max(o.offer_sequence), 0) + 1 INTO v_sequence
    FROM public.ride_offers o WHERE o.booking_id = p_booking_id;
  INSERT INTO public.ride_offers (booking_id, driver_id, vehicle_id, assignment_id,
    offer_sequence, proximity_distance_km, offered_at, response_deadline_at)
  VALUES (p_booking_id, v_candidate.driver_id, v_candidate.vehicle_id, v_candidate.assignment_id,
    v_sequence, v_candidate.proximity_distance_km, pg_catalog.now(), pg_catalog.now() + interval '30 seconds')
  RETURNING * INTO v_offer;
  UPDATE public.ride_bookings SET status = 'offering' WHERE id = p_booking_id;
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
  VALUES (p_booking_id, v_booking.status, 'offering', NULL);
  RETURN v_offer;
END;
$function$;
REVOKE ALL ON FUNCTION public.offer_next_driver(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.offer_next_driver(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.respond_to_ride_offer(
  p_offer_id uuid, p_driver_user_id uuid, p_accept boolean
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_offer public.ride_offers%ROWTYPE;
  v_booking public.ride_bookings%ROWTYPE;
  v_driver_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  SELECT d.id INTO v_driver_id FROM public.drivers d
    WHERE d.user_id = p_driver_user_id AND d.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Active verified driver record is required'; END IF;
  SELECT o.* INTO v_offer FROM public.ride_offers o WHERE o.id = p_offer_id FOR UPDATE;
  IF NOT FOUND OR v_offer.driver_id <> v_driver_id OR v_offer.status <> 'offered' THEN
    RAISE EXCEPTION 'Offer is not open for this driver';
  END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b WHERE b.id = v_offer.booking_id FOR UPDATE;
  IF v_now > v_offer.response_deadline_at THEN
    UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    UPDATE public.ride_bookings SET status = 'offering' WHERE id = v_booking.id;
    RETURN 'expired';
  END IF;
  IF NOT p_accept THEN
    UPDATE public.ride_offers SET status = 'declined', driver_response = 'rejected', driver_responded_at = v_now
      WHERE id = p_offer_id;
    RETURN 'declined';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = v_driver_id AND d.is_online)
    OR NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = v_offer.vehicle_id AND v.status = 'active')
    OR NOT EXISTS (SELECT 1 FROM public.vehicle_driver_assignments a WHERE a.id = v_offer.assignment_id
      AND a.driver_id = v_driver_id AND a.vehicle_id = v_offer.vehicle_id AND a.unassigned_at IS NULL) THEN
    UPDATE public.ride_offers SET status = 'withdrawn' WHERE id = p_offer_id;
    RETURN 'ineligible';
  END IF;
  UPDATE public.ride_offers SET status = 'awaiting_passenger_confirmation',
    driver_response = 'accepted', driver_responded_at = v_now,
    passenger_confirmation_deadline_at = v_now + interval '2 minutes'
  WHERE id = p_offer_id;
  UPDATE public.ride_bookings SET status = 'awaiting_passenger_confirmation' WHERE id = v_booking.id;
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (v_booking.id, v_booking.status, 'awaiting_passenger_confirmation', p_driver_user_id);
  RETURN 'accepted';
END;
$function$;
REVOKE ALL ON FUNCTION public.respond_to_ride_offer(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.respond_to_ride_offer(uuid, uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.expire_ride_offer(p_offer_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_offer public.ride_offers%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT o.* INTO v_offer FROM public.ride_offers o WHERE o.id = p_offer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_offer.status = 'offered' AND v_offer.response_deadline_at <= v_now THEN
    UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    UPDATE public.ride_bookings SET status = 'offering' WHERE id = v_offer.booking_id;
    RETURN v_offer.booking_id;
  ELSIF v_offer.status = 'awaiting_passenger_confirmation'
    AND v_offer.passenger_confirmation_deadline_at <= v_now THEN
    UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    UPDATE public.ride_bookings SET status = 'offering' WHERE id = v_offer.booking_id;
    RETURN v_offer.booking_id;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.expire_ride_offer(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_ride_offer(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.passenger_reject_ride_offer(
  p_booking_id uuid, p_offer_id uuid, p_passenger_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_booking public.ride_bookings%ROWTYPE; v_offer public.ride_offers%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_passenger_user_id AND ur.role = 'passenger' AND ur.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Active passenger role is required';
  END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b
    WHERE b.id = p_booking_id AND b.passenger_user_id = p_passenger_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Passenger booking not found'; END IF;
  SELECT o.* INTO v_offer FROM public.ride_offers o WHERE o.id = p_offer_id
    AND o.booking_id = p_booking_id AND o.status = 'awaiting_passenger_confirmation'
    AND o.passenger_confirmation_deadline_at > pg_catalog.now() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Offer is not awaiting passenger decision'; END IF;
  UPDATE public.ride_offers SET status = 'passenger_rejected', passenger_rejected_at = pg_catalog.now()
    WHERE id = p_offer_id;
  UPDATE public.ride_bookings SET status = 'offering' WHERE id = p_booking_id;
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (p_booking_id, v_booking.status, 'offering', p_passenger_user_id);
  RETURN p_booking_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.passenger_reject_ride_offer(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.passenger_reject_ride_offer(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_ps5_booking(
  p_booking_id uuid, p_actor_user_id uuid, p_reason text
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_booking public.ride_bookings%ROWTYPE;
  v_offer public.ride_offers%ROWTYPE;
  v_driver_id uuid;
  v_role text;
BEGIN
  SELECT ur.role INTO v_role FROM public.user_roles ur
    WHERE ur.user_id = p_actor_user_id AND ur.revoked_at IS NULL LIMIT 1;
  IF v_role IS NULL OR v_role NOT IN ('passenger', 'driver') THEN
    RAISE EXCEPTION 'Active passenger or driver role is required';
  END IF;
  IF p_reason IS NULL OR pg_catalog.btrim(p_reason) = '' THEN RAISE EXCEPTION 'Cancellation reason is required'; END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b WHERE b.id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found'; END IF;

  IF v_role = 'passenger' THEN
    IF v_booking.passenger_user_id <> p_actor_user_id
      OR v_booking.status NOT IN ('requested', 'offering')
      OR EXISTS (SELECT 1 FROM public.ride_offers o WHERE o.booking_id = p_booking_id
        AND o.status = 'awaiting_passenger_confirmation') THEN
      RAISE EXCEPTION 'Passenger cancellation is allowed only before driver acceptance';
    END IF;
    UPDATE public.ride_bookings SET status = 'cancelled', cancelled_at = pg_catalog.now(),
      cancelled_by = p_actor_user_id, cancellation_reason = p_reason WHERE id = p_booking_id;
    INSERT INTO public.ride_cancellations (booking_id, actor_user_id, actor_role, reason)
      VALUES (p_booking_id, p_actor_user_id, 'passenger', p_reason);
    INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
      VALUES (p_booking_id, v_booking.status, 'cancelled', p_actor_user_id);
    RETURN 'booking_cancelled';
  END IF;

  SELECT d.id INTO v_driver_id FROM public.drivers d
    WHERE d.user_id = p_actor_user_id AND d.status = 'active';
  SELECT o.* INTO v_offer FROM public.ride_offers o
    WHERE o.booking_id = p_booking_id AND o.driver_id = v_driver_id
      AND o.status = 'awaiting_passenger_confirmation' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Driver cancellation is allowed only before passenger confirmation'; END IF;
  UPDATE public.ride_offers SET status = 'cancelled' WHERE id = v_offer.id;
  UPDATE public.ride_bookings SET status = 'offering' WHERE id = p_booking_id;
  INSERT INTO public.ride_cancellations (booking_id, actor_user_id, actor_role, reason)
    VALUES (p_booking_id, p_actor_user_id, 'driver', p_reason);
  INSERT INTO public.ride_state_history (booking_id, old_status, new_status, actor_user_id)
    VALUES (p_booking_id, v_booking.status, 'offering', p_actor_user_id);
  RETURN 'offer_cancelled';
END;
$function$;
REVOKE ALL ON FUNCTION public.cancel_ps5_booking(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_ps5_booking(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.apply_razorpay_webhook_event(
  p_event_id text,
  p_order_reference text,
  p_payment_reference text,
  p_result text,
  p_failure_code text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_attempt public.payment_attempts%ROWTYPE;
  v_payment public.ride_payments%ROWTYPE;
  v_booking_status text;
  v_old_status text;
  v_new_status text;
  v_event_id uuid;
  v_existing_event public.razorpay_webhook_events%ROWTYPE;
BEGIN
  IF p_event_id IS NULL OR p_event_id = '' OR p_order_reference IS NULL OR p_order_reference = ''
    OR p_result NOT IN ('succeeded', 'failed') THEN RAISE EXCEPTION 'Verified webhook event is invalid'; END IF;
  INSERT INTO public.razorpay_webhook_events (
    provider_event_id, provider_order_reference, provider_payment_reference, result)
  VALUES (p_event_id, p_order_reference, p_payment_reference, p_result)
  ON CONFLICT (provider_event_id) DO NOTHING RETURNING id INTO v_event_id;
  IF NOT FOUND THEN
    SELECT e.* INTO v_existing_event
      FROM public.razorpay_webhook_events e
      WHERE e.provider_event_id = p_event_id
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Webhook event could not be loaded for reconciliation'; END IF;
    IF v_existing_event.provider_order_reference IS DISTINCT FROM p_order_reference
      OR v_existing_event.provider_payment_reference IS DISTINCT FROM p_payment_reference
      OR v_existing_event.result IS DISTINCT FROM p_result THEN
      RAISE EXCEPTION 'Webhook event identifier was reused with different event data';
    END IF;
    IF v_existing_event.processing_result <> 'unmatched' THEN RETURN 'duplicate'; END IF;
    v_event_id := v_existing_event.id;
    UPDATE public.razorpay_webhook_events
      SET processing_result = 'processing', processed_at = NULL
      WHERE id = v_event_id;
  END IF;
  SELECT pa.* INTO v_attempt FROM public.payment_attempts pa
    WHERE pa.provider_name = 'razorpay' AND pa.provider_order_reference = p_order_reference
    ORDER BY pa.requested_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.razorpay_webhook_events SET processing_result = 'unmatched', processed_at = pg_catalog.now()
      WHERE id = v_event_id;
    RETURN 'unmatched';
  END IF;
  SELECT p.* INTO v_payment FROM public.ride_payments p WHERE p.id = v_attempt.payment_id FOR UPDATE;
  SELECT b.status INTO v_booking_status FROM public.ride_bookings b WHERE b.id = v_payment.ride_booking_id FOR UPDATE;
  UPDATE public.payment_attempts SET provider_payment_reference = p_payment_reference,
    provider_event_id = p_event_id, status = p_result,
    failure_code = CASE WHEN p_result = 'failed' THEN p_failure_code ELSE NULL END,
    resolved_at = pg_catalog.now() WHERE id = v_attempt.id;
  v_old_status := v_payment.status;
  IF p_result = 'succeeded' THEN
    v_new_status := CASE
      WHEN v_payment.status = 'refund_review'
        OR v_booking_status IN ('cancelled', 'routing_unavailable', 'no_driver_available')
        THEN 'refund_review'
      ELSE 'succeeded'
    END;
    UPDATE public.ride_payments SET status = v_new_status, succeeded_at = pg_catalog.now(),
      provider_payment_reference = p_payment_reference
      WHERE id = v_payment.id;
  ELSE
    v_new_status := CASE WHEN v_payment.status IN ('succeeded', 'refund_review')
      THEN v_payment.status ELSE 'failed' END;
    IF v_new_status = 'failed' THEN
      UPDATE public.ride_payments SET status = 'failed' WHERE id = v_payment.id;
    END IF;
  END IF;
  IF v_old_status IS DISTINCT FROM v_new_status THEN
    INSERT INTO public.payment_status_history (payment_id, old_status, new_status,
      source, provider_event_id, details)
    VALUES (v_payment.id, v_old_status, v_new_status, 'razorpay_webhook', p_event_id,
      pg_catalog.jsonb_build_object('failure_code', CASE WHEN p_result = 'failed' THEN p_failure_code ELSE NULL END));
  END IF;
  UPDATE public.razorpay_webhook_events SET processing_result = 'applied', processed_at = pg_catalog.now()
    WHERE id = v_event_id;
  RETURN v_new_status;
END;
$function$;
REVOKE ALL ON FUNCTION public.apply_razorpay_webhook_event(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_razorpay_webhook_event(text, text, text, text, text) TO service_role;

CREATE UNIQUE INDEX ride_payments_one_cash_payment_per_booking_uidx
  ON public.ride_payments (ride_booking_id) WHERE method = 'cash';

CREATE OR REPLACE FUNCTION public.initialize_cash_due_payment(
  p_booking_id uuid, p_idempotency_key uuid
)
RETURNS public.ride_payments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_booking public.ride_bookings%ROWTYPE;
  v_payment public.ride_payments%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL THEN RAISE EXCEPTION 'Idempotency key is required'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_booking_id::text || ':cash', 0));
  SELECT p.* INTO v_payment FROM public.ride_payments p
    WHERE p.ride_booking_id = p_booking_id AND p.method = 'cash';
  IF FOUND THEN RETURN v_payment; END IF;
  SELECT b.* INTO v_booking FROM public.ride_bookings b
    WHERE b.id = p_booking_id AND b.status = 'completed' FOR UPDATE;
  IF NOT FOUND OR v_booking.final_fare IS NULL THEN
    RAISE EXCEPTION 'Cash collection can be initialized only for a completed ride with a final fare';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ride_payments p
    WHERE p.ride_booking_id = p_booking_id AND p.method = 'upi') THEN
    RAISE EXCEPTION 'A booking with a UPI intent cannot be silently converted to cash';
  END IF;
  INSERT INTO public.ride_payments (
    ride_booking_id, fare_record_id, payer_user_id, method, amount,
    currency, status, idempotency_key)
  SELECT v_booking.id, fr.id, v_booking.passenger_user_id, 'cash', v_booking.final_fare,
    'INR', 'cash_due', p_idempotency_key
  FROM public.fare_records fr WHERE fr.ride_booking_id = v_booking.id
  RETURNING * INTO v_payment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Authoritative fare receipt is unavailable'; END IF;
  INSERT INTO public.payment_status_history (payment_id, old_status, new_status, source)
  VALUES (v_payment.id, NULL, 'cash_due', 'backend');
  RETURN v_payment;
END;
$function$;
REVOKE ALL ON FUNCTION public.initialize_cash_due_payment(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.initialize_cash_due_payment(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.audit_ps5_document_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE v_entity_id uuid; v_entity_type text;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF TG_TABLE_NAME = 'driver_documents' THEN v_entity_id := NEW.driver_id; v_entity_type := 'driver_document';
    ELSE v_entity_id := NEW.vehicle_id; v_entity_type := 'vehicle_document'; END IF;
    INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
    VALUES (NEW.reviewed_by, 'police', v_entity_type || '.reviewed', v_entity_type, NEW.id,
      pg_catalog.jsonb_build_object('status', NEW.status, 'parent_id', v_entity_id));
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.audit_ps5_document_review() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER driver_document_review_audit AFTER UPDATE OF status ON public.driver_documents
FOR EACH ROW EXECUTE FUNCTION public.audit_ps5_document_review();
CREATE TRIGGER vehicle_document_review_audit AFTER UPDATE OF status ON public.vehicle_documents
FOR EACH ROW EXECUTE FUNCTION public.audit_ps5_document_review();

CREATE OR REPLACE FUNCTION public.audit_ps5_vehicle_assignment()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_actor uuid; v_action text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_actor := NEW.assigned_by;
    v_action := 'vehicle_assignment.assigned';
  ELSIF OLD.unassigned_at IS NULL AND NEW.unassigned_at IS NOT NULL THEN
    v_actor := NEW.unassigned_by;
    v_action := 'vehicle_assignment.ended';
  ELSE
    RETURN NEW;
  END IF;
  INSERT INTO public.audit_logs (
    actor_user_id, actor_role, action, entity_type, entity_id, after_data
  ) VALUES (
    v_actor, 'admin', v_action, 'vehicle_driver_assignment', NEW.id,
    pg_catalog.jsonb_build_object('driver_id', NEW.driver_id, 'vehicle_id', NEW.vehicle_id)
  );
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.audit_ps5_vehicle_assignment() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER vehicle_assignment_audit
AFTER INSERT OR UPDATE OF unassigned_at ON public.vehicle_driver_assignments
FOR EACH ROW EXECUTE FUNCTION public.audit_ps5_vehicle_assignment();

COMMENT ON TABLE public.edge_rate_limits IS
  'Atomic per-user rate-limit windows for trusted Edge Functions. Limits and window lengths are configuration inputs; no client may read or mutate counters.';
COMMENT ON FUNCTION public.admin_review_driver(uuid, uuid, text, text) IS
  'Final driver approval/rejection is an administrator action. Police review is separate and cannot activate a driver.';
COMMENT ON FUNCTION public.admin_review_vehicle(uuid, uuid, text, text) IS
  'Final vehicle approval/rejection is an administrator action. Police review is separate and cannot activate a vehicle.';
COMMENT ON FUNCTION public.offer_next_driver(uuid) IS
  'Serializes one nearest-first 30-second driver offer for a booking. Called only by trusted dispatch logic.';
COMMENT ON FUNCTION public.apply_razorpay_webhook_event(text, text, text, text, text) IS
  'Must be called only after Edge Function HMAC verification of the raw Razorpay webhook body.';
