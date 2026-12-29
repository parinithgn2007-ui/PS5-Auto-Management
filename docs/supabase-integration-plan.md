# PS-5 Supabase Integration Plan

## Identity and role relationship

Supabase Auth owns credentials and session lifecycle. `profiles.id` must be the same UUID as `auth.users.id` (one profile per Auth user). `user_roles.user_id` references that profile and stores exactly one active canonical role per account: `admin`, `police`, `driver`, or `passenger`. These exact values must be shared by React, Flutter, and PostgreSQL. Enforce at most one active role with a partial unique index on `user_id WHERE revoked_at IS NULL`. The browser must never treat editable local state, user metadata, or a route as proof of role. The database is authoritative.

Authenticated users cannot insert, update, or delete role rows, including their own. A trusted, audited operation performs role assignment, replacement, or revocation transactionally, records the actor and timestamps, and appends an audit event. Reassignment revokes the existing active role and grants the replacement in one transaction. An unconditional `(user_id, role)` unique constraint must not block a later re-grant after revocation.

**First administrator bootstrap:** the initial `admin` grant must use a secure, one-time trusted operator-controlled process; it cannot be self-service or based on signup metadata. The exact operator identity verification, execution mechanism, and post-bootstrap lock-down procedure are **PENDING** approval before migration implementation.

## Authentication flow

1. Configure the web app with the project URL and public anon/publishable key. Never put a service-role key in browser configuration.
2. The shared client restores the Supabase Auth session on startup and subscribes to auth-state changes.
3. Sign-in uses Supabase Auth email/password. After session establishment, load the profile and single active role through RLS-protected queries.
4. Route handling may improve navigation UX, but it is not a security boundary. Database RLS must authorize every data operation. Sign-out clears the Supabase session.
5. Role replacement/revocation takes effect for subsequent database checks because RLS consults the current role row. Cross-device session invalidation on role changes is approved and required. Trusted role operations must revoke/invalidate sessions across devices or use an equivalent centrally enforced authorization-version check. React/Flutter clients must refresh cached role state and clear it on sign-out/access denial. Stale UI must never grant data access.
6. Only after the project schema and policies are deployed should role-specific routes become operational. Missing configuration and unavailable profile/role data must remain visible errors, not be replaced by fabricated state.

## RLS responsibilities

- Enable RLS on every application table and grant only required SQL privileges.
- Users can read/update only safe fields on their own profile; role grants are not client-editable.
- Role checks must use active database role grants and carefully scoped policy/helper functions.
- Administrators receive only explicitly approved administrative access; police operational permissions remain separate.
- Driver, passenger, and staff record visibility must follow ownership/assignment and least-privilege policies.
- Storage buckets for identity documents and enforcement evidence must be private with object policies tied to authorized records.
- Edge Functions or narrowly scoped database functions must validate sensitive state transitions and write audit entries. Never trust client-supplied role, amount, verification, or approval state.
- RLS must cover every API-exposed ride, offer, OTP, payment, emergency-report, notification, and assignment-history table as well as the existing tables. Ride participants see only their own booking/offer/payment information; OTP hashes and verification internals are not directly readable by clients.
- Driver and vehicle assignment writes, booking/offer transitions, ride start/completion, fare calculation, OTP issue/verify, UPI verification, cash collection record, cancellation, permit validation, and suspension changes are trusted-backend operations.
- Police permissions remain operational and scoped; they do not imply administrator role management, fare-policy editing, driver/vehicle approval, or broad access to passenger records.

## Approved fare policy

- Base fare: ₹40.00 for the first 1.5 km; thereafter the fare increases proportionally at the same rate.
- Night surcharge: 30% determined by the actual ride start timestamp recorded by trusted backend logic, interpreted in `Asia/Kolkata`. Daytime is 6:00 AM inclusive to 10:00 PM exclusive; nighttime is 10:00 PM inclusive to 6:00 AM exclusive. A ride starting at night receives the surcharge on its entire calculated fare. A ride starting during daytime remains daytime fare even if it crosses 10:00 PM; the fare category is fixed once the ride starts.
- Maximum route distance: 10 km. Trusted backend logic must reject a route exceeding 10 km.
- Store all monetary values as PostgreSQL `NUMERIC`/`DECIMAL` with two decimal places for INR/paise. Do not use floating-point types.
- Calculate fares only in trusted backend logic. The frontend must not provide or determine the authoritative fare.
- Preserve the fare policy version and calculation breakdown with every booking, including distance, base amount/inputs, night surcharge decision and amount, final INR amount, calculation timestamp, and relevant timezone/policy version.
- Persist the authoritative backend-recorded ride start timestamp and the fare policy/version used. Never accept a client-supplied start time as authoritative.
- Approved examples: 10 km daytime = ₹266.67; 10 km nighttime = ₹346.67.
- Preserve full intermediate numeric precision, apply the approved surcharge before rounding, and round only the final fare to two decimals.

## Approved ride, dispatch, driver/vehicle, payment, and verification rules

- **Distance:** use actual road-route distance, not straight-line distance, for the 10 km maximum. A route over 10 km is rejected. If trusted routing is unavailable, temporarily reject and ask the passenger to retry; never substitute client-provided or straight-line distance.
- **Sequential offers:** offer a ride to eligible verified online drivers within 10 km of pickup, nearest first, sequentially. Each offer has a 30-second response timeout; an expired or rejected offer advances to the next eligible driver. Retry count and no-accept outcome are **PENDING**.
- **Passenger confirmation:** driver acceptance is not ride confirmation. The passenger has 2 minutes to confirm the accepted offer. Post-timeout retry/reassignment behavior is **PENDING**.
- **Vehicle assignment:** one active vehicle per driver and one active driver per vehicle. Preserve assignment history; enforce both active-side uniqueness rules in the database and mutate assignments only through trusted logic.
- **Night permits:** trusted backend checks current approval/revocation, validity, driver/vehicle eligibility and assignment, and relevant `Asia/Kolkata` night-window conditions. Do not accept client-supplied permit validity or role/vehicle status.
- **Pickup OTP:** cryptographically secure six-digit OTP; pickup only; expires after 5 minutes; maximum 5 incorrect attempts; resend immediately invalidates the prior OTP. Store only a secure hash and verify/consume in trusted backend logic. Delivery channel, resend limiter, and lockout recovery remain **PENDING**.
- **Payments:** support UPI through Razorpay and cash. Keep payment and ride states separate. A selected UPI payment must be trusted-provider-verified before ride confirmation; failure leaves the booking unconfirmed and never automatically switches to cash. Driver records cash collection after the ride, the passenger is notified and can dispute it, and corrections require an audited authorized action. Refund policy and pre-confirmation UPI amount timing remain **PENDING**.
- **Cancellation/completion:** driver cancellation before passenger confirmation can advance to the next candidate; passenger cancellation before driver confirmation has no penalty; record repeated driver cancellations. After ride start, disputes require authorized review. Trusted backend records ride start and completion. Other cancellation eligibility, fees, no-show handling, who finalizes completion, passenger acknowledgement and dispute details remain **PENDING**.
- **District fare governance:** the fare policy is district-wide. Fare policy changes require transport-authority approval before activation and must be versioned; preserve the applied version and breakdown on each booking.

## Privacy, complaints, emergency reporting, and retention

- **Location privacy:** keep only pickup/drop-off and operationally necessary route data. Continuous/background driver tracking is not approved by this design. Precision, visibility, sampling, retention, deletion, and emergency-location details are **PENDING**.
- **Documents and expiry:** store document objects in private buckets and expose them only to the owner and explicitly authorized reviewers. Expiry is evaluated by trusted logic; expired required documents are not valid. Automatic suspension effects, grace period, notices, and reinstatement remain **PENDING**.
- **Suspension:** trusted, audited status changes immediately remove eligibility for affected operations. Suspension grounds, notice, appeal, duration, and role-specific authority are **PENDING**.
- **QR:** keep an opaque token only in the QR payload; store only its hash. Verification, expiry, revocation, permit/driver/vehicle eligibility checks and rate limits are trusted-backend responsibilities. Reissue invalidates prior active credential according to the schema design.
- **Complaints:** retain private grievance records and participant-visible/staff-only updates. Anonymous intake, identity disclosure, assigned handling roles, escalation timeframes and closure/dispute rules are **PENDING**.
- **Emergency reporting:** provide a separate restricted emergency-report record/path, optionally linked to a ride and reporter, with minimal location. Responder ownership, severity/status vocabulary, service levels, notification/escalation, and operational response process are **PENDING**; do not imply guaranteed emergency response before approval.
- **Notifications:** trusted events create notifications, and recipients alone can read their notification records. Channels, retries, device tokens, and retention remain **PENDING**.
- **Retention:** proposed defaults require authority/legal approval: ride/fare 3 years; complaints/violations/inspections 3 years; audit 5 years; expired OTP 24 hours; detailed GPS history 30 days. These are not legally approved rules. Approve schedules for other data classes, deletion/anonymization, legal hold, and backup expiry before production.

## Payment and ride state separation

The booking/ride state machine and payment state machine are distinct. Cash collection is separate from ride confirmation. If an UPI payment intent exists, trusted UPI success is required before ride confirmation; a failed or pending UPI attempt cannot be treated as paid. Store separate payment records and trusted state transitions. The approved pre-confirmation UPI amount/timing is unresolved because the final night/day fare is fixed by the actual ride-start time; do not infer an estimate or adjustment policy.

## Dashboard and future integration requirements

- In Supabase Dashboard, create/select the shared PS-5 project and configure Auth providers and redirect URLs for local and deployed web/mobile clients.
- Review and deploy the approved schema migrations, indexes, constraints, RLS policies, and private Storage policies from the project repository in a later stage. Do not enable the UI against incomplete policies.
- Provision profile records and assign roles through a trusted administrative process; do not permit self-assignment.
- Add the project URL and public anon/publishable key to a local `web/.env.local` (and separately configure the Flutter app with the same project). Keep `.env.local` out of version control.
- Confirm profile/role query policies, account lifecycle, exact first-admin bootstrap procedure, session expiry behavior, password recovery flow, and the pending business policies listed above before production use. The one-active-role and cross-device session invalidation rules are approved.
- Verify authorization with both allowed and denied cases for each role. Keep service-role credentials exclusively in trusted server environments.

## Current repository implementation status

M1-M10 are version-controlled SQL files. The linked project records M1 as applied; M2-M10 remain pending and were not applied in this implementation. Phase 5 adds Edge Function source, `supabase/config.toml`, and `docs/edge-functions-setup.md`; no function was deployed and no Edge Function secret was configured in the hosted project.

- M1-M2 implement identity/roles and driver/vehicle records with private document buckets, review history and assignment history.
- M3-M4 implement district-wide versioned fare rules, police-reviewed night permits, and hash-only QR credentials. QR issuance still requires an approved issuer-role policy.
- M5-M6 implement booking/offer/OTP/fare/payment schema and trusted database operations. Edge Functions now wrap booking route validation, sequential offers, acceptance, passenger confirmation, cancellation, OTP, cash collection and webhook state transitions. Ride completion and UPI order creation fail closed while their policies remain unresolved.
- M7-M9 implement enforcement, complaints, emergency records, notifications, audit logs and inspection-bound police document grants. Edge Functions expose permit decisions, QR verification, grievance/emergency intake and grant/revoke operations. No public/signed document URL is returned.
- M10 adds atomic per-user operation rate limits, webhook event idempotency, trusted verification/assignment/driver presence transitions, offer expiry/dispatch transitions, cancellation, and cash payment initialization.
- `ride-worker` can expire timed-out offers and advance eligible dispatch work when invoked by a separately authenticated scheduler. Notification persistence is implemented for selected in-app events; push, SMS, email and responder delivery are not.
- Webhook signature code verifies the raw body with the Razorpay webhook secret and passes only captured/failed events to the idempotent database transition. No Razorpay order is created because the approved UPI pre-confirmation amount is unresolved.
- Driver/vehicle document uploads and complaint/evidence uploads are not implemented. Existing private Storage policies and the document grant endpoint cover controlled reads, not upload validation or lifecycle.

The complete configuration and status boundary is in [`edge-functions-setup.md`](edge-functions-setup.md). Never accept client role claims, fare, route distance, ride-start time, OTP result, QR validity, or payment success as authoritative.

### Remaining integration work before production

1. Approve a fare-policy row through the transport-authority process before enabling bookings; migrations insert no policy, users, or administrator.
2. Configure and verify trusted routing, rate limits, OTP HMAC secret, QR issuer roles, document-grant duration, worker secret/schedule, allowed origins and Razorpay webhook secret in an isolated environment.
3. Resolve UPI amount timing, ride-completion authority/passenger acknowledgement, offer retry ceilings, QR issuer authority, document grant duration, OTP delivery, and other pending policies listed below.
4. Implement authorized private uploads with approved MIME/size/retention policy and configure external notification channels and emergency response operations.
5. Implement trusted role replacement plus cross-device session invalidation. Updating the M1 role row alone does not revoke already issued Supabase sessions.
6. Run local migration and function integration tests, including positive and negative RLS/Storage cases for all four roles, concurrency/idempotency, time boundaries, route limits, OTP attempts/resend, webhook retries and document-grant expiry. None of these database/function integration checks has been run in this environment.

### Integration decisions still pending

- UPI payment is specified as a prerequisite for booking confirmation when selected, but the final fare category depends on the actual ride-start time. Approval is needed on how a pre-confirmation UPI charge amount relates to the later authoritative fare; no estimate, adjustment, capture, or refund policy is inferred here.
- Exact first-admin bootstrap operator verification, transport-authority identity/approval credential, QR verification actor policy, cancellation eligibility/fees, refund authority, routing provider/credentials, and emergency response authority are pending.
- Proposed retention defaults require legal/authority approval before implementation of deletion, anonymization, backup expiry, or legal holds: ride/fare 3 years; complaint/violation/inspection 3 years; audit 5 years; expired OTP 24 hours; detailed GPS 30 days. Detailed GPS history is not implemented.
- The schema includes notification delivery metadata but not push-token storage, external provider configuration or a scheduler. It records offer/notification status but cannot send messages or expire offers without trusted workers/Edge Functions.
