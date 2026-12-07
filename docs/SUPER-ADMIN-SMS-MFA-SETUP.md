# Tidori Super Admin SMS verification

Tidori uses an application-managed SMS second factor for Super Admin accounts. This works on the Supabase Free plan and does not use Supabase Phone MFA, TOTP, AAL2, or the Supabase Send SMS Hook.

## How it works

1. The Super Admin signs in with the existing Supabase email and password.
2. Tidori checks for a mobile number in the user's Supabase Auth account or Tidori profile.
3. If no number exists, the Super Admin enters a Ugandan mobile number. Tidori normalizes it to E.164 (+256...) and sends a one-time code through the existing SMSUG production integration.
4. The code is verified by the Tidori Cloudflare Worker. Codes expire after five minutes, can be used once, and are limited to five attempts. Resends are throttled to 60 seconds per login session, with a maximum of five code requests per account per hour.
5. Only after successful verification does the Worker save the number to both `auth.users.phone` (confirmed) and `public.profiles.phone`.
6. A verified grant is tied to the Supabase `session_id`, expires after eight hours, and is required by Super Admin RLS policies and protected Worker endpoints.

## Required production configuration

The Tidori Cloudflare Worker must already have these secrets/variables:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SMSUG_API_KEY`

SMS must be enabled in Tidori's existing SMS settings. The SMSUG account and credentials remain in production; do not switch the environment to sandbox.

## Database security

The migration `20261208110000_tidori_managed_sms_mfa.sql` creates challenge and session records in the non-exposed `private` schema. Browser roles cannot read or write these records. The Worker uses service-role-only RPC functions, and the RLS helper checks the current authenticated user's ID and JWT session ID.

## Operational notes

- No test SMS is sent during build or deployment checks.
- A registered phone is used for subsequent login verification. Changing a registered number must be handled as a separately verified account-recovery operation.
- If SMS delivery is disabled in Tidori SMS settings, the challenge is not sent; enable the existing SMS Centre setting before testing.
