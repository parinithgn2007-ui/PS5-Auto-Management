# PS-5 AutoPrepaid

PS-5 is a district-level prepaid auto-rickshaw and traffic-police management project for Shivamogga. This repository contains the React web foundation, database migration source, Supabase Edge Function source, and project documentation. It is not a production deployment.

## Roles

The shared system is designed for four canonical roles across web and mobile:

- System Administrator (`admin`)
- Traffic Police Officer (`police`)
- Auto Driver (`driver`)
- Citizen / Passenger (`passenger`)

Authentication uses Supabase Auth. Authorization is based on protected database role records and PostgreSQL RLS; frontend route checks are not a security boundary.

## Technology

- Web: React, TypeScript, Vite, Tailwind CSS 4, React Router, Supabase JavaScript client, Recharts, Leaflet / OpenStreetMap
- Mobile: Flutter starter scaffold now exists with Supabase email/password sign-in and active-role lookup; operational workflows remain unimplemented
- Backend: Supabase PostgreSQL, Supabase Auth, private Supabase Storage, Edge Functions
- Tests: Node.js built-in test runner for crypto utilities and static source checks

## Repository structure

```text
web/                       React web application and local setup guide
mobile/                    Flutter status and setup notes; app not initialized
supabase/config.toml       Edge Function JWT settings
supabase/migrations/       Versioned database migrations M1-M10
supabase/functions/        Edge Functions and shared utilities
supabase/tests/            Static repository checks
docs/                      Database and Supabase design/integration docs
```

## Web setup

Use a current Node.js installation. From PowerShell:

```powershell
cd web
npm.cmd install
```

Create `web/.env.local` from `web/.env.example` only if `.env.local` does not already exist. Keep real values local; the root `.gitignore` excludes environment files other than safe examples.

```dotenv
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-or-publishable-key
```

Run the web app and checks:

```powershell
npm.cmd run dev
npm.cmd run build
npm.cmd run lint
```

The web application has a Stage 1 role preview and a Stage 2 Supabase authentication foundation. The preview selector is not authentication. Protected routes depend on Supabase configuration and a verified database profile/role.

## Flutter setup

Flutter has not been initialized in this repository. See [`mobile/README.md`](mobile/README.md) for current status and setup guidance. Do not assume mobile workflows are implemented.

## Supabase setup

The project targets one shared Supabase project for web and future mobile clients. Configure local Supabase CLI and Docker before applying migrations to a disposable local stack. Never place a service-role or secret key in web/mobile source or a `VITE_` variable.

The Edge Function configuration and environment names are documented in [`docs/edge-functions-setup.md`](docs/edge-functions-setup.md). Use a private local function env file with `supabase functions serve --env-file <path>`; do not commit it. The repository does not contain configured external-service credentials.

### Migration overview

| Migration | Scope |
| --- | --- |
| M1 | Profiles and one active canonical role per account |
| M2 | Drivers, vehicles, documents, review history, private document buckets, assignments |
| M3 | Auto stands and district-wide versioned fare rules |
| M4 | Night permits, permit review, opaque QR credentials and verification |
| M5 | Bookings, offers, ride state, driver presence and pickup OTP |
| M6 | Fare records, payments, payment attempts, disputes and cash collection operation |
| M7 | Inspections, violations, enforcement and private evidence |
| M8 | Grievances, emergency reports and notifications |
| M9 | Append-only audit records and inspection-scoped police document grants |
| M10 | Trusted backend workflow support, rate limiting, offer dispatch/expiry, webhook idempotency, document grants and audit support |

M1 is recorded as applied in the linked hosted project's migration history. A read-only catalog comparison matched its columns, constraints, indexes, RLS policies, trigger/function definition, and effective table/column privileges to the M1 source. M2-M10 are listed as pending and have not been applied or tested against PostgreSQL. Their files remain migration source only; do not apply them to a hosted project without the required review and approval.

## Edge Functions

User-facing functions recheck the authenticated Supabase user and active database role. The server-side service/secret key bypasses RLS and must remain in the Edge Function environment only. The `ride-worker` endpoint uses a separate worker secret and must be called by a trusted scheduler, never by a browser.

Tests that can run without Supabase/Deno:

```powershell
node --experimental-strip-types --test supabase/functions/_shared/crypto.test.mjs supabase/tests/static-check.test.mjs
```

The tests cover crypto helper behavior, TypeScript syntax parsing, and SQL dollar-quote balance. They do not validate SQL execution, RLS behavior, Edge Function runtime behavior, or external providers.

## Current implementation status and limitations

- Web has protected routes and dashboard workspaces for all four roles, RLS-scoped live reads, trusted Edge Function actions where contracts exist, and an explicitly local cross-role demo workflow. Several modules remain unavailable or blocked by backend deployment and policy decisions.
- M1 is applied and recorded in hosted migration history; read-only catalog inspection matched the inspected M1 definitions to source. M2-M10 remain pending and have not been PostgreSQL-tested. Edge Functions have **not** been deployed or runtime-tested.
- UPI order creation is disabled because payment must precede confirmation while the final fare category depends on actual backend-recorded ride-start time. The pricing/adjustment/capture policy is unresolved.
- Ride completion is blocked pending an approved completion authority and passenger acknowledgement policy.
- Routing, Supabase project secrets, Razorpay webhook secret, rate-limit values, QR issuer policy, document-grant duration, worker schedule and external notification providers are not configured.
- Driver/vehicle document and evidence upload flows are not implemented. Emergency reporting persists a report but does not dispatch responders or promise a response.
- OTP delivery is not configured; resend/lockout details remain pending. QR issuance stays disabled until its issuer-role policy is configured.
- First-admin bootstrap, role-change cross-device session invalidation, retention policy approval, and other pending design decisions are documented in `docs/`.

Do not describe this repository as production-ready or treat untested flows as working.

## Team responsibility areas

Names and assignments are not recorded here. Suggested responsibility areas for the project team:

- Web: React UI, accessibility, and integration with authenticated Edge Function endpoints
- Mobile: Flutter client using the same Supabase project and canonical role names
- Backend/database: migration review, Edge Functions, RLS, Storage policies, audit and server-side business rules
- QA/security: local migration execution, negative authorization tests, concurrency/idempotency tests, secret scanning and release review
- Project coordination: pending policy decisions, transport-authority approvals, and role/session operations

See [`docs/database-schema.md`](docs/database-schema.md), [`docs/supabase-integration-plan.md`](docs/supabase-integration-plan.md), and [`docs/edge-functions-setup.md`](docs/edge-functions-setup.md) for design details.
