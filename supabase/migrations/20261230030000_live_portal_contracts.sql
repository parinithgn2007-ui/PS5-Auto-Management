-- PS-5 Migration 11: live web portal trusted backend contracts.
-- Adds passenger QR verification, police QR detail lookup, driver onboarding,
-- admin user/fare/stand/case/oversight RPCs, police enforcement/case RPCs,
-- post-ride feedback, complaint evidence policies, and Realtime publication.
-- All privileged functions are SECURITY DEFINER and granted to service_role only.

-- 1. Passenger QR verification log & ride feedback tables
CREATE TABLE IF NOT EXISTS public.passenger_qr_verifications (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.ride_bookings (id) ON DELETE RESTRICT,
  passenger_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  permit_id uuid REFERENCES public.night_permits (id) ON DELETE SET NULL,
  driver_id uuid REFERENCES public.drivers (id) ON DELETE SET NULL,
  vehicle_id uuid REFERENCES public.vehicles (id) ON DELETE SET NULL,
  checked_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  local_time time NOT NULL,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata' CHECK (timezone = 'Asia/Kolkata'),
  result text NOT NULL CHECK (result IN ('valid', 'missing', 'expired', 'revoked', 'rejected', 'mismatch', 'invalid')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS passenger_qr_verifications_booking_idx
  ON public.passenger_qr_verifications (booking_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS passenger_qr_verifications_passenger_idx
  ON public.passenger_qr_verifications (passenger_user_id, checked_at DESC);

ALTER TABLE public.passenger_qr_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.passenger_qr_verifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.passenger_qr_verifications TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.passenger_qr_verifications TO service_role;

CREATE POLICY passenger_qr_verifications_select_own ON public.passenger_qr_verifications
  FOR SELECT TO authenticated USING (
    (public.has_active_role('passenger') AND passenger_user_id = (SELECT auth.uid()))
    OR public.has_active_role('admin')
  );

CREATE TABLE IF NOT EXISTS public.ride_feedback (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  ride_booking_id uuid NOT NULL UNIQUE REFERENCES public.ride_bookings (id) ON DELETE RESTRICT,
  passenger_user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  driver_id uuid REFERENCES public.drivers (id) ON DELETE RESTRICT,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS ride_feedback_driver_idx ON public.ride_feedback (driver_id, created_at DESC);

ALTER TABLE public.ride_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ride_feedback FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ride_feedback TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ride_feedback TO service_role;

CREATE POLICY ride_feedback_select_participant ON public.ride_feedback
  FOR SELECT TO authenticated USING (
    (public.has_active_role('passenger') AND passenger_user_id = (SELECT auth.uid()))
    OR (public.has_active_role('driver') AND EXISTS (
      SELECT 1 FROM public.drivers d WHERE d.id = ride_feedback.driver_id AND d.user_id = (SELECT auth.uid())
    ))
    OR public.has_active_role('admin')
  );

-- 2. Private complaint-evidence upload/read Storage policies for submitter & assigned staff
CREATE POLICY complaint_evidence_object_insert_submitter
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'complaint-evidence'
    AND EXISTS (
      SELECT 1 FROM public.grievance_evidence ge
      JOIN public.grievances g ON g.id = ge.grievance_id
      WHERE ge.storage_bucket = storage.objects.bucket_id
        AND ge.storage_path = storage.objects.name
        AND ge.submitted_by = (SELECT auth.uid())
        AND g.submitter_user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY complaint_evidence_object_read_authorized
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'complaint-evidence'
    AND EXISTS (
      SELECT 1 FROM public.grievance_evidence ge
      JOIN public.grievances g ON g.id = ge.grievance_id
      WHERE ge.storage_bucket = storage.objects.bucket_id
        AND ge.storage_path = storage.objects.name
        AND (
          g.submitter_user_id = (SELECT auth.uid())
          OR public.has_active_role('admin')
          OR (public.has_active_role('police') AND g.assigned_to = (SELECT auth.uid()))
        )
    )
  );

-- 3. QR verification functions returning safe metadata (no sensitive license numbers or hashes)
CREATE OR REPLACE FUNCTION public.verify_driver_qr_details(
  p_token_hash bytea,
  p_officer_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_result text;
  v_credential public.qr_credentials%ROWTYPE;
  v_permit public.night_permits%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_driver public.drivers%ROWTYPE;
BEGIN
  v_result := public.verify_driver_qr(p_token_hash, p_officer_user_id);
  IF p_token_hash IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('result', v_result);
  END IF;
  SELECT q.* INTO v_credential FROM public.qr_credentials q WHERE q.token_hash = p_token_hash;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('result', v_result);
  END IF;
  SELECT p.* INTO v_permit FROM public.night_permits p WHERE p.id = v_credential.permit_id;
  SELECT d.* INTO v_driver FROM public.drivers d WHERE d.id = v_credential.driver_id;
  SELECT v.* INTO v_vehicle FROM public.vehicles v WHERE v.id = v_permit.vehicle_id;
  RETURN pg_catalog.jsonb_build_object(
    'result', v_result,
    'permitId', v_permit.id,
    'permitStatus', v_permit.status,
    'validFrom', v_permit.valid_from,
    'validUntil', v_permit.valid_until,
    'driverId', v_driver.id,
    'driverStatus', v_driver.status,
    'vehicleId', v_vehicle.id,
    'registrationNumber', v_vehicle.registration_number,
    'vehicleType', v_vehicle.vehicle_type,
    'makeModel', v_vehicle.make_model,
    'vehicleStatus', v_vehicle.status
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.verify_driver_qr_details(bytea, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_driver_qr_details(bytea, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.verify_passenger_driver_qr(
  p_token_hash bytea,
  p_passenger_user_id uuid,
  p_booking_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_local_time time := (v_now AT TIME ZONE 'Asia/Kolkata')::time;
  v_booking public.ride_bookings%ROWTYPE;
  v_offer public.ride_offers%ROWTYPE;
  v_expected_driver_id uuid;
  v_expected_vehicle_id uuid;
  v_credential public.qr_credentials%ROWTYPE;
  v_permit public.night_permits%ROWTYPE;
  v_driver public.drivers%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_result text := CASE WHEN p_token_hash IS NULL THEN 'missing' ELSE 'invalid' END;
  v_is_night boolean := (v_local_time >= time '22:00' OR v_local_time < time '06:00');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_passenger_user_id AND ur.role = 'passenger' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active passenger role is required';
  END IF;

  SELECT b.* INTO v_booking FROM public.ride_bookings b
  WHERE b.id = p_booking_id AND b.passenger_user_id = p_passenger_user_id
    AND b.status IN ('awaiting_passenger_confirmation', 'confirmed', 'in_progress');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking with an accepted or confirmed driver was not found';
  END IF;

  v_expected_driver_id := v_booking.driver_id;
  v_expected_vehicle_id := v_booking.vehicle_id;
  IF v_expected_driver_id IS NULL THEN
    SELECT o.* INTO v_offer FROM public.ride_offers o
    WHERE o.booking_id = v_booking.id AND o.status IN ('awaiting_passenger_confirmation', 'confirmed')
    ORDER BY o.offer_sequence DESC LIMIT 1;
    v_expected_driver_id := v_offer.driver_id;
    v_expected_vehicle_id := v_offer.vehicle_id;
  END IF;

  IF p_token_hash IS NOT NULL THEN
    SELECT q.* INTO v_credential FROM public.qr_credentials q WHERE q.token_hash = p_token_hash;
    IF FOUND THEN
      SELECT p.* INTO v_permit FROM public.night_permits p WHERE p.id = v_credential.permit_id;
      SELECT d.* INTO v_driver FROM public.drivers d WHERE d.id = v_credential.driver_id;
      SELECT v.* INTO v_vehicle FROM public.vehicles v WHERE v.id = v_permit.vehicle_id;
      IF v_expected_driver_id IS DISTINCT FROM v_credential.driver_id
        OR v_expected_vehicle_id IS DISTINCT FROM v_permit.vehicle_id THEN
        v_result := 'mismatch';
      ELSIF v_credential.status = 'revoked' OR v_permit.status = 'revoked' THEN
        v_result := 'revoked';
      ELSIF v_permit.status = 'rejected' THEN
        v_result := 'rejected';
      ELSIF v_credential.status = 'expired' OR v_credential.expires_at <= v_now
        OR v_permit.valid_from > v_now OR v_permit.valid_until <= v_now THEN
        v_result := 'expired';
      ELSIF v_permit.status <> 'approved'
        OR v_driver.status <> 'active'
        OR v_vehicle.status <> 'active'
        OR NOT EXISTS (
          SELECT 1 FROM public.vehicle_driver_assignments a
          WHERE a.driver_id = v_driver.id AND a.vehicle_id = v_vehicle.id AND a.unassigned_at IS NULL
        ) THEN
        v_result := 'invalid';
      ELSE
        v_result := 'valid';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.passenger_qr_verifications (
    booking_id, passenger_user_id, permit_id, driver_id, vehicle_id, checked_at, local_time, result
  ) VALUES (
    v_booking.id, p_passenger_user_id, v_permit.id, v_driver.id, v_vehicle.id, v_now, v_local_time, v_result
  );

  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES (
    p_passenger_user_id, 'passenger', 'passenger_qr.verified', 'ride_booking', v_booking.id,
    pg_catalog.jsonb_build_object('result', v_result, 'driver_id', v_driver.id, 'vehicle_id', v_vehicle.id, 'night_window', v_is_night)
  );

  RETURN pg_catalog.jsonb_build_object(
    'result', v_result,
    'nightWindow', v_is_night,
    'driverStatus', v_driver.status,
    'registrationNumber', v_vehicle.registration_number,
    'vehicleType', v_vehicle.vehicle_type,
    'makeModel', v_vehicle.make_model,
    'permitStatus', v_permit.status,
    'permitValidUntil', v_permit.valid_until
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.verify_passenger_driver_qr(bytea, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_passenger_driver_qr(bytea, uuid, uuid) TO service_role;

-- 4. Driver onboarding & self-profile / vehicle / document metadata RPCs
CREATE OR REPLACE FUNCTION public.driver_upsert_profile(
  p_driver_user_id uuid,
  p_license_number text,
  p_license_state text DEFAULT NULL
)
RETURNS public.drivers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_driver public.drivers%ROWTYPE;
  v_clean_license text := pg_catalog.btrim(p_license_number);
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  IF v_clean_license IS NULL OR v_clean_license = '' THEN
    RAISE EXCEPTION 'License number is required';
  END IF;
  SELECT d.* INTO v_driver FROM public.drivers d WHERE d.user_id = p_driver_user_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.drivers (user_id, license_number, license_state, status)
    VALUES (p_driver_user_id, v_clean_license, p_license_state, 'pending')
    RETURNING * INTO v_driver;
  ELSIF v_driver.status = 'pending' THEN
    UPDATE public.drivers
    SET license_number = v_clean_license, license_state = p_license_state
    WHERE id = v_driver.id
    RETURNING * INTO v_driver;
  ELSE
    RAISE EXCEPTION 'Only pending driver profiles can be edited directly';
  END IF;
  RETURN v_driver;
END;
$function$;
REVOKE ALL ON FUNCTION public.driver_upsert_profile(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_upsert_profile(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.driver_register_vehicle(
  p_driver_user_id uuid,
  p_registration_number text,
  p_vehicle_type text DEFAULT 'auto_rickshaw',
  p_make_model text DEFAULT NULL,
  p_capacity smallint DEFAULT 3
)
RETURNS public.vehicles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_vehicle public.vehicles%ROWTYPE;
  v_clean_reg text := pg_catalog.upper(pg_catalog.btrim(p_registration_number));
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  IF v_clean_reg IS NULL OR v_clean_reg = '' THEN
    RAISE EXCEPTION 'Vehicle registration number is required';
  END IF;
  INSERT INTO public.vehicles (submitted_by, registration_number, vehicle_type, make_model, capacity, status)
  VALUES (p_driver_user_id, v_clean_reg, COALESCE(NULLIF(pg_catalog.btrim(p_vehicle_type), ''), 'auto_rickshaw'), p_make_model, p_capacity, 'pending')
  RETURNING * INTO v_vehicle;
  RETURN v_vehicle;
END;
$function$;
REVOKE ALL ON FUNCTION public.driver_register_vehicle(uuid, text, text, text, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_register_vehicle(uuid, text, text, text, smallint) TO service_role;

CREATE OR REPLACE FUNCTION public.driver_record_document_metadata(
  p_driver_user_id uuid,
  p_target_kind text,
  p_vehicle_id uuid,
  p_storage_path text,
  p_document_type text,
  p_last4 text DEFAULT NULL,
  p_expires_on date DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_driver_id uuid;
  v_doc_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  SELECT d.id INTO v_driver_id FROM public.drivers d WHERE d.user_id = p_driver_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Driver profile must be created before uploading documents';
  END IF;
  IF p_target_kind = 'driver' THEN
    INSERT INTO public.driver_documents (driver_id, storage_bucket, storage_path, document_type, status, document_number_last4, expires_on)
    VALUES (v_driver_id, 'driver-documents', p_storage_path, p_document_type, 'pending', p_last4, p_expires_on)
    RETURNING id INTO v_doc_id;
  ELSIF p_target_kind = 'vehicle' THEN
    IF p_vehicle_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.vehicles v
      WHERE v.id = p_vehicle_id AND (v.submitted_by = p_driver_user_id OR EXISTS (
        SELECT 1 FROM public.vehicle_driver_assignments a WHERE a.vehicle_id = v.id AND a.driver_id = v_driver_id
      ))
    ) THEN
      RAISE EXCEPTION 'Vehicle is not owned by or assigned to this driver';
    END IF;
    INSERT INTO public.vehicle_documents (vehicle_id, uploaded_by, storage_bucket, storage_path, document_type, status, document_number_last4, expires_on)
    VALUES (p_vehicle_id, p_driver_user_id, 'vehicle-documents', p_storage_path, p_document_type, 'pending', p_last4, p_expires_on)
    RETURNING id INTO v_doc_id;
  ELSE
    RAISE EXCEPTION 'Unsupported document target kind';
  END IF;
  RETURN v_doc_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.driver_record_document_metadata(uuid, text, uuid, text, text, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_record_document_metadata(uuid, text, uuid, text, text, text, date) TO service_role;

-- 5. Admin user directory, role, fare policy, auto stands, cases, and oversight RPCs
CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_admin_user_id uuid,
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  display_name text,
  phone text,
  email text,
  account_status text,
  role text,
  role_granted_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  RETURN QUERY
  SELECT p.id, p.display_name, p.phone, p.email, p.account_status, ur.role, ur.granted_at, p.created_at
  FROM public.profiles p
  LEFT JOIN public.user_roles ur ON ur.user_id = p.id AND ur.revoked_at IS NULL
  ORDER BY p.created_at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 100)
  OFFSET GREATEST(p_offset, 0);
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_list_users(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_users(uuid, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_set_user_role(
  p_admin_user_id uuid,
  p_target_user_id uuid,
  p_new_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_new_role NOT IN ('admin', 'police', 'driver', 'passenger') THEN
    RAISE EXCEPTION 'Role must be admin, police, driver, or passenger';
  END IF;
  IF p_target_user_id = p_admin_user_id AND p_new_role <> 'admin' THEN
    RAISE EXCEPTION 'An administrator cannot revoke their own active admin role from this endpoint';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_target_user_id) THEN
    RAISE EXCEPTION 'Target user profile not found';
  END IF;

  UPDATE public.user_roles
  SET revoked_at = pg_catalog.now(), revoked_by = p_admin_user_id
  WHERE user_id = p_target_user_id AND revoked_at IS NULL;

  INSERT INTO public.user_roles (user_id, role, granted_by)
  VALUES (p_target_user_id, p_new_role, p_admin_user_id);

  RETURN pg_catalog.jsonb_build_object('userId', p_target_user_id, 'role', p_new_role);
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_set_user_role(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_user_role(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_set_account_status(
  p_admin_user_id uuid,
  p_target_user_id uuid,
  p_status text
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_old_status text;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_status NOT IN ('pending', 'active', 'suspended', 'closed') THEN
    RAISE EXCEPTION 'Account status is invalid';
  END IF;
  IF p_target_user_id = p_admin_user_id AND p_status <> 'active' THEN
    RAISE EXCEPTION 'An administrator cannot deactivate their own account from this endpoint';
  END IF;
  SELECT account_status INTO v_old_status FROM public.profiles WHERE id = p_target_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Target user profile not found'; END IF;

  UPDATE public.profiles SET account_status = p_status WHERE id = p_target_user_id RETURNING * INTO v_profile;
  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, before_data, after_data)
  VALUES (
    p_admin_user_id, 'admin', 'profile.status_changed', 'profiles', p_target_user_id,
    pg_catalog.jsonb_build_object('account_status', v_old_status),
    pg_catalog.jsonb_build_object('account_status', p_status)
  );
  RETURN v_profile;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_set_account_status(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_account_status(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_propose_fare_rule(
  p_admin_user_id uuid,
  p_base_fare numeric,
  p_included_distance_km numeric,
  p_night_surcharge_percent numeric,
  p_max_route_distance_km numeric,
  p_effective_from timestamptz
)
RETURNS public.fare_rules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_next_version integer;
  v_rule public.fare_rules%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_base_fare IS NULL OR p_base_fare <= 0
    OR p_included_distance_km IS NULL OR p_included_distance_km <= 0
    OR p_night_surcharge_percent IS NULL OR p_night_surcharge_percent < 0
    OR p_max_route_distance_km IS NULL OR p_max_route_distance_km <= 0 OR p_max_route_distance_km > 10 THEN
    RAISE EXCEPTION 'Fare policy values are invalid or exceed the 10 km district cap';
  END IF;
  SELECT COALESCE(pg_catalog.max(policy_version), 0) + 1 INTO v_next_version FROM public.fare_rules;
  INSERT INTO public.fare_rules (
    policy_version, policy_scope, base_fare, included_distance_km, night_surcharge_percent,
    night_window_start, night_window_end, timezone, max_route_distance_km, currency,
    effective_from, status, created_by
  ) VALUES (
    v_next_version, 'district', pg_catalog.round(p_base_fare, 2), p_included_distance_km,
    pg_catalog.round(p_night_surcharge_percent, 2), time '22:00', time '06:00', 'Asia/Kolkata',
    p_max_route_distance_km, 'INR', COALESCE(p_effective_from, pg_catalog.now()), 'proposed', p_admin_user_id
  ) RETURNING * INTO v_rule;
  RETURN v_rule;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_propose_fare_rule(uuid, numeric, numeric, numeric, numeric, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_propose_fare_rule(uuid, numeric, numeric, numeric, numeric, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_activate_fare_rule(
  p_admin_user_id uuid,
  p_fare_rule_id uuid,
  p_authority_approval_reference text
)
RETURNS public.fare_rules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_rule public.fare_rules%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_authority_approval_reference IS NULL OR pg_catalog.btrim(p_authority_approval_reference) = '' THEN
    RAISE EXCEPTION 'Transport authority approval reference is required before activation';
  END IF;
  SELECT r.* INTO v_rule FROM public.fare_rules r WHERE r.id = p_fare_rule_id FOR UPDATE;
  IF NOT FOUND OR v_rule.status NOT IN ('draft', 'proposed') THEN
    RAISE EXCEPTION 'Fare rule is not in a draft or proposed state';
  END IF;

  UPDATE public.fare_rules
  SET status = 'retired', effective_until = COALESCE(effective_until, pg_catalog.now())
  WHERE policy_scope = 'district' AND status = 'active' AND id <> p_fare_rule_id;

  UPDATE public.fare_rules
  SET status = 'active',
      authority_approval_reference = pg_catalog.btrim(p_authority_approval_reference),
      authority_approved_at = pg_catalog.now()
  WHERE id = p_fare_rule_id
  RETURNING * INTO v_rule;

  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES (
    p_admin_user_id, 'admin', 'fare_policy.authority_activated', 'fare_rules', v_rule.id,
    pg_catalog.jsonb_build_object('policy_version', v_rule.policy_version, 'approval_reference', v_rule.authority_approval_reference)
  );
  RETURN v_rule;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_activate_fare_rule(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_activate_fare_rule(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_upsert_auto_stand(
  p_admin_user_id uuid,
  p_stand_id uuid,
  p_name text,
  p_code text,
  p_address text,
  p_latitude numeric,
  p_longitude numeric,
  p_status text
)
RETURNS public.auto_stands
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_stand public.auto_stands%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_status NOT IN ('active', 'inactive') THEN
    RAISE EXCEPTION 'Stand status must be active or inactive';
  END IF;
  IF p_stand_id IS NULL THEN
    INSERT INTO public.auto_stands (name, code, address, latitude, longitude, status, created_by)
    VALUES (pg_catalog.btrim(p_name), pg_catalog.upper(pg_catalog.btrim(p_code)), p_address, p_latitude, p_longitude, p_status, p_admin_user_id)
    RETURNING * INTO v_stand;
  ELSE
    UPDATE public.auto_stands
    SET name = pg_catalog.btrim(p_name),
        code = pg_catalog.upper(pg_catalog.btrim(p_code)),
        address = p_address,
        latitude = p_latitude,
        longitude = p_longitude,
        status = p_status
    WHERE id = p_stand_id
    RETURNING * INTO v_stand;
    IF NOT FOUND THEN RAISE EXCEPTION 'Auto stand not found'; END IF;
  END IF;

  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES (
    p_admin_user_id, 'admin', CASE WHEN p_stand_id IS NULL THEN 'auto_stand.created' ELSE 'auto_stand.updated' END,
    'auto_stands', v_stand.id,
    pg_catalog.jsonb_build_object('code', v_stand.code, 'status', v_stand.status)
  );
  RETURN v_stand;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_upsert_auto_stand(uuid, uuid, text, text, text, numeric, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_auto_stand(uuid, uuid, text, text, text, numeric, numeric, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_update_grievance(
  p_admin_user_id uuid,
  p_grievance_id uuid,
  p_status text,
  p_assigned_to uuid DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS public.grievances
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_grievance public.grievances%ROWTYPE;
  v_old_status text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_status NOT IN ('submitted', 'under_review', 'action_required', 'resolved', 'rejected') THEN
    RAISE EXCEPTION 'Grievance status is invalid';
  END IF;
  IF p_assigned_to IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_assigned_to AND ur.role IN ('police', 'admin') AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Assignee must hold an active police or admin role';
  END IF;
  SELECT g.* INTO v_grievance FROM public.grievances g WHERE g.id = p_grievance_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Grievance not found'; END IF;
  v_old_status := v_grievance.status;

  UPDATE public.grievances
  SET status = p_status,
      assigned_to = COALESCE(p_assigned_to, assigned_to),
      assigned_at = CASE WHEN p_assigned_to IS NOT NULL THEN COALESCE(assigned_at, pg_catalog.now()) ELSE assigned_at END,
      resolved_at = CASE WHEN p_status IN ('resolved', 'rejected') THEN COALESCE(resolved_at, pg_catalog.now()) ELSE NULL END
  WHERE id = p_grievance_id
  RETURNING * INTO v_grievance;

  INSERT INTO public.grievance_updates (grievance_id, author_user_id, update_type, body, old_status, new_status, visibility)
  VALUES (
    v_grievance.id, p_admin_user_id,
    CASE WHEN p_assigned_to IS NOT NULL AND v_old_status = p_status THEN 'assignment' ELSE 'status_change' END,
    p_note, v_old_status, p_status, 'public_to_participants'
  );
  RETURN v_grievance;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_update_grievance(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_grievance(uuid, uuid, text, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_update_emergency(
  p_admin_user_id uuid,
  p_emergency_id uuid,
  p_status text,
  p_assigned_responder_id uuid DEFAULT NULL
)
RETURNS public.emergency_reports
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_report public.emergency_reports%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  IF p_status NOT IN ('reported', 'received', 'investigating', 'resolved') THEN
    RAISE EXCEPTION 'Emergency status is invalid';
  END IF;
  IF p_assigned_responder_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_assigned_responder_id AND ur.role = 'police' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Assigned responder must hold an active police role';
  END IF;
  UPDATE public.emergency_reports
  SET status = p_status,
      assigned_responder_id = COALESCE(p_assigned_responder_id, assigned_responder_id),
      received_at = CASE WHEN p_status IN ('received', 'investigating', 'resolved') THEN COALESCE(received_at, pg_catalog.now()) ELSE NULL END,
      resolved_at = CASE WHEN p_status = 'resolved' THEN COALESCE(resolved_at, pg_catalog.now()) ELSE NULL END
  WHERE id = p_emergency_id
  RETURNING * INTO v_report;
  IF NOT FOUND THEN RAISE EXCEPTION 'Emergency report not found'; END IF;
  RETURN v_report;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_update_emergency(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_emergency(uuid, uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_operational_summary(p_admin_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_bookings jsonb;
  v_payments jsonb;
  v_permits jsonb;
  v_grievances jsonb;
  v_drivers jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  SELECT COALESCE(pg_catalog.jsonb_object_agg(status, cnt), '{}'::jsonb) INTO v_bookings
    FROM (SELECT status, pg_catalog.count(*) AS cnt FROM public.ride_bookings GROUP BY status) t;
  SELECT COALESCE(pg_catalog.jsonb_object_agg(status, cnt), '{}'::jsonb) INTO v_payments
    FROM (SELECT status, pg_catalog.count(*) AS cnt FROM public.ride_payments GROUP BY status) t;
  SELECT COALESCE(pg_catalog.jsonb_object_agg(status, cnt), '{}'::jsonb) INTO v_permits
    FROM (SELECT status, pg_catalog.count(*) AS cnt FROM public.night_permits GROUP BY status) t;
  SELECT COALESCE(pg_catalog.jsonb_object_agg(status, cnt), '{}'::jsonb) INTO v_grievances
    FROM (SELECT status, pg_catalog.count(*) AS cnt FROM public.grievances GROUP BY status) t;
  SELECT COALESCE(pg_catalog.jsonb_object_agg(status, cnt), '{}'::jsonb) INTO v_drivers
    FROM (SELECT status, pg_catalog.count(*) AS cnt FROM public.drivers GROUP BY status) t;

  RETURN pg_catalog.jsonb_build_object(
    'bookingsByStatus', v_bookings,
    'paymentsByStatus', v_payments,
    'permitsByStatus', v_permits,
    'grievancesByStatus', v_grievances,
    'driversByStatus', v_drivers
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_operational_summary(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_operational_summary(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_list_rides_and_payments(
  p_admin_user_id uuid,
  p_limit integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_rides jsonb;
  v_payments jsonb;
  v_disputes jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_admin_user_id AND ur.role = 'admin' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active system administrator role is required';
  END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(r), '[]'::jsonb) INTO v_rides FROM (
    SELECT id, status, pickup_label, dropoff_label, route_distance_km, driver_id, vehicle_id, final_fare, currency, fare_policy_version, requested_at, ride_started_at, ride_completed_at
    FROM public.ride_bookings ORDER BY requested_at DESC LIMIT LEAST(GREATEST(p_limit, 1), 100)
  ) r;
  SELECT COALESCE(pg_catalog.jsonb_agg(p), '[]'::jsonb) INTO v_payments FROM (
    SELECT id, ride_booking_id, method, amount, currency, status, created_at, succeeded_at, collected_at
    FROM public.ride_payments ORDER BY created_at DESC LIMIT LEAST(GREATEST(p_limit, 1), 100)
  ) p;
  SELECT COALESCE(pg_catalog.jsonb_agg(d), '[]'::jsonb) INTO v_disputes FROM (
    SELECT id, payment_id, status, description, resolution, created_at, reviewed_at
    FROM public.payment_disputes ORDER BY created_at DESC LIMIT LEAST(GREATEST(p_limit, 1), 100)
  ) d;
  RETURN pg_catalog.jsonb_build_object('rides', v_rides, 'payments', v_payments, 'disputes', v_disputes);
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_list_rides_and_payments(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_rides_and_payments(uuid, integer) TO service_role;

-- 6. Police enforcement & assigned case RPCs
CREATE OR REPLACE FUNCTION public.police_create_inspection(
  p_officer_user_id uuid,
  p_driver_id uuid,
  p_vehicle_id uuid,
  p_ride_booking_id uuid,
  p_inspection_type text,
  p_outcome text,
  p_notes text DEFAULT NULL
)
RETURNS public.inspections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inspection public.inspections%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  INSERT INTO public.inspections (officer_user_id, driver_id, vehicle_id, ride_booking_id, inspection_type, outcome, notes)
  VALUES (p_officer_user_id, p_driver_id, p_vehicle_id, p_ride_booking_id, pg_catalog.btrim(p_inspection_type), p_outcome, p_notes)
  RETURNING * INTO v_inspection;
  RETURN v_inspection;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_create_inspection(uuid, uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_create_inspection(uuid, uuid, uuid, uuid, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.police_record_violation(
  p_officer_user_id uuid,
  p_inspection_id uuid,
  p_category text,
  p_description text
)
RETURNS public.violations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inspection public.inspections%ROWTYPE;
  v_violation public.violations%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  SELECT i.* INTO v_inspection FROM public.inspections i
  WHERE i.id = p_inspection_id AND i.officer_user_id = p_officer_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inspection owned by this officer not found';
  END IF;
  INSERT INTO public.violations (inspection_id, officer_user_id, driver_id, vehicle_id, category, description)
  VALUES (v_inspection.id, p_officer_user_id, v_inspection.driver_id, v_inspection.vehicle_id, pg_catalog.btrim(p_category), pg_catalog.btrim(p_description))
  RETURNING * INTO v_violation;
  RETURN v_violation;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_record_violation(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_record_violation(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.police_apply_enforcement_action(
  p_officer_user_id uuid,
  p_inspection_id uuid,
  p_violation_id uuid,
  p_driver_id uuid,
  p_vehicle_id uuid,
  p_action_type text,
  p_reason text,
  p_ends_at timestamptz DEFAULT NULL
)
RETURNS public.enforcement_actions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_action public.enforcement_actions%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  INSERT INTO public.enforcement_actions (
    violation_id, inspection_id, officer_user_id, driver_id, vehicle_id, action_type, status, reason, ends_at
  ) VALUES (
    p_violation_id, p_inspection_id, p_officer_user_id, p_driver_id, p_vehicle_id, p_action_type, 'active', pg_catalog.btrim(p_reason), p_ends_at
  ) RETURNING * INTO v_action;
  INSERT INTO public.enforcement_action_history (enforcement_action_id, actor_user_id, old_status, new_status, action, remarks)
  VALUES (v_action.id, p_officer_user_id, NULL, 'active', 'created', p_reason);
  RETURN v_action;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_apply_enforcement_action(uuid, uuid, uuid, uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_apply_enforcement_action(uuid, uuid, uuid, uuid, uuid, text, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.police_update_assigned_grievance(
  p_officer_user_id uuid,
  p_grievance_id uuid,
  p_status text,
  p_note text DEFAULT NULL
)
RETURNS public.grievances
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_grievance public.grievances%ROWTYPE;
  v_old_status text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  IF p_status NOT IN ('under_review', 'action_required', 'resolved', 'rejected') THEN
    RAISE EXCEPTION 'Grievance status is invalid for police update';
  END IF;
  SELECT g.* INTO v_grievance FROM public.grievances g
  WHERE g.id = p_grievance_id AND g.assigned_to = p_officer_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Assigned grievance not found for this officer'; END IF;
  v_old_status := v_grievance.status;

  UPDATE public.grievances
  SET status = p_status,
      resolved_at = CASE WHEN p_status IN ('resolved', 'rejected') THEN COALESCE(resolved_at, pg_catalog.now()) ELSE NULL END
  WHERE id = p_grievance_id
  RETURNING * INTO v_grievance;

  INSERT INTO public.grievance_updates (grievance_id, author_user_id, update_type, body, old_status, new_status, visibility)
  VALUES (v_grievance.id, p_officer_user_id, 'status_change', p_note, v_old_status, p_status, 'public_to_participants');
  RETURN v_grievance;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_update_assigned_grievance(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_update_assigned_grievance(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.police_update_assigned_emergency(
  p_officer_user_id uuid,
  p_emergency_id uuid,
  p_status text
)
RETURNS public.emergency_reports
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_report public.emergency_reports%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_officer_user_id AND ur.role = 'police' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active traffic police role is required';
  END IF;
  IF p_status NOT IN ('received', 'investigating', 'resolved') THEN
    RAISE EXCEPTION 'Emergency status is invalid';
  END IF;
  UPDATE public.emergency_reports
  SET status = p_status,
      received_at = COALESCE(received_at, pg_catalog.now()),
      resolved_at = CASE WHEN p_status = 'resolved' THEN COALESCE(resolved_at, pg_catalog.now()) ELSE NULL END
  WHERE id = p_emergency_id AND assigned_responder_id = p_officer_user_id
  RETURNING * INTO v_report;
  IF NOT FOUND THEN RAISE EXCEPTION 'Assigned emergency report not found for this officer'; END IF;
  RETURN v_report;
END;
$function$;
REVOKE ALL ON FUNCTION public.police_update_assigned_emergency(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.police_update_assigned_emergency(uuid, uuid, text) TO service_role;

-- 7. Enable Supabase Realtime publication on participant/staff RLS-protected operational tables
DO $realtime$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.ride_bookings;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.ride_offers;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.night_permits;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END
$realtime$;
