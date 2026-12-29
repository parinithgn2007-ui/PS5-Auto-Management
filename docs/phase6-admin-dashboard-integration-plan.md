# PS-5 Phase 6 — Admin Dashboard Backend Integration Readiness

**Scope:** read-only audit and deployment plan for M2–M10 and the existing Edge Functions. This document does not deploy, apply, or alter the hosted Supabase project.

## Current status and safe conclusion

- The linked hosted project records M1 (`20261229170000_identity_and_roles.sql`) as applied. Read-only catalog inspection matched hosted M1 columns, nine constraints, five indexes, RLS state, four policies, trigger/function security settings, and effective table/column privileges to the source.
- M2 through M10 are listed as pending in the linked migration history. No M2-M10 migration was executed.
- Edge Function source and `supabase/config.toml` are present. Deployment is unconfirmed and functions have not been runtime-tested.
- Source review fixes now require an active driver role for dispatch candidates, reject approval of already expired documents, and permit reconciliation of previously unmatched verified webhook events. These are source/test changes only; they have not been PostgreSQL-tested.
- M1 provides the signed-in administrator’s own `profiles` row and active `user_roles` row. It does **not** provide an all-user directory. The current Admin Dashboard therefore has one real identity source and explicit unavailable states for operational records.
- Migration source statically references prior migration objects in order. No direct table/function name collision with M1 was found. This is not proof that migrations apply cleanly: M2–M10 contain non-idempotent `CREATE TABLE`, index, trigger, and policy statements and will conflict if any of those objects already exist.
- Standalone Supabase CLI, `psql`, Docker, Deno, and Flutter executables are unavailable; Supabase CLI 3.8.0 was run through `npx.cmd`. No PostgreSQL migration execution, local reset, RLS behavior test, or Edge Function runtime test was performed. The linked production project was queried only with explicit read-only catalog/list commands.

## Ordered migration map

| Stage | Migration file | Creates / changes | Required prior objects and notable behavior |
|---|---|---|---|
| A1 | `supabase/migrations/20261229180000_driver_vehicle_management.sql` | `drivers`, `vehicles`, `vehicle_driver_assignments`, driver/vehicle document metadata, review history; partial unique assignment indexes; updated-at triggers; RLS and private `driver-documents` / `vehicle-documents` buckets and policies. | Requires M1 `profiles`, `user_roles`, Supabase `storage` schema and standard Supabase roles. Adds authenticated `user_roles.revoked_at` column-level SELECT for role predicates; RLS still limits role rows to the caller. No admin user-directory access. |
| A2 | `supabase/migrations/20261229190000_stands_and_fare_policy.sql` | `auto_stands`, versioned district `fare_rules`; active-policy indexes; `has_active_role`; fare immutability and calculation functions; read policies. | Requires M1 `user_roles` and M2 `set_updated_at()`. `has_active_role(text)` is `SECURITY DEFINER`, uses an empty search path and qualified names. Fare calculation is service-role-only. Authenticated clients get read grants, not policy/stand write grants. |
| A3 | `supabase/migrations/20261229200000_night_permits_and_qr.sql` | `night_permits`, review history, hash-only `qr_credentials`, verification history; decision, QR issue and QR verification functions; role-scoped read policies. | Requires M2 driver/vehicle/assignment tables and M1 profile/role tables. Permit decision is intended for police; QR issuer policy remains pending. QR raw tokens must stay in trusted function responses and only hashes are stored. |
| B1 | `supabase/migrations/20261229210000_bookings_offers_rides_otp.sql` | Driver presence; `ride_bookings`, sequential `ride_offers`, cancellation/state history and OTP challenges; route helper and booking/offer/OTP RPCs; RLS. | Requires M2 driver, vehicle, assignment; M3 fare rule; M4 night permit; M1 profile/role. Booking reads are participant-scoped; no admin oversight policy is defined here. Candidate dispatch depends on trusted routing in Edge Functions; do not treat the SQL haversine helper as an allowed route-distance substitute. |
| B2 | `supabase/migrations/20261229220000_payments.sql` | Fare snapshots, `ride_payments`, attempts, status history and disputes; fare snapshot, UPI-confirmation guard, cash collection functions; RLS. | Requires M5 bookings and M3 fare rules. `fare_records` has an admin oversight SELECT policy; `ride_payments`, payment history and disputes do not grant an admin-wide read. UPI order creation remains blocked by the approved fare-timing issue. |
| C1 | `supabase/migrations/20261229230000_police_enforcement.sql` | Inspections, violations, enforcement actions/history and evidence metadata; police attribution and enforcement-restriction triggers; private evidence bucket and role-scoped reads. | Requires M2 drivers/vehicles, M5 bookings, M1 roles/profiles and Supabase Storage. Admin policies are read/oversight only; police operational writes must use trusted processes and remain attributed to an active police role. |
| C2 | `supabase/migrations/20261230000000_citizen_services_and_emergency.sql` | Grievances/updates/evidence, emergency reports/evidence, notifications and delivery metadata; status triggers and RLS. | Requires M2 drivers, M5 bookings and M6 fare records. Admin SELECT policies exist for grievances and emergency reports. Evidence objects have no authenticated direct Storage policy; do not return public URLs. Notifications are recipient-scoped, not an admin inbox. |
| C3 | `supabase/migrations/20261230010000_audit_and_document_access.sql` | Append-only `audit_logs`, `security_events`, inspection-bound `document_access_grants`; audit triggers across M1–M8 objects; police grant-based document metadata and Storage policies. | Requires all applicable tables from M1–M8, including inspections, document metadata, and grievance/payment/enforcement history. Admin can read audit/security events and grant metadata. Police document reads require a live, inspection-bound grant and active police role. |
| D | `supabase/migrations/20261230020000_phase5_backend_workflows.sql` | Private rate-limit and webhook-idempotency tables; trusted review, assignment, dispatch, cancellation, payment and document-grant RPCs; audit triggers. | Requires M1–M9. RPC execute grants are for `service_role` only; Edge Functions authenticate the user, reload canonical role, rate-limit and then call RPCs. Functions do not make the browser a privileged caller. |

### Static dependency, constraint and policy review

- Foreign keys flow forward as expected: M2→M1; M3→M1; M4→M2/M1; M5→M2–M4/M1; M6→M3/M5/M2/M1; M7→M2/M5/M1; M8→M2/M5/M6/M1; M9→M2/M7/M8/M6/M5/M4/M3/M1; M10→M1–M9. This is why migrations must remain in timestamp order.
- The chain adds normalized unique indexes for license/registration/stand codes; one-active assignment indexes; one-active district fare policy; one-active QR per driver; one-open dispatch uniqueness; participant/status history indexes; payment/provider idempotency; and document-grant expiry/lookup indexes. The indexes do not make repeated migration execution safe.
- Each migration enables RLS on its application tables. Authenticated grants are generally column-scoped or SELECT-only; sensitive transition functions are revoked from ordinary roles and granted to `service_role`. Audit is append-only. M2/M7/M8/M9 add Storage policies without making buckets public.
- M3 redefines the M2 `public.set_updated_at()` helper via `CREATE OR REPLACE`; this is an intentional same-signature replacement. M1’s `set_profiles_updated_at()` is a different function. M2’s grant of `user_roles.revoked_at` is required for the later role predicates. No other M1 name collision was found statically.
- M9 installs triggers that reference tables from M1–M8, so it must not be cherry-picked or applied ahead of those migrations. M10 likewise references the full chain.
- The SQL has not been executed. Syntax, trigger interactions, grants under the hosted Postgres version, existing remote object drift, and policy behavior remain unverified. Do not treat static inspection as proof of safe deployment.

## Admin query and operation boundaries

Use the authenticated Supabase client for reads only where both column grants and RLS permit them. Paginate and select a minimal column set. Never use the service-role key in the web app.

| Dashboard module | Safe authenticated-admin reads after its migration is deployed | Trusted operation / blocked area |
|---|---|---|
| Account directory and role management | **No all-user query.** M1 profile and role policies expose only the signed-in account. | No role-management Edge Function or profile-status operation exists. Do not infer a user list from driver/vehicle IDs or query as service role. |
| Drivers/vehicles/doc expiry/review history | M2 admin SELECT policies allow permitted driver/vehicle columns, document metadata including `expires_on`, assignments and review histories. Do not select restricted license number, suspension remarks, or document bytes unless the exact grant allows it. | M10-backed document approval/rejection is police-only; final driver/vehicle verification and assignment remain administrator actions after deployment. No authenticated direct status writes. |
| Stands and fare policy | M3 permits authenticated reads; active records are generally readable, admins can read all rows. | There is no admin Edge Function for stand writes, fare proposals, authority approval, or activation. Service-role-only table writes are not a frontend option. |
| Night permits | M4 allows admins and police to read permit/review/verification records within its grants. | `permit-qr` permit decisions are police-only. QR issuer roles remain pending; no admin QR issue control. |
| Ride bookings/offers | No admin-wide RLS policy in M5; booking/offer data is participant-scoped. | Existing booking/workflow functions are passenger/driver operations, not admin monitoring endpoints. A separately designed, audited least-privilege admin read model is needed before live ride monitoring. |
| Fare records/payments | M6 allows admins to read fare records. | M6 provides no admin-wide read for `ride_payments`, payment history, or disputes. `payments` supports driver cash collection and passenger dispute intake; UPI creation fails closed. Payment administration/reconciliation is not implemented. |
| Enforcement | M7 has admin oversight reads for inspections, violations, enforcement actions/history, and evidence metadata. | Police-only operation authority remains. Evidence metadata read does not grant direct private object access. |
| Complaints/emergency reports | M8 has admin oversight SELECT policies for case rows, updates/evidence metadata according to policy, and emergency report rows/evidence metadata. Use minimal columns and pagination because descriptions/locations are sensitive. | `citizen-services` only accepts passenger grievance and passenger/driver emergency intake. No admin assignment, escalation, status update, or evidence-download function exists. Storage has no direct authenticated evidence-object policy. |
| Audit | M9 permits admins to read `audit_logs`, `security_events`, and document-grant metadata; audit log writes/deletes are not client operations. | No edits/deletes. M10’s sensitive changes add audit triggers. Review that audit payloads are appropriate before exposing them in a broad admin screen. |
| Notifications | Recipient-only reads in M8. | No admin-wide notification feed and no push/SMS/email channel configuration. |

All Edge Functions are currently source-only until deployment is explicitly confirmed. The function contracts and pending settings are documented in [`edge-functions-setup.md`](edge-functions-setup.md). In particular, `driver-vehicle-admin`, `permit-qr`, `document-access`, ride workflows, payments and the worker depend on M10 and/or earlier migrations; deploying a function before its database dependencies will fail. `citizen-services` does not provide admin case-management operations.

## Staged deployment and integration plan

### Stage 0 — Establish remote baseline (read-only first)

**Files:** M1 `20261229170000_identity_and_roles.sql` plus hosted database state.

1. Confirm the target project reference by an authorized operator; do not paste database passwords or keys into chat or commit them.
2. With the current CLI, link only the intended project, then inspect migration history:

   ```powershell
   supabase login
   supabase link --project-ref <project-ref>
   supabase migration list --remote
   ```

3. In the Supabase Dashboard or a read-only SQL session, verify M1 tables, active-role partial unique index, RLS state, grants/policies and the existing administrator’s profile/active role. Compare the actual definitions with M1 source. Check for manually created M2–M10 objects or partial prior deployment before proceeding.
4. If M1 is present and equivalent in schema but missing only from Supabase migration history, an authorized operator may repair **history only** after review:

   ```powershell
   supabase migration repair --status applied 20261229170000 --remote
   ```

   This command changes the remote migration tracking table, not application schema. Do not run it unless equivalence is verified. Supabase documents that a manual remote schema change can desynchronize migration history and that repair changes history only ([migration deployment and repair](https://supabase.com/docs/guides/deployment/database-migrations)).

**Read-only SQL checks:**

```sql
select to_regclass('public.profiles') as profiles,
       to_regclass('public.user_roles') as user_roles,
       to_regclass('public.user_roles_one_active_role_per_user_idx') as one_active_role_index;

select c.relname, c.relrowsecurity, c.relforcerowsecurity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('profiles', 'user_roles')
order by c.relname;

select tablename, policyname, roles, cmd
from pg_policies
where schemaname = 'public' and tablename in ('profiles', 'user_roles')
order by tablename, policyname;
```

**Gate:** stop on schema drift, unexpected objects, missing RLS, or an unresolved M1 history discrepancy. Do not “repair” by rerunning M1.

### Stage A — Driver, vehicle, fare and permit foundation

**Files in order:**

1. `20261229180000_driver_vehicle_management.sql`
2. `20261229190000_stands_and_fare_policy.sql`
3. `20261229200000_night_permits_and_qr.sql`

**Dependencies:** M1; then M2 for M3/M4 driver/vehicle/assignment references. Needs Supabase `storage` schema and `authenticated`/`service_role` roles. Fare changes still require approved transport-authority workflow; QR issuer policy remains pending.

**Risks:** non-idempotent tables/policies/indexes; M2 writes bucket privacy to `public=false` on conflict and creates policies in `storage.objects`; inspect for existing names before apply. M2 admin visibility is column-limited. M3 replaces the M2 `set_updated_at()` helper. M4 decisions are police-only and QR issuance is not enabled until issuer roles are approved/configured.

**Read-only verification SQL after a disposable local reset (or later, an approved remote deployment):**

```sql
select name, to_regclass('public.' || name) as relation
from (values ('drivers'), ('vehicles'), ('vehicle_driver_assignments'),
             ('driver_documents'), ('vehicle_documents'), ('driver_review_history'),
             ('vehicle_review_history'), ('auto_stands'), ('fare_rules'),
             ('night_permits'), ('night_permit_review_history'), ('qr_credentials'),
             ('night_permit_verifications')) as expected(name);

select c.relname, c.relrowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in
 ('drivers','vehicles','vehicle_driver_assignments','driver_documents','vehicle_documents',
  'driver_review_history','vehicle_review_history','auto_stands','fare_rules','night_permits',
  'night_permit_review_history','qr_credentials','night_permit_verifications')
order by c.relname;

select id, name, public from storage.buckets
where id in ('driver-documents','vehicle-documents');

select policyname, tablename, roles, cmd from pg_policies
where schemaname = 'public' and tablename in
 ('drivers','vehicles','vehicle_driver_assignments','driver_documents','vehicle_documents',
  'auto_stands','fare_rules','night_permits','night_permit_review_history','night_permit_verifications')
order by tablename, policyname;
```

Also verify the two partial unique assignment indexes and the one-active fare/QR indexes in `pg_indexes`; verify `has_active_role`, fare, permit, QR functions in `pg_proc` and that sensitive functions are executable by `service_role` but not `authenticated`. Run positive and negative role tests using separate real test accounts and the anon key/session, never service role for policy tests.

### Stage B — Booking, offer, OTP and payment foundation

**Files in order:**

1. `20261229210000_bookings_offers_rides_otp.sql`
2. `20261229220000_payments.sql`

**Dependencies:** Stage A. M5 also alters M2 driver state and uses the M3 fare rule and M4 permits. M6 adds booking-triggered fare snapshots and UPI confirmation guard.

**Risks:** participant-only booking/offer and payment policies do not support admin-wide monitoring. OTP internals are not client-readable. Trusted route provider is mandatory; routing-unavailable behavior rejects booking. Do not enable a UI based on an assumed straight-line route. UPI order creation remains disabled; ride completion authority remains unresolved. Preserve the M5/M6 trigger ordering and status tests.

**Read-only verification SQL:**

```sql
select name, to_regclass('public.' || name) as relation
from (values ('driver_presence'), ('ride_bookings'), ('ride_offers'), ('ride_cancellations'),
             ('ride_state_history'), ('ride_otp_challenges'), ('fare_records'),
             ('ride_payments'), ('payment_attempts'), ('payment_status_history'),
             ('payment_disputes')) as expected(name);

select trigger_name, event_object_table, action_timing, event_manipulation
from information_schema.triggers
where trigger_schema = 'public' and event_object_table in
 ('ride_bookings','ride_payments','payment_disputes')
order by event_object_table, trigger_name;

select tablename, policyname, roles, cmd from pg_policies
where schemaname = 'public' and tablename in
 ('ride_bookings','ride_offers','ride_cancellations','ride_state_history','ride_otp_challenges',
  'fare_records','ride_payments','payment_attempts','payment_status_history','payment_disputes')
order by tablename, policyname;
```

Verify the participant policies return no rows to an admin for `ride_bookings`, `ride_payments`, payment history and disputes; verify an admin can read only `fare_records` under its explicit oversight policy. Exercise OTP expiry, fifth incorrect attempt, resend invalidation, offer deadlines, fare snapshot transition, and payment/ride state separation with local test data only.

### Stage C — Enforcement, citizen services and audit/document access

**Files in order:**

1. `20261229230000_police_enforcement.sql`
2. `20261230000000_citizen_services_and_emergency.sql`
3. `20261230010000_audit_and_document_access.sql`

**Dependencies:** Stage A and B. M9 requires inspection/evidence, grievance/update, payment history/dispute, role and permit/QR tables already present because it creates cross-table triggers and policies.

**Risks:** police actions must remain attributed to active police; admin RLS is oversight and must not expose police-only writes. Complaint/emergency descriptions and location are sensitive: select minimal fields and paginate. Evidence objects remain private; M8 intentionally has no authenticated direct object policy. M9 grants police access only to the exact document tied to their own inspection, until expiry/revocation. M9 audit triggers span earlier migrations and must be checked for complete installation. Audit records must remain append-only.

**Read-only verification SQL:**

```sql
select name, to_regclass('public.' || name) as relation
from (values ('inspections'), ('violations'), ('enforcement_actions'),
             ('enforcement_action_history'), ('evidence'), ('grievances'),
             ('grievance_updates'), ('grievance_evidence'), ('emergency_reports'),
             ('emergency_report_evidence'), ('notifications'), ('notification_deliveries'),
             ('audit_logs'), ('security_events'), ('document_access_grants')) as expected(name);

select tablename, policyname, roles, cmd from pg_policies
where schemaname = 'public' and tablename in
 ('inspections','violations','enforcement_actions','evidence','grievances','grievance_updates',
  'grievance_evidence','emergency_reports','emergency_report_evidence','audit_logs',
  'security_events','document_access_grants')
order by tablename, policyname;

select trigger_name, event_object_table, action_timing, event_manipulation
from information_schema.triggers
where trigger_schema = 'public'
  and (event_object_table in ('audit_logs','document_access_grants','user_roles','drivers',
       'vehicles','night_permits','qr_credentials','fare_rules','ride_state_history',
       'payment_status_history','inspections','violations','enforcement_actions',
       'grievance_updates','grievances','emergency_reports'))
order by event_object_table, trigger_name;

select id, name, public from storage.buckets
where id in ('enforcement-evidence','complaint-evidence');
```

Confirm the M9 append-only trigger exists and normal authenticated roles have no INSERT/UPDATE/DELETE grants on audit tables. Test private Storage reads as owner, as an ungranted police user, as the inspection officer with active grant, and after revoke/expiry. Do not test via service role and mistake bypass access for policy success.

### Stage D — Trusted workflow functions

**File:** `supabase/migrations/20261230020000_phase5_backend_workflows.sql` (apply after C3).

**Adds:** `edge_rate_limits`, `razorpay_webhook_events`, atomic rate-limit and workflow RPCs for reviews, vehicle assignment, driver presence, dispatch/offer expiry, cancellation, cash payment initialization, idempotent webhook application, and additional audit triggers.

**Risks:** RPCs are service-role-only. They are safe only behind the existing Edge Function authentication/role checks; do not grant direct RPC execution to authenticated users. Role checks must use verified session user IDs, never request-supplied role claims. Re-check service-role function privileges and M10 audit triggers after migration.

**Read-only verification SQL:**

```sql
select to_regclass('public.edge_rate_limits') as edge_rate_limits,
       to_regclass('public.razorpay_webhook_events') as webhook_events;

select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_can_execute
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in
 ('consume_ps5_rate_limit','admin_review_driver','admin_review_vehicle',
  'police_review_driver_document','police_review_vehicle_document','admin_assign_vehicle',
  'offer_next_driver','respond_to_ride_offer','expire_ride_offer','cancel_ps5_booking',
  'apply_razorpay_webhook_event','initialize_cash_due_payment')
order by p.proname;

select c.relname, c.relrowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('edge_rate_limits','razorpay_webhook_events');
```

Expected: each privileged RPC reports `authenticated_can_execute = false` and `service_role_can_execute = true`; both private tables have RLS enabled and no authenticated policies. Run idempotency, concurrency and role-denial tests locally before hosted rollout.

## Remote rollout method (future, explicit approval required)

1. First validate all ten migrations from a clean disposable local Supabase stack (`supabase start`, then `supabase db reset`) and run SQL/RLS/Storage tests. Never use `db reset` with `--remote` on this project.
2. Re-check the hosted M1 schema and `supabase migration list --remote`. Resolve history/schema drift before any push. A manual M1 deployment absent from history must be verified before any `migration repair`.
3. After all stage gates pass, preview pending work:

   ```powershell
   supabase db push --dry-run --remote
   ```

   Confirm the target project and that the list contains exactly M2–M10 (M1 must not be rerun). Then, only with separate deployment authorization and backup/rollback planning, apply the ordered pending migrations with `supabase db push --remote`. `db push` applies pending migrations in timestamp order and tracks applied versions ([Supabase migration deployment](https://supabase.com/docs/guides/deployment/database-migrations), [CLI reference](https://supabase.com/docs/reference/cli/supabase-db-remote)).
4. Deploy Edge Functions only after M10 succeeds and its post-migration checks pass. Functions with `verify_jwt=true`: `driver-vehicle-admin`, `permit-qr`, `ride-booking`, `ride-workflow`, `payments`, `citizen-services`, `document-access`. `razorpay-webhook` and `ride-worker` have `verify_jwt=false` by design and must independently validate webhook HMAC or worker secret. Deploy one function at a time and verify logs/negative authorization cases.
5. Configure approved secrets in Supabase’s secret store, not browser env or source. The existing setup document lists exact names and fail-closed behavior. Do not set pending QR issuer or grant-duration policy values until approved. Do not configure Razorpay API keys while UPI order creation remains disabled.
6. Verify every feature using authenticated role sessions and allowed/denied cases. Only then replace the dashboard’s unavailable state with the minimal queries above or add reviewed read-only admin endpoints for missing ride/payment/user workflows. Do not weaken RLS to make a module populate.

## Edge Function contracts relevant to admin

| Function source | Current supported actions | Admin dashboard implication |
|---|---|---|
| `supabase/functions/driver-vehicle-admin/index.ts` | Police driver/vehicle/document review; admin driver/vehicle verification and assignment; driver presence. | Privileged actions require M10 and function deployment. It has no list/read endpoint for dashboard tables; authenticated RLS reads are separate. |
| `supabase/functions/permit-qr/index.ts` | Driver permit request; police permit decision; QR issue/verify. | Permit decisions are police-only. QR issuance stays disabled pending issuer-role decision. |
| `supabase/functions/document-access/index.ts` | Police inspection-scoped grant/revoke. | Police-only; no admin grant operation. No public/signed URL response. |
| `supabase/functions/ride-booking/index.ts` | Passenger booking with trusted road-routing adapter. | No admin monitoring read. |
| `supabase/functions/ride-workflow/index.ts` | Driver offer response; passenger accept/reject; cancellation; pickup OTP; completion fails closed. | No admin ride-management endpoint. |
| `supabase/functions/payments/index.ts` | UPI create returns blocked response; driver cash collection; passenger cash dispute intake. | No admin payment list/reconciliation/dispute-resolution endpoint. |
| `supabase/functions/citizen-services/index.ts` | Passenger grievance intake; passenger/driver emergency intake. | No admin case assignment/escalation/status endpoint. |
| `supabase/functions/razorpay-webhook/index.ts` | HMAC-verified provider captured/failed callback and idempotent transition. | Provider callback only; never invoke as dashboard operation. |
| `supabase/functions/ride-worker/index.ts` | Separately secret-authenticated dispatch/offer expiry worker. | Scheduler only; never browser-callable. |

## Required configuration and secrets

`supabase/config.toml` currently sets JWT verification on user-facing functions and off for the webhook/worker pair, which is intentional only because those endpoints implement their own controls. `docs/edge-functions-setup.md` is the source of truth for details. Before any function deployment, prepare an untracked/private environment file and approved settings for:

- Supabase runtime `SUPABASE_URL` and server-side secret key (`SUPABASE_SECRET_KEYS` default key, or the documented legacy service-role fallback). Never expose it to React/Flutter.
- `PS5_ALLOWED_ORIGINS`, `PS5_RATE_LIMITS_JSON`, `PS5_OTP_HMAC_SECRET`.
- `PS5_ROUTING_ENDPOINT`, `PS5_ROUTING_API_KEY`, `PS5_ROUTING_PROVIDER_NAME`.
- `PS5_QR_ISSUER_ROLES` only after issuer authority approval; `PS5_DOCUMENT_GRANT_SECONDS` only after duration approval.
- `PS5_WORKER_SECRET` and `PS5_WORKER_BATCH_SIZE` plus an approved scheduler and schedule.
- `RAZORPAY_WEBHOOK_SECRET` for webhook validation. Razorpay API key credentials are not used because UPI order creation is blocked.

The web app’s `VITE_SUPABASE_URL` and public `VITE_SUPABASE_ANON_KEY`/publishable key are not substitutes for Edge Function secrets. Existing dashboard queries do not need the service-role key.

## Static checks and unresolved implementation work

- Frontend build and lint are run for this task; they do not test PostgreSQL or function runtime behavior.
- No SQL parser, PostgreSQL server/client, Supabase CLI, Docker or Deno is available here. Migration apply safety against the actual hosted DB cannot be certified.
- Before live modules can be enabled, add a reviewed admin-safe, paginated read model or query contract for user directory/status, ride bookings, payment records/disputes, and case management. Existing RLS/Edge contracts do not supply all of these.
- Keep sensitive fields out of the browser, especially license number, suspension remarks, private evidence bytes, payment provider secrets, OTP/QR hashes, and role history for other users.
- Pending business/authority issues remain: first-admin/bootstrap and role-change session invalidation; transport-authority fare activation; UPI pre-confirmation amount; ride completion authority/passenger acknowledgment; QR issuer role; document-grant duration; retry/timeout recovery; notification and emergency response operations; retention approval.
