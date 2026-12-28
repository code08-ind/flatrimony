# Supabase Auth settings for hosted projects (staging, production)

`supabase/config.toml` configures only the **local** stack. Hosted projects are configured in the
Supabase dashboard (or the Management API). Set these before enabling staging (T1.12) and before
launch, and re-check after any Supabase upgrade. Founder-owned: needs the Supabase account.

Members sign in with a code to their email address or with Google; phone numbers are off
(decision of 28 Dec 2026, docs/07).

| Setting | Value | Why |
| --- | --- | --- |
| Email provider | **Enabled** | Sign-in codes (FR-AUTH-01). It must stay on even though our API sends the emails: Auth refuses email sign-in without it. No SMTP server is needed. |
| Confirm email | **On** | Off would let `/signup` with a password skip the code. |
| Secure email change | **On** | A code to both the old and the new address (FR-AUTH-03). |
| Email OTP length / expiry | **6** / **600 seconds** | The Send Email hook and the apps accept exactly 6 digits; the email says 10 minutes. |
| Minimum interval per address | **30 seconds** | Matches the resend timer (docs/06 §8.2). |
| Email rate limit (per hour) | Above the sign-ups expected in an hour | The default is very low. Resend's free plan has its own daily limit. |
| Send Email hook | HTTPS → `<api-url>/webhooks/auth/send-email`, secret = `SEND_EMAIL_HOOK_SECRETS` (the same value in Secret Manager for the API) | Our API sends the code, and applies bans and limits that a client cannot skip. |
| Google provider | Enabled, once the OAuth client exists | [google-sign-in.md](google-sign-in.md), with the redirect URLs. |
| Phone provider | **Disabled** | No phone numbers for now. Its settings return with it (see below). |
| Anonymous sign-ins | Disabled | Not offered. |
| Before User Created hook | Postgres → `public.hook_before_user_created` | Refuses anything but an email address (an emailed code or Google) before a user row exists (migration 0069). |
| Password Verification Attempt hook | Postgres → `public.hook_password_verification_attempt` | Rejects every password attempt, so passwords can never become another way in. Check plan availability for hosted projects. |
| JWT expiry (access tokens) | **900 seconds** | Short-lived access tokens with rotating refresh tokens (spec §7.2); the API also checks every token's session still exists. |
| JWT signing keys | Asymmetric (ES256), JWKS at `/auth/v1/.well-known/jwks.json` | The API verifies tokens with JWKS (`SUPABASE_JWKS_URL`) and requires `amr` to say `otp` or `oauth`. |

Set the hook only once the API is reachable: while it is on and the API is not, nobody gets a code.

**If phone sign-in returns:** the server code is still there. Enable the phone provider (6 digits,
at most 300 seconds, "Confirm phone" on), point the Send SMS hook at
`<api-url>/webhooks/auth/send-sms` with `SEND_SMS_HOOK_SECRETS`, set `SMS_PROVIDER`
([whatsapp-sms.md](whatsapp-sms.md)), and let phones through `hook_before_user_created` in a new
migration. The phone screens of the apps are in the Git history.

**Never** run `supabase config push` from this repository: `config.toml` points hooks at
`host.docker.internal` and holds values for local use only.

Privacy note for the DPDP review (T0.10): Supabase Auth's own logs record the email address
(`actor_username`) for each code request. Our API never logs it; the hosted Auth logs do.
