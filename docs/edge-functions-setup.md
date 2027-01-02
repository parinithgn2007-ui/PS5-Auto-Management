# PS-5 Supabase Edge Functions: Phase 5

This document describes the repository implementation and hosted Supabase configuration for the PS-5 project. The production Supabase project has 20 migrations applied and all 12 Edge Functions deployed and currently ACTIVE. Browser integration and end-to-end workflow verification are still pending; ACTIVE deployment status is not proof that every external integration works.

## Function endpoints

| Function | Caller and scope |
| --- | --- |
| `driver-vehicle-admin` | Authenticated police driver/vehicle/document review; admin final driver/vehicle verification and vehicle assignment; driver availability. Database role is reloaded from `user_roles` for every request. |
| `permit-qr` | Driver permit requests, police permit decisions and QR verification (police & passenger booking-bound). Requests bind the driver's active vehicle assignment. QR issuance fails closed until the pending issuer-role policy is configured. Tokens are opaque; only SHA-256 hashes are stored. |
| `ride-booking` | Passenger booking. Route distance comes only from the configured OpenRouteService Directions V2 GeoJSON endpoint; unavailable routing rejects the request and routes over 10 km are rejected. |
| `ride-workflow` | Driver offer response, passenger offer confirmation/rejection, pre-confirmation cancellation, pickup OTP issuance/verification, and passenger-authorized assigned driver location lookup. Ride completion returns a pending-policy error. |
| `payments` | Driver cash collection after a completed ride and passenger cash-payment disputes. UPI order creation returns a pending-policy error. |
| `razorpay-webhook` | Public provider callback only. It verifies HMAC-SHA256 over the raw body using the webhook secret and deduplicates via the event ID. Only `payment.captured` and `payment.failed` update payment state. |
| `citizen-services` | Passenger grievances, grievance evidence metadata, passenger/driver emergency reports, profile updates, notification read markers, and post-ride feedback (completed rides only). Emergency endpoints do not claim to dispatch responders. |
| `document-access` | Police inspection-scoped grants and revocation. It issues no public or signed document URLs; subsequent private Storage access is subject to the M9 grant policies. |
| `admin-operations` | Administrator user directory/role/account management, fare policy proposals/activation (with authority reference), auto stand management, grievance/emergency assignment, and redacted operational oversight summaries. |
| `police-operations` | Traffic police inspection logging, violation recording, enforcement action application (warnings/suspensions/restrictions — no automatic fines), and assigned grievance/emergency status updates. |
| `ride-worker` | Scheduled dispatch/expiry worker authenticated with a separate shared worker secret. Invoke on a short recurring schedule; exact schedule is an operations setting. |

Shared code in `_shared/` handles authentication, database role lookup, rate limits, request validation, opaque-token/OTP/HMAC utilities, notifications, routing, audit helper and dispatch.

## Required function secrets and settings

Supabase supplies `SUPABASE_URL` and, on current runtimes, the JSON map `SUPABASE_SECRET_KEYS`; `_shared/supabase.ts` uses its `default` secret key. It accepts the legacy `SUPABASE_SERVICE_ROLE_KEY` runtime variable only as a compatibility fallback. Secret keys bypass RLS and must stay server-side. Do not put these values in React, Flutter, checked-in files, or logs. Supabase currently documents the legacy `service_role` key as deprecated in early 2027 and recommends project secret keys for backend code. ([Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys))

Configure these values in the Supabase secret store. The hosted project currently has `PS5_ROUTING_ENDPOINT`, `PS5_ROUTING_API_KEY`, `PS5_ROUTING_PROVIDER_NAME`, `PS5_OTP_HMAC_SECRET`, `PS5_WORKER_SECRET`, `PS5_WORKER_BATCH_SIZE`, and `PS5_RATE_LIMITS_JSON` configured. Secret values are intentionally not recorded here. The remaining settings below are pending unless explicitly stated otherwise:

| Name | Purpose | Behaviour if absent |
| --- | --- | --- |
| `PS5_ALLOWED_ORIGINS` | Comma-separated exact web origins allowed by authenticated HTTP functions, for example `http://localhost:5173`. | Browser cross-origin requests are denied. Non-browser requests still require a verified bearer session. |
| `PS5_RATE_LIMITS_JSON` | JSON map from operation to `{ "limit": integer, "window_seconds": integer }`. Includes all 19 protected operations: `driver_review`, `vehicle_review`, `admin_verification`, `vehicle_assignment`, `driver_presence`, `permit_request`, `permit_decision`, `qr_issue`, `qr_verify`, `ride_booking`, `offer_response`, `ride_cancel`, `pickup_otp_issue`, `pickup_otp_verify`, `cash_collection`, `payment_dispute`, `grievance_submit`, `emergency_report`, and `document_grant`. | Configured in the hosted project with initial conservative per-user limits and 300-second windows. These are starting values, not load-tested capacity limits. |
| `PS5_OTP_HMAC_SECRET` | High-entropy secret used to HMAC pickup OTPs before storing them. Use a randomly generated secret at least 32 characters long. | OTP issue and verify are disabled. |
| `PS5_ROUTING_ENDPOINT` | OpenRouteService Directions V2 GeoJSON HTTPS endpoint, currently `https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson`. The function sends a POST with `Authorization: <API key>` (no `Bearer` prefix) and JSON `{ coordinates:[[originLongitude,originLatitude],[destinationLongitude,destinationLatitude]], units:"m" }`; it reads `features[0].properties.summary.distance` in metres. | Booking is rejected for retry; no straight-line fallback is used. |
| `PS5_ROUTING_API_KEY` | OpenRouteService Basic API key sent in the `Authorization` header as required by the provider. | Booking is rejected. |
| `PS5_ROUTING_PROVIDER_NAME` | Stable provider label persisted with the authoritative route. | Booking is rejected. |
| `PS5_QR_ISSUER_ROLES` | Comma-separated issuer role allowlist (`admin`, `police`, `driver`). | QR issuance stays disabled because the issuer authority is pending approval. |
| `PS5_DOCUMENT_GRANT_SECONDS` | Positive integer lifetime in seconds for one inspection-scoped document grant. | Police document access grant creation is disabled. The exact policy duration remains pending. |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook signing secret (separate from the API key secret). | Webhook processing is disabled. Never expose it in an app or response. |
| `PS5_WORKER_SECRET` | High-entropy secret sent as `x-ps5-worker-secret` by the trusted scheduler. | Worker calls are rejected. |
| `PS5_WORKER_BATCH_SIZE` | Positive integer cap for offer and booking rows processed per invocation. | Worker invocation is rejected. |

Razorpay API credentials (`RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`) are not consumed by this implementation because order creation is intentionally blocked by the unresolved fare-timing decision. Do not enable an order flow until that decision is approved.

For local use, keep a private, untracked environment file outside source control and load its values into the Supabase CLI runtime. Do not paste secrets into command history. `supabase functions serve --env-file <path-to-private-env-file>` reads local function settings. `supabase secrets set --env-file ...` changes the selected hosted project. ([Supabase function secrets](https://supabase.com/docs/guides/functions/secrets))

## Local verification and deployment boundary

After installing Supabase CLI and Docker, use a disposable local stack and test migrations before serving functions:

```powershell
supabase start
supabase db reset
supabase functions serve --env-file <path-to-private-env-file>
```

Then exercise positive and negative role cases, expiry boundaries, duplicate webhooks, offer/confirmation timeouts, OTP attempt limits and resend invalidation, storage access before/after grant expiry, route-unavailable and >10 km cases, and concurrent state changes. This environment did not have Supabase CLI, Deno, PostgreSQL client/server, or Docker available, so these checks have not run here.

`supabase/config.toml` requires JWT verification for user-facing functions. The webhook and scheduler disable platform JWT verification because they use provider HMAC and the separate worker secret respectively. Never call the worker from browser code.

Hosted deployment status: 20 migrations are applied and all 12 functions listed above are deployed and ACTIVE. The rate-limit, OTP HMAC, routing, and worker settings listed above have been added to the hosted secret store. No live Razorpay request has been made. The routing provider credentials are configured, but a live route request has not yet been validated end-to-end from the application.

## Deliberately blocked or pending

### UPI amount and confirmation blocker

The approved booking rule requires a selected UPI payment to succeed before ride confirmation. The final amount and fare category, however, depend on the trusted actual ride-start time: a start at or after 10:00 PM applies the 30% surcharge; a daytime start does not. The system cannot know that authoritative start time while it is collecting pre-confirmation payment. Creating or collecting an order now would require inventing an amount, adjustment, capture, or refund rule. Therefore `payments.create_upi_order` is disabled, and no Razorpay order-creation endpoint is represented as complete.

Options for review (none selected):

1. Collect UPI after pickup OTP verifies the actual ride start, changing the requirement that payment precede ride confirmation.
2. Approve a pre-confirmation quote/time-lock or fare-adjustment rule, including over/under-collection handling.
3. Approve a provider authorization/capture model with a maximum authorization, actual-fare capture, expiry, failure, and refund/reconciliation rules.

### Other pending policy items

- Ride completion authority and passenger acknowledgement are not approved; the endpoint fails closed.
- QR issuer roles are pending; configure an allowlist only after approval.
- Document grant duration is pending; the endpoint requires an explicit positive integer setting.
- Driver offer retry count, no-driver outcome, and post-passenger-confirmation timeout/reassignment rules remain pending. The worker advances offers according to the existing schema functions but does not invent a retry ceiling.
- OTP delivery channel, resend limiter, and lockout recovery remain pending. The OTP is returned once to the authenticated passenger for now; it is not sent by SMS/email.
- Routing provider, production credentials, route precision and provider retention terms remain operational configuration decisions.
- Complaint staffing/escalation, emergency response/notification operations, external notification channels, and retention schedules remain pending. Reports are persisted only; no response guarantee is implied.
- Session invalidation across devices after role changes still requires a trusted auth/session invalidation process. Database role changes alone do not revoke already issued Supabase tokens.
- First-admin bootstrap and transport-authority approval credentials remain pending.
