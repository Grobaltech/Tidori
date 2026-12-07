# Tidori Super Admin SMS MFA setup

The Super Admin sign-in flow uses Supabase Phone MFA. Supabase issues and verifies the one-time code; Tidori's Cloudflare Worker delivers the code through the existing SMSUG production account.

## Required Supabase Auth settings

In the Tidori Supabase project, open **Authentication → Multi-Factor Authentication** and ensure:

- Phone factor enrollment is enabled.
- Phone factor verification is enabled.
- Use a six-digit OTP and a five-minute validity period.
- Keep TOTP enabled only until the Super Admin has successfully enrolled and verified the phone factor. After the migration is confirmed, disable TOTP enrollment and verification so authenticator apps cannot be used as an alternative.

## Configure the Send SMS Hook

In **Authentication → Hooks → Send SMS**, configure an HTTP hook:

- URL: `https://tidori-ministries.grobaltechtechnologies.workers.dev/api/auth/hooks/send-sms`
- Secret: a Standard Webhooks secret in the `v1,whsec_<base64>` format.

Store the exact same complete secret as the Cloudflare Worker secret named `SUPABASE_SEND_SMS_HOOK_SECRET`. Never put the secret in Git, frontend variables, or source code.

The Worker verifies the Standard Webhooks signature and timestamp before accepting a hook request. It then sends the OTP through SMSUG using the existing `SMSUG_API_KEY` and `sms_settings.is_enabled` control. Verification messages are redacted in SMS history.

## Super Admin enrollment

The Super Admin must have a valid Ugandan mobile number saved in `profiles.phone`. After signing in with email and password:

1. Tidori enrolls a Supabase Phone MFA factor if one is not already registered.
2. Supabase sends the OTP through the Send SMS Hook.
3. The Super Admin enters the code to complete AAL2 verification.
4. Tidori removes existing TOTP factors after successful phone verification.
5. Protected Super Admin Worker endpoints require AAL2, a verified phone factor, and no verified TOTP factor.

Do not disable the old TOTP factor before the Send SMS Hook is configured and phone MFA has been verified successfully. No test SMS should be sent as part of deployment verification without explicit approval.
