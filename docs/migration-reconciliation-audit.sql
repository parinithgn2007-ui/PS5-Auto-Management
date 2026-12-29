-- PS-5 migration reconciliation audit (READ ONLY)
--
-- Beginner instructions:
--   1. Open this file and run it in the Supabase SQL Editor for the intended project.
--   2. Review every result set. A result of "missing" is evidence only; this script
--      does not create, repair, or apply anything.
--   3. Compare the catalog definitions printed below with the corresponding local
--      files in supabase/migrations/.
--
-- Safety: this file contains SELECT statements only. It does not create temp objects,
-- change migration history, invoke application RPCs, or write to Storage/database.
-- PostgreSQL catalogs describe the live database; they cannot read local migration
-- files. The expected-object manifest below was transcribed from M1-M10 and should
-- be checked against those files whenever the migration source changes.

-- ============================================================================
-- 1. Migration history table and recorded versions
-- ============================================================================
SELECT
  CASE
    WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL
      THEN 'NOT FOUND: supabase_migrations.schema_migrations'
    ELSE 'FOUND: supabase_migrations.schema_migrations (contents follow)'
  END AS migration_history_status,
  CASE
    WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL
      THEN NULL::xml
    ELSE query_to_xml(
      'SELECT * FROM supabase_migrations.schema_migrations ORDER BY version',
      false,
      true,
      ''
    )
  END AS migration_history_rows;

-- Expected local migration versions and exact filenames. This is a reference list,
-- not proof that any version was executed or recorded remotely.
WITH expected_migrations(version, filename) AS (
  VALUES
    ('20261229170000', '20261229170000_identity_and_roles.sql'),
    ('20261229180000', '20261229180000_driver_vehicle_management.sql'),
    ('20261229190000', '20261229190000_stands_and_fare_policy.sql'),
    ('20261229200000', '20261229200000_night_permits_and_qr.sql'),
    ('20261229210000', '20261229210000_bookings_offers_rides_otp.sql'),
    ('20261229220000', '20261229220000_payments.sql'),
    ('20261229230000', '20261229230000_police_enforcement.sql'),
    ('20261230000000', '20261230000000_citizen_services_and_emergency.sql'),
    ('20261230010000', '20261230010000_audit_and_document_access.sql'),
    ('20261230020000', '20261230020000_phase5_backend_workflows.sql')
)
SELECT version, filename
FROM expected_migrations
ORDER BY version;

-- ============================================================================
-- 2. M1 expected columns compared with actual columns
-- ============================================================================
WITH expected(table_name, column_name, udt_name, is_nullable) AS (
  VALUES
    ('profiles', 'id', 'uuid', 'NO'),
    ('profiles', 'display_name', 'text', 'NO'),
    ('profiles', 'phone', 'text', 'YES'),
    ('profiles', 'email', 'text', 'YES'),
    ('profiles', 'avatar_path', 'text', 'YES'),
    ('profiles', 'account_status', 'text', 'NO'),
    ('profiles', 'created_at', 'timestamptz', 'NO'),
    ('profiles', 'updated_at', 'timestamptz', 'NO'),
    ('user_roles', 'id', 'uuid', 'NO'),
    ('user_roles', 'user_id', 'uuid', 'NO'),
    ('user_roles', 'role', 'text', 'NO'),
    ('user_roles', 'granted_by', 'uuid', 'YES'),
    ('user_roles', 'granted_at', 'timestamptz', 'NO'),
    ('user_roles', 'revoked_at', 'timestamptz', 'YES'),
    ('user_roles', 'revoked_by', 'uuid', 'YES')
), actual AS (
  SELECT table_name, column_name, udt_name, is_nullable, column_default
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name IN ('profiles', 'user_roles')
)
SELECT
  COALESCE(e.table_name, a.table_name) AS table_name,
  COALESCE(e.column_name, a.column_name) AS column_name,
  e.udt_name AS expected_type,
  a.udt_name AS actual_type,
  e.is_nullable AS expected_nullable,
  a.is_nullable AS actual_nullable,
  a.column_default AS actual_default,
  CASE
    WHEN e.column_name IS NULL THEN 'UNEXPECTED COLUMN'
    WHEN a.column_name IS NULL THEN 'MISSING COLUMN'
    WHEN e.udt_name <> a.udt_name OR e.is_nullable <> a.is_nullable THEN 'TYPE/NULLABILITY DRIFT'
    ELSE 'MATCH (review actual_default against M1)'
  END AS audit_result
FROM expected e
FULL JOIN actual a USING (table_name, column_name)
ORDER BY 1, 2;

-- All actual M1 constraints, including primary/foreign/check/unique definitions.
-- Compare names and pg_get_constraintdef output with M1's inline and table constraints.
SELECT
  c.conrelid::regclass AS table_name,
  c.conname AS constraint_name,
  CASE c.contype
    WHEN 'p' THEN 'PRIMARY KEY'
    WHEN 'f' THEN 'FOREIGN KEY'
    WHEN 'c' THEN 'CHECK'
    WHEN 'u' THEN 'UNIQUE'
    WHEN 'x' THEN 'EXCLUSION'
    ELSE c.contype::text
  END AS constraint_type,
  pg_get_constraintdef(c.oid, true) AS definition,
  c.convalidated AS validated
FROM pg_constraint c
WHERE c.connamespace = 'public'::regnamespace
  AND c.conrelid IN (to_regclass('public.profiles'), to_regclass('public.user_roles'))
ORDER BY c.conrelid::regclass::text, c.conname;

-- Expected M1 indexes compared to indexes that actually exist.
WITH expected(index_name, table_name, is_unique, predicate) AS (
  VALUES
    ('profiles_pkey', 'profiles', true, NULL),
    ('user_roles_pkey', 'user_roles', true, NULL),
    ('user_roles_one_active_role_per_user_idx', 'user_roles', true, 'revoked_at IS NULL'),
    ('user_roles_active_role_lookup_idx', 'user_roles', false, 'revoked_at IS NULL'),
    ('user_roles_history_lookup_idx', 'user_roles', false, NULL)
), actual AS (
  SELECT indexname AS index_name, tablename AS table_name, indexdef
  FROM pg_indexes
  WHERE schemaname = 'public' AND tablename IN ('profiles', 'user_roles')
)
SELECT
  COALESCE(e.index_name, a.index_name) AS index_name,
  COALESCE(e.table_name, a.table_name) AS table_name,
  e.is_unique AS expected_unique,
  a.indexdef AS actual_definition,
  CASE
    WHEN e.index_name IS NULL THEN 'UNEXPECTED M1-TABLE INDEX (review whether added later)'
    WHEN a.index_name IS NULL THEN 'MISSING M1 INDEX'
    ELSE 'PRESENT (compare actual_definition with M1; expected predicate: ' || COALESCE(e.predicate, '<none>') || ')'
  END AS audit_result
FROM expected e
FULL JOIN actual a USING (index_name, table_name)
ORDER BY 1;

-- RLS enabled/forced state for M1 tables.
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname IN ('profiles', 'user_roles')
ORDER BY c.relname;

-- Actual M1 and later policies on M1 tables. The policy expression is authoritative
-- for comparison; policies from M9 may legitimately add access paths after M1.
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('profiles', 'user_roles')
ORDER BY tablename, policyname;

-- Expected M1 policies, with presence status. Additional policies are shown above.
WITH expected(table_name, policy_name, command_name) AS (
  VALUES
    ('profiles', 'profiles_select_own', 'SELECT'),
    ('profiles', 'profiles_insert_own', 'INSERT'),
    ('profiles', 'profiles_update_own', 'UPDATE'),
    ('user_roles', 'user_roles_select_own_active', 'SELECT')
)
SELECT e.table_name, e.policy_name, e.command_name,
       CASE WHEN p.policyname IS NULL THEN 'MISSING' ELSE 'PRESENT; inspect policy definition above' END AS status
FROM expected e
LEFT JOIN pg_policies p
  ON p.schemaname = 'public' AND p.tablename = e.table_name AND p.policyname = e.policy_name
ORDER BY e.table_name, e.policy_name;

-- Actual triggers and trigger function definitions on M1 tables.
SELECT
  t.tgrelid::regclass AS table_name,
  t.tgname AS trigger_name,
  pg_get_triggerdef(t.oid, true) AS trigger_definition,
  p.oid::regprocedure AS function_name,
  pg_get_functiondef(p.oid) AS function_definition
FROM pg_trigger t
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal
  AND t.tgrelid IN (to_regclass('public.profiles'), to_regclass('public.user_roles'))
ORDER BY t.tgrelid::regclass::text, t.tgname;

-- Expected M1 trigger presence.
SELECT
  'profiles' AS table_name,
  'profiles_set_updated_at' AS trigger_name,
  EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = to_regclass('public.profiles')
      AND t.tgname = 'profiles_set_updated_at' AND NOT t.tgisinternal
  ) AS exists;

-- Effective table and column grants visible through information_schema.
-- Compare these with M1: profiles table SELECT; limited INSERT/UPDATE columns;
-- user_roles limited SELECT columns; service_role full table privileges.
SELECT grantee, table_schema, table_name, privilege_type, is_grantable
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name IN ('profiles', 'user_roles')
ORDER BY table_name, grantee, privilege_type;

SELECT grantee, table_schema, table_name, column_name, privilege_type, is_grantable
FROM information_schema.role_column_grants
WHERE table_schema = 'public' AND table_name IN ('profiles', 'user_roles')
ORDER BY table_name, grantee, column_name, privilege_type;

-- Function ACL, owner and security/search-path metadata for M1's trigger function.
SELECT
  p.oid::regprocedure AS function_name,
  pg_get_userbyid(p.proowner) AS owner_name,
  p.prosecdef AS security_definer,
  p.proconfig AS function_settings,
  p.proacl AS raw_acl,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute
FROM pg_proc p
WHERE p.oid = to_regprocedure('public.set_profiles_updated_at()');

-- ============================================================================
-- 3. M2-M10 expected tables and actual existence
-- ============================================================================
WITH expected_migration_tables(migration_version, table_name) AS (
  VALUES
    ('20261229180000', 'drivers'),
    ('20261229180000', 'vehicles'),
    ('20261229180000', 'vehicle_driver_assignments'),
    ('20261229180000', 'driver_documents'),
    ('20261229180000', 'vehicle_documents'),
    ('20261229180000', 'driver_review_history'),
    ('20261229180000', 'vehicle_review_history'),
    ('20261229190000', 'auto_stands'),
    ('20261229190000', 'fare_rules'),
    ('20261229200000', 'night_permits'),
    ('20261229200000', 'night_permit_review_history'),
    ('20261229200000', 'qr_credentials'),
    ('20261229200000', 'night_permit_verifications'),
    ('20261229210000', 'driver_presence'),
    ('20261229210000', 'ride_bookings'),
    ('20261229210000', 'ride_offers'),
    ('20261229210000', 'ride_cancellations'),
    ('20261229210000', 'ride_state_history'),
    ('20261229210000', 'ride_otp_challenges'),
    ('20261229220000', 'fare_records'),
    ('20261229220000', 'ride_payments'),
    ('20261229220000', 'payment_attempts'),
    ('20261229220000', 'payment_status_history'),
    ('20261229220000', 'payment_disputes'),
    ('20261229230000', 'inspections'),
    ('20261229230000', 'violations'),
    ('20261229230000', 'enforcement_actions'),
    ('20261229230000', 'enforcement_action_history'),
    ('20261229230000', 'evidence'),
    ('20261230000000', 'grievances'),
    ('20261230000000', 'grievance_updates'),
    ('20261230000000', 'grievance_evidence'),
    ('20261230000000', 'emergency_reports'),
    ('20261230000000', 'emergency_report_evidence'),
    ('20261230000000', 'notifications'),
    ('20261230000000', 'notification_deliveries'),
    ('20261230010000', 'audit_logs'),
    ('20261230010000', 'security_events'),
    ('20261230010000', 'document_access_grants'),
    ('20261230020000', 'edge_rate_limits'),
    ('20261230020000', 'razorpay_webhook_events')
)
SELECT
  migration_version,
  table_name,
  CASE WHEN to_regclass(format('public.%I', table_name)) IS NULL THEN 'MISSING' ELSE 'PRESENT' END AS live_status
FROM expected_migration_tables
ORDER BY migration_version, table_name;

-- All public base tables/views, classified against the M1-M10 expected manifest.
-- Rows marked NOT IN MANIFEST may be pre-existing Supabase/application objects or drift;
-- investigate before treating them as unexpected.
WITH expected(table_name) AS (
  VALUES
    ('profiles'), ('user_roles'),
    ('drivers'), ('vehicles'), ('vehicle_driver_assignments'), ('driver_documents'), ('vehicle_documents'), ('driver_review_history'), ('vehicle_review_history'),
    ('auto_stands'), ('fare_rules'),
    ('night_permits'), ('night_permit_review_history'), ('qr_credentials'), ('night_permit_verifications'),
    ('driver_presence'), ('ride_bookings'), ('ride_offers'), ('ride_cancellations'), ('ride_state_history'), ('ride_otp_challenges'),
    ('fare_records'), ('ride_payments'), ('payment_attempts'), ('payment_status_history'), ('payment_disputes'),
    ('inspections'), ('violations'), ('enforcement_actions'), ('enforcement_action_history'), ('evidence'),
    ('grievances'), ('grievance_updates'), ('grievance_evidence'), ('emergency_reports'), ('emergency_report_evidence'), ('notifications'), ('notification_deliveries'),
    ('audit_logs'), ('security_events'), ('document_access_grants'),
    ('edge_rate_limits'), ('razorpay_webhook_events')
)
SELECT c.relname AS object_name, c.relkind AS object_kind,
       CASE WHEN e.table_name IS NULL THEN 'NOT IN M1-M10 TABLE MANIFEST; REVIEW' ELSE 'IN M1-M10 MANIFEST' END AS classification
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN expected e ON e.table_name = c.relname
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
ORDER BY classification, object_name;

-- ============================================================================
-- 4. Actual indexes, policies, triggers, functions and Storage buckets
--    for comparison with the exact M2-M10 source files
-- ============================================================================
-- Actual indexes on migration-owned tables. Includes unexpected indexes and exact
-- definitions (keys, uniqueness, predicates) for manual source comparison.
SELECT schemaname, tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN (
    'drivers','vehicles','vehicle_driver_assignments','driver_documents','vehicle_documents','driver_review_history','vehicle_review_history',
    'auto_stands','fare_rules','night_permits','night_permit_review_history','qr_credentials','night_permit_verifications',
    'driver_presence','ride_bookings','ride_offers','ride_cancellations','ride_state_history','ride_otp_challenges',
    'fare_records','ride_payments','payment_attempts','payment_status_history','payment_disputes',
    'inspections','violations','enforcement_actions','enforcement_action_history','evidence',
    'grievances','grievance_updates','grievance_evidence','emergency_reports','emergency_report_evidence','notifications','notification_deliveries',
    'audit_logs','security_events','document_access_grants','edge_rate_limits','razorpay_webhook_events'
  )
ORDER BY tablename, indexname;

-- Actual RLS status and policies for every existing M2-M10 table.
SELECT n.nspname AS schema_name, c.relname AS table_name,
       c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'drivers','vehicles','vehicle_driver_assignments','driver_documents','vehicle_documents','driver_review_history','vehicle_review_history',
    'auto_stands','fare_rules','night_permits','night_permit_review_history','qr_credentials','night_permit_verifications',
    'driver_presence','ride_bookings','ride_offers','ride_cancellations','ride_state_history','ride_otp_challenges',
    'fare_records','ride_payments','payment_attempts','payment_status_history','payment_disputes',
    'inspections','violations','enforcement_actions','enforcement_action_history','evidence',
    'grievances','grievance_updates','grievance_evidence','emergency_reports','emergency_report_evidence','notifications','notification_deliveries',
    'audit_logs','security_events','document_access_grants','edge_rate_limits','razorpay_webhook_events'
  )
ORDER BY c.relname;

SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'drivers','vehicles','vehicle_driver_assignments','driver_documents','vehicle_documents','driver_review_history','vehicle_review_history',
    'auto_stands','fare_rules','night_permits','night_permit_review_history','qr_credentials','night_permit_verifications',
    'driver_presence','ride_bookings','ride_offers','ride_cancellations','ride_state_history','ride_otp_challenges',
    'fare_records','ride_payments','payment_attempts','payment_status_history','payment_disputes',
    'inspections','violations','enforcement_actions','enforcement_action_history','evidence',
    'grievances','grievance_updates','grievance_evidence','emergency_reports','emergency_report_evidence','notifications','notification_deliveries',
    'audit_logs','security_events','document_access_grants','edge_rate_limits','razorpay_webhook_events'
  )
ORDER BY tablename, policyname;

-- Actual non-internal triggers and their function definitions for migration tables.
SELECT t.tgrelid::regclass AS table_name, t.tgname AS trigger_name,
       pg_get_triggerdef(t.oid, true) AS trigger_definition,
       p.oid::regprocedure AS function_name,
       pg_get_functiondef(p.oid) AS function_definition
FROM pg_trigger t
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal
  AND t.tgrelid IN (
    SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN (
      'drivers','vehicles','vehicle_driver_assignments','driver_documents','vehicle_documents','driver_review_history','vehicle_review_history',
      'auto_stands','fare_rules','night_permits','night_permit_review_history','qr_credentials','night_permit_verifications',
      'driver_presence','ride_bookings','ride_offers','ride_cancellations','ride_state_history','ride_otp_challenges',
      'fare_records','ride_payments','payment_attempts','payment_status_history','payment_disputes',
      'inspections','violations','enforcement_actions','enforcement_action_history','evidence',
      'grievances','grievance_updates','grievance_evidence','emergency_reports','emergency_report_evidence','notifications','notification_deliveries',
      'audit_logs','security_events','document_access_grants','edge_rate_limits','razorpay_webhook_events'
    )
  )
ORDER BY t.tgrelid::regclass::text, t.tgname;

-- Public functions declared by M2-M10. Definitions, owner, SECURITY DEFINER flag,
-- search_path settings and ACL are emitted for manual comparison with source.
SELECT p.oid::regprocedure AS function_name,
       pg_get_userbyid(p.proowner) AS owner_name,
       p.prosecdef AS security_definer,
       p.proconfig AS function_settings,
       p.proacl AS raw_acl,
       pg_get_functiondef(p.oid) AS function_definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'set_updated_at','has_active_role','protect_fare_rule_version','calculate_ps5_fare',
    'decide_night_permit','regenerate_driver_qr','verify_driver_qr','ps5_haversine_km',
    'list_next_driver_candidates','create_ride_booking','confirm_ride_offer','issue_pickup_otp','verify_pickup_otp',
    'capture_ps5_fare_record','require_successful_upi_before_confirmation','record_cash_collection',
    'require_active_police_attribution','apply_ps5_enforcement_restriction','reject_audit_log_mutation',
    'audit_document_access_grant','audit_ps5_sensitive_event','consume_ps5_rate_limit',
    'admin_review_driver','admin_review_vehicle','police_record_driver_review','police_record_vehicle_review',
    'police_review_driver_document','police_review_vehicle_document','submit_driver_night_permit_request',
    'grant_inspection_document_access','revoke_inspection_document_access','admin_assign_vehicle',
    'set_driver_presence','offer_next_driver','respond_to_ride_offer','expire_ride_offer',
    'passenger_reject_ride_offer','cancel_ps5_booking','apply_razorpay_webhook_event',
    'initialize_cash_due_payment','audit_ps5_document_review','audit_ps5_vehicle_assignment'
  )
ORDER BY p.proname, p.oid::regprocedure::text;

-- Storage buckets and bucket-scoped policies (M2, M7, M8, M9). A missing storage
-- schema/table is reported as a status row instead of making the script fail.
SELECT
  CASE WHEN to_regclass('storage.buckets') IS NULL THEN 'storage.buckets NOT FOUND' ELSE 'storage.buckets FOUND' END AS storage_catalog_status,
  CASE WHEN to_regclass('storage.objects') IS NULL THEN 'storage.objects NOT FOUND' ELSE 'storage.objects FOUND' END AS storage_objects_status;

SELECT CASE
  WHEN to_regclass('storage.buckets') IS NULL THEN NULL::xml
  ELSE query_to_xml(
    $$SELECT id, name, public, file_size_limit, allowed_mime_types
      FROM storage.buckets
      WHERE id IN ('driver-documents', 'vehicle-documents', 'enforcement-evidence', 'complaint-evidence')
      ORDER BY id$$,
    false, true, ''
  )
END AS expected_private_storage_buckets;

SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects'
ORDER BY policyname;

-- ============================================================================
-- 5. Catalog-level consistency signals / limitations
-- ============================================================================
-- Foreign keys that are unvalidated or point outside the expected application tables
-- are surfaced for review. This is not a full semantic proof of each migration.
SELECT conrelid::regclass AS source_table, conname,
       confrelid::regclass AS referenced_table,
       pg_get_constraintdef(oid, true) AS definition,
       convalidated
FROM pg_constraint
WHERE contype = 'f'
  AND connamespace = 'public'::regnamespace
  AND conrelid::regclass::text LIKE 'public.%'
ORDER BY conrelid::regclass::text, conname;

-- Read-only script limitations:
-- * It cannot prove which SQL statements ran, nor read local migration files from the
--   hosted SQL Editor. Compare the emitted definitions to local M1-M10 source.
-- * A present object may have been created manually or by another migration; presence
--   is not evidence that a migration version is correctly recorded.
-- * Grants shown are catalog-visible grants; effective access also depends on role
--   membership, ownership, BYPASSRLS, function behavior, and Supabase platform roles.
-- * RLS catalog inspection does not execute policies as each user role.
-- * Storage bucket contents and external service configuration are not inspected.
-- * Do not use this audit output alone to mark migrations applied or to run repair/push.
