# PS-5 Mobile Application

## Current state
This folder now contains a Flutter starter with Supabase email/password sign-in, session-state gate, active-role lookup, sign-out, configuration guard and a basic role-aware landing screen. It is **not** a complete passenger/driver/police/admin app. Booking, routing, offers, OTP, fare, payment, permit, document upload, emergency dispatch and admin workflows are not implemented here.

## Setup
Install Flutter SDK and run from this folder:

```sh
flutter pub get
flutter analyze
flutter test
flutter run --dart-define=SUPABASE_URL=https://your-project-id.supabase.co --dart-define=SUPABASE_ANON_KEY=your-public-anon-or-publishable-key
```

Use the same Supabase project as web. Pass only the public anon/publishable key. Never bundle a service-role or secret key. Do not commit real project credentials.

The client reads the active role from `user_roles` with `revoked_at IS NULL`. Database RLS and trusted Edge Functions remain the security boundary; the mobile role display is only navigation context.

## Important caveat
The hosted project must have the required tables and RLS policies. M1 is reported applied; M2-M10 remain pending and untested against PostgreSQL. This app can fail closed if the role query is unavailable. Registration/password recovery and role assignment/bootstrap are not implemented.
