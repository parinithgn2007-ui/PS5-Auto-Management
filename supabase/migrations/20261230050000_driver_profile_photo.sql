-- PS-5 Migration 13: mandatory driver profile photograph support.
-- Extends driver_documents.document_type to include 'photograph', syncs
-- profiles.avatar_path in trusted RPCs, supports pending photograph removal,
-- adds verification submission check, and blocks admin driver activation if missing.

DO $constraint$
DECLARE
  v_constraint_name text;
BEGIN
  SELECT c.conname INTO v_constraint_name
  FROM pg_constraint c
  WHERE c.conrelid = 'public.driver_documents'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%document_type%';

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.driver_documents DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END
$constraint$;

ALTER TABLE public.driver_documents
  ADD CONSTRAINT driver_documents_document_type_check
  CHECK (document_type IN ('license', 'identity', 'address', 'photograph', 'other'));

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
    IF p_document_type = 'photograph' THEN
      IF p_storage_path !~* '\.(jpe?g|png|webp)$' THEN
        RAISE EXCEPTION 'Driver photograph must be JPG, JPEG, PNG, or WEBP';
      END IF;
      -- Supersede any prior ungranted pending/rejected photograph row so one active photo entry remains.
      DELETE FROM public.driver_documents dd
      WHERE dd.driver_id = v_driver_id
        AND dd.document_type = 'photograph'
        AND dd.status IN ('pending', 'rejected')
        AND NOT EXISTS (
          SELECT 1 FROM public.document_access_grants g WHERE g.driver_document_id = dd.id
        );
    END IF;

    INSERT INTO public.driver_documents (driver_id, storage_bucket, storage_path, document_type, status, document_number_last4, expires_on)
    VALUES (v_driver_id, 'driver-documents', p_storage_path, p_document_type, 'pending', p_last4, p_expires_on)
    RETURNING id INTO v_doc_id;

    IF p_document_type = 'photograph' THEN
      UPDATE public.profiles SET avatar_path = p_storage_path WHERE id = p_driver_user_id;
    END IF;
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

CREATE OR REPLACE FUNCTION public.driver_remove_pending_photograph(p_driver_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_driver_id uuid;
  v_removed_path text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  SELECT d.id INTO v_driver_id FROM public.drivers d WHERE d.user_id = p_driver_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Driver profile not found';
  END IF;

  SELECT dd.storage_path INTO v_removed_path
  FROM public.driver_documents dd
  WHERE dd.driver_id = v_driver_id
    AND dd.document_type = 'photograph'
    AND dd.status IN ('pending', 'rejected')
  ORDER BY dd.created_at DESC
  LIMIT 1;

  IF v_removed_path IS NULL THEN
    RAISE EXCEPTION 'No removable pending driver photograph was found';
  END IF;

  DELETE FROM public.driver_documents dd
  WHERE dd.driver_id = v_driver_id
    AND dd.document_type = 'photograph'
    AND dd.status IN ('pending', 'rejected')
    AND NOT EXISTS (
      SELECT 1 FROM public.document_access_grants g WHERE g.driver_document_id = dd.id
    );

  UPDATE public.profiles SET avatar_path = NULL WHERE id = p_driver_user_id;
  RETURN v_removed_path;
END;
$function$;
REVOKE ALL ON FUNCTION public.driver_remove_pending_photograph(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_remove_pending_photograph(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.driver_submit_for_verification(p_driver_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_driver public.drivers%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_driver_user_id AND ur.role = 'driver' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Active driver role is required';
  END IF;
  SELECT d.* INTO v_driver FROM public.drivers d WHERE d.user_id = p_driver_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complete your driver profile before submitting for verification';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.driver_documents dd
    WHERE dd.driver_id = v_driver.id
      AND dd.document_type = 'photograph'
      AND dd.status IN ('pending', 'approved')
  ) THEN
    RAISE EXCEPTION 'Please upload your driver photograph before submitting for verification.';
  END IF;

  INSERT INTO public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES (
    p_driver_user_id,
    'driver',
    'driver.verification_submitted',
    'drivers',
    v_driver.id,
    pg_catalog.jsonb_build_object('status', v_driver.status, 'has_photograph', true)
  );

  RETURN pg_catalog.jsonb_build_object('driverId', v_driver.id, 'status', v_driver.status, 'submitted', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.driver_submit_for_verification(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_submit_for_verification(uuid) TO service_role;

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
  IF p_decision = 'approve' AND NOT EXISTS (
    SELECT 1 FROM public.driver_documents dd
    WHERE dd.driver_id = p_driver_id
      AND dd.document_type = 'photograph'
      AND dd.status IN ('pending', 'approved')
  ) THEN
    RAISE EXCEPTION 'Driver profile photograph is required before driver activation';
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
