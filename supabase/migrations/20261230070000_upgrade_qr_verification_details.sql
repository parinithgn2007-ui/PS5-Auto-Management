-- PS-5 Migration 15: Upgrade Police & Passenger QR verification RPCs to return
-- live Driver verification, Vehicle verification, document validity, and Night
-- Permit approval status (`APPROVED`, `NOT_APPROVED`, `PENDING`, `EXPIRED`, `REVOKED`)
-- evaluated in Asia/Kolkata without regenerating the QR credential.

CREATE OR REPLACE FUNCTION public.ps5_build_qr_verification_payload(
  p_credential public.qr_credentials,
  p_base_result text,
  p_now timestamptz,
  p_include_police_details boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_local_time time := (p_now AT TIME ZONE 'Asia/Kolkata')::time;
  v_local_date date := (p_now AT TIME ZONE 'Asia/Kolkata')::date;
  v_is_night boolean := (v_local_time >= time '22:00' OR v_local_time < time '06:00');
  v_permit public.night_permits%ROWTYPE;
  v_driver public.drivers%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_has_assignment boolean := false;
  v_qr_valid boolean := false;
  v_driver_verified boolean := false;
  v_vehicle_verified boolean := false;
  v_night_permit_status text := 'NOT_APPROVED';
  v_night_permit_reason text := 'No night permit record found.';
  v_overall_status text := 'not_verified';
  v_status_reason text := 'QR credential is invalid.';
  v_doc_validity text := 'missing';
  v_drv_total integer := 0;
  v_drv_approved integer := 0;
  v_drv_pending integer := 0;
  v_drv_rejected integer := 0;
  v_drv_expired integer := 0;
  v_veh_total integer := 0;
  v_veh_approved integer := 0;
  v_veh_pending integer := 0;
  v_veh_rejected integer := 0;
  v_veh_expired integer := 0;
  v_docs_healthy boolean := false;
  v_permit_ref text := NULL;
  v_driver_docs jsonb := '[]'::jsonb;
  v_vehicle_docs jsonb := '[]'::jsonb;
BEGIN
  IF p_credential.id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'result', p_base_result,
      'qrValid', false,
      'overallStatus', 'not_verified',
      'nightPermitStatus', 'NOT_APPROVED',
      'nightPermitReason', 'No matching night permit was verified for this QR.',
      'statusReason', CASE WHEN p_base_result = 'missing' THEN 'No QR credential token was supplied.' ELSE 'QR credential was not recognized or does not match an active issued token.' END,
      'checkedAt', p_now,
      'timezone', 'Asia/Kolkata',
      'localTime', v_local_time,
      'nightWindow', v_is_night
    );
  END IF;

  SELECT p.* INTO v_permit FROM public.night_permits p WHERE p.id = p_credential.permit_id;
  SELECT d.* INTO v_driver FROM public.drivers d WHERE d.id = p_credential.driver_id;
  IF v_driver.user_id IS NOT NULL THEN
    SELECT pr.* INTO v_profile FROM public.profiles pr WHERE pr.id = v_driver.user_id;
  END IF;
  IF v_permit.vehicle_id IS NOT NULL THEN
    SELECT v.* INTO v_vehicle FROM public.vehicles v WHERE v.id = v_permit.vehicle_id;
  END IF;

  IF v_driver.id IS NOT NULL AND v_vehicle.id IS NOT NULL THEN
    v_has_assignment := EXISTS (
      SELECT 1 FROM public.vehicle_driver_assignments a
      WHERE a.driver_id = v_driver.id AND a.vehicle_id = v_vehicle.id AND a.unassigned_at IS NULL
    );
  END IF;

  v_qr_valid := (p_credential.status = 'active' AND p_credential.expires_at > p_now);

  -- Evaluate live driver and vehicle document validity (no Storage URLs or private file paths exposed)
  IF v_driver.id IS NOT NULL THEN
    SELECT
      count(*)::integer,
      count(*) FILTER (WHERE dd.status = 'approved' AND (dd.expires_on IS NULL OR dd.expires_on >= v_local_date))::integer,
      count(*) FILTER (WHERE dd.status = 'pending')::integer,
      count(*) FILTER (WHERE dd.status = 'rejected')::integer,
      count(*) FILTER (WHERE dd.status = 'expired' OR (dd.expires_on IS NOT NULL AND dd.expires_on < v_local_date))::integer
    INTO v_drv_total, v_drv_approved, v_drv_pending, v_drv_rejected, v_drv_expired
    FROM public.driver_documents dd
    WHERE dd.driver_id = v_driver.id;
  END IF;

  IF v_vehicle.id IS NOT NULL THEN
    SELECT
      count(*)::integer,
      count(*) FILTER (WHERE vd.status = 'approved' AND (vd.expires_on IS NULL OR vd.expires_on >= v_local_date))::integer,
      count(*) FILTER (WHERE vd.status = 'pending')::integer,
      count(*) FILTER (WHERE vd.status = 'rejected')::integer,
      count(*) FILTER (WHERE vd.status = 'expired' OR (vd.expires_on IS NOT NULL AND vd.expires_on < v_local_date))::integer
    INTO v_veh_total, v_veh_approved, v_veh_pending, v_veh_rejected, v_veh_expired
    FROM public.vehicle_documents vd
    WHERE vd.vehicle_id = v_vehicle.id;
  END IF;

  IF (v_drv_expired + v_drv_rejected + v_veh_expired + v_veh_rejected) > 0 THEN
    v_doc_validity := 'expired_or_rejected';
  ELSIF v_drv_total = 0 OR v_veh_total = 0 THEN
    v_doc_validity := 'missing';
  ELSIF (v_drv_pending + v_veh_pending) > 0 OR v_drv_approved = 0 OR v_veh_approved = 0 THEN
    v_doc_validity := 'pending';
  ELSE
    v_doc_validity := 'valid';
  END IF;

  v_docs_healthy := (v_drv_expired = 0 AND v_drv_rejected = 0 AND v_veh_expired = 0 AND v_veh_rejected = 0);
  v_driver_verified := (v_driver.status = 'active' AND v_profile.account_status = 'active');
  v_vehicle_verified := (v_vehicle.status = 'active' AND v_has_assignment);

  IF v_permit.id IS NOT NULL THEN
    v_permit_ref := 'NP-' || pg_catalog.upper(pg_catalog.left(v_permit.id::text, 8));
    IF v_permit.status = 'revoked' THEN
      v_night_permit_status := 'REVOKED';
      v_night_permit_reason := 'Night permit was revoked by traffic police.';
    ELSIF v_permit.status = 'pending' THEN
      v_night_permit_status := 'PENDING';
      v_night_permit_reason := 'Night permit application is pending traffic police review.';
    ELSIF v_permit.status = 'rejected' THEN
      v_night_permit_status := 'NOT_APPROVED';
      v_night_permit_reason := 'Night permit application was rejected by traffic police.';
    ELSIF v_permit.status = 'expired' THEN
      v_night_permit_status := 'EXPIRED';
      v_night_permit_reason := 'Night permit validity period has expired (Asia/Kolkata).';
    ELSIF v_permit.valid_from IS NULL OR v_permit.valid_until IS NULL OR v_permit.valid_until <= v_permit.valid_from THEN
      v_night_permit_status := 'NOT_APPROVED';
      v_night_permit_reason := 'Night permit validity timestamps are missing or invalid.';
    ELSIF v_permit.valid_until <= p_now THEN
      v_night_permit_status := 'EXPIRED';
      v_night_permit_reason := 'Night permit validity period has expired (Asia/Kolkata).';
    ELSIF v_permit.status = 'approved' AND v_permit.valid_from > p_now THEN
      v_night_permit_status := 'NOT_APPROVED';
      v_night_permit_reason := 'Night permit is approved for a future schedule and is not yet active (Asia/Kolkata).';
    ELSIF v_permit.status = 'approved' AND v_permit.valid_from <= p_now AND v_permit.valid_until > p_now THEN
      v_night_permit_status := 'APPROVED';
      v_night_permit_reason := 'Night permit is approved and currently valid in Asia/Kolkata.';
    ELSE
      v_night_permit_status := 'NOT_APPROVED';
      v_night_permit_reason := 'Night permit is not approved.';
    END IF;
  END IF;

  -- Credential revocation / expiry overrides overall status and blocks verification
  IF p_credential.status = 'revoked' THEN
    v_status_reason := 'This QR credential was revoked or replaced by a newly regenerated QR.';
    v_overall_status := 'not_verified';
    IF v_night_permit_status = 'APPROVED' THEN
      v_night_permit_status := 'REVOKED';
      v_night_permit_reason := 'The presented QR credential was revoked or regenerated; scan the driver''s latest QR.';
    END IF;
  ELSIF p_credential.status = 'expired' OR p_credential.expires_at <= p_now THEN
    v_status_reason := 'This QR credential has expired.';
    v_overall_status := 'not_verified';
    IF v_night_permit_status = 'APPROVED' THEN
      v_night_permit_status := 'EXPIRED';
      v_night_permit_reason := 'The presented QR credential has expired.';
    END IF;
  ELSIF NOT v_driver_verified THEN
    v_overall_status := 'not_verified';
    v_status_reason := 'Driver verification is inactive or not approved.';
  ELSIF NOT v_vehicle_verified THEN
    v_overall_status := 'not_verified';
    v_status_reason := 'Vehicle verification or active driver-vehicle assignment failed.';
  ELSIF NOT v_docs_healthy THEN
    v_overall_status := 'not_verified';
    v_status_reason := 'One or more mandatory driver or vehicle documents are expired or rejected.';
  ELSIF v_night_permit_status = 'APPROVED' THEN
    v_overall_status := 'verified';
    v_status_reason := 'Driver, vehicle, documents, and night permit are currently verified.';
  ELSE
    v_overall_status := 'partially_verified';
    v_status_reason := 'Driver and vehicle are verified, but the night permit is ' || pg_catalog.replace(v_night_permit_status, '_', ' ') || '.';
  END IF;

  IF p_include_police_details THEN
    IF v_driver.id IS NOT NULL THEN
      SELECT pg_catalog.coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'documentType', dd.document_type,
            'status', dd.status,
            'expiresOn', dd.expires_on
          )
          ORDER BY dd.document_type, dd.created_at DESC
        ),
        '[]'::jsonb
      )
      INTO v_driver_docs
      FROM public.driver_documents dd
      WHERE dd.driver_id = v_driver.id;
    END IF;

    IF v_vehicle.id IS NOT NULL THEN
      SELECT pg_catalog.coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'documentType', vd.document_type,
            'status', vd.status,
            'expiresOn', vd.expires_on
          )
          ORDER BY vd.document_type, vd.created_at DESC
        ),
        '[]'::jsonb
      )
      INTO v_vehicle_docs
      FROM public.vehicle_documents vd
      WHERE vd.vehicle_id = v_vehicle.id;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'result', p_base_result,
    'qrValid', (v_qr_valid AND p_base_result = 'valid'),
    'overallStatus', v_overall_status,
    'nightPermitStatus', v_night_permit_status,
    'nightPermitReason', v_night_permit_reason,
    'statusReason', v_status_reason,
    'checkedAt', p_now,
    'timezone', 'Asia/Kolkata',
    'localTime', v_local_time,
    'nightWindow', v_is_night,
    -- Legacy flat compatibility keys preserved for Flutter & existing callers
    'permitStatus', v_permit.status,
    'validFrom', v_permit.valid_from,
    'validUntil', v_permit.valid_until,
    'permitValidUntil', v_permit.valid_until,
    'driverStatus', v_driver.status,
    'registrationNumber', v_vehicle.registration_number,
    'vehicleType', v_vehicle.vehicle_type,
    'makeModel', v_vehicle.make_model,
    'vehicleStatus', v_vehicle.status,
    'driver', pg_catalog.jsonb_build_object(
      'displayName', pg_catalog.coalesce(v_profile.display_name, 'PS-5 Driver'),
      'verificationStatus', v_driver.status,
      'accountStatus', v_profile.account_status,
      'accountActive', (v_profile.account_status = 'active'),
      'verified', v_driver_verified
    ),
    'vehicle', pg_catalog.jsonb_build_object(
      'registrationNumber', v_vehicle.registration_number,
      'vehicleType', v_vehicle.vehicle_type,
      'makeModel', v_vehicle.make_model,
      'verificationStatus', v_vehicle.status,
      'assigned', v_has_assignment,
      'verified', v_vehicle_verified,
      'documentValidity', v_doc_validity,
      'documentSummary', pg_catalog.jsonb_build_object(
        'driverApproved', v_drv_approved,
        'driverPending', v_drv_pending,
        'driverExpired', v_drv_expired,
        'driverRejected', v_drv_rejected,
        'vehicleApproved', v_veh_approved,
        'vehiclePending', v_veh_pending,
        'vehicleExpired', v_veh_expired,
        'vehicleRejected', v_veh_rejected
      )
    ),
    'nightPermit', pg_catalog.jsonb_build_object(
      'status', v_night_permit_status,
      'rawStatus', v_permit.status,
      'referenceNumber', v_permit_ref,
      'validFrom', v_permit.valid_from,
      'validUntil', v_permit.valid_until,
      'reason', v_night_permit_reason
    )
  ) || CASE WHEN p_include_police_details THEN pg_catalog.jsonb_build_object(
    'permitId', v_permit.id,
    'driverId', v_driver.id,
    'vehicleId', v_vehicle.id,
    'permitPurpose', v_permit.purpose,
    'permitDecisionAt', v_permit.decision_at,
    'documentChecklist', pg_catalog.jsonb_build_object(
      'driverDocuments', v_driver_docs,
      'vehicleDocuments', v_vehicle_docs
    )
  ) ELSE '{}'::jsonb END;
END;
$function$;
REVOKE ALL ON FUNCTION public.ps5_build_qr_verification_payload(public.qr_credentials, text, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ps5_build_qr_verification_payload(public.qr_credentials, text, timestamptz, boolean) TO service_role;

-- Upgrade Police QR verification RPC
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_result text;
  v_credential public.qr_credentials%ROWTYPE;
BEGIN
  v_result := public.verify_driver_qr(p_token_hash, p_officer_user_id);
  IF p_token_hash IS NOT NULL THEN
    SELECT q.* INTO v_credential FROM public.qr_credentials q WHERE q.token_hash = p_token_hash;
  END IF;
  RETURN public.ps5_build_qr_verification_payload(v_credential, v_result, v_now, true);
END;
$function$;
REVOKE ALL ON FUNCTION public.verify_driver_qr_details(bytea, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_driver_qr_details(bytea, uuid) TO service_role;

-- Upgrade Passenger QR verification RPC (preserves booking ownership, driver/vehicle match, and zero PII)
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
  v_empty_cred public.qr_credentials%ROWTYPE;
  v_permit public.night_permits%ROWTYPE;
  v_driver public.drivers%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_result text := CASE WHEN p_token_hash IS NULL THEN 'missing' ELSE 'invalid' END;
  v_is_mismatch boolean := false;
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
        v_is_mismatch := true;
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
    pg_catalog.jsonb_build_object('result', v_result, 'driver_id', v_driver.id, 'vehicle_id', v_vehicle.id, 'night_window', (v_local_time >= time '22:00' OR v_local_time < time '06:00'))
  );

  IF v_is_mismatch THEN
    RETURN pg_catalog.jsonb_build_object(
      'result', 'mismatch',
      'qrValid', false,
      'overallStatus', 'not_verified',
      'nightPermitStatus', 'NOT_APPROVED',
      'nightPermitReason', 'This QR belongs to a different driver or vehicle than your assigned ride.',
      'statusReason', 'Mismatch: scanned QR credential does not match your assigned driver and vehicle.',
      'checkedAt', v_now,
      'timezone', 'Asia/Kolkata',
      'localTime', v_local_time,
      'nightWindow', (v_local_time >= time '22:00' OR v_local_time < time '06:00')
    );
  END IF;

  IF v_credential.id IS NULL THEN
    RETURN public.ps5_build_qr_verification_payload(v_empty_cred, v_result, v_now, false);
  END IF;

  RETURN public.ps5_build_qr_verification_payload(v_credential, v_result, v_now, false);
END;
$function$;
REVOKE ALL ON FUNCTION public.verify_passenger_driver_qr(bytea, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_passenger_driver_qr(bytea, uuid, uuid) TO service_role;
