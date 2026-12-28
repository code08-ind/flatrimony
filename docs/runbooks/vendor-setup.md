# Connecting the outside services (T16)

Start here when an account or key arrives. The code for every service below is merged and off; each
is switched on with settings. Do **staging first**, check it, then production.

| Service | What it does | Guide | Switch |
| --- | --- | --- | --- |
| Resend | **Sign-in codes**, safety and SOS emails, work and college email links | [email-resend.md](email-resend.md) | `EMAIL_PROVIDER=resend`, and the hook in [supabase-auth-settings.md](supabase-auth-settings.md) |
| Google | Continue with Google | [google-sign-in.md](google-sign-in.md) | switched on in Supabase |
| Message Central eKYCNow | DigiLocker identity check | [digilocker.md](digilocker.md) | `DIGILOCKER_PROVIDER=messagecentral` |
| Google Cloud Vision | Automatic photo check | [photo-check.md](photo-check.md) | `IMAGE_MODERATION_PROVIDER=google` |
| 100ms | Live video tours | [video-100ms.md](video-100ms.md) | `VIDEO_PROVIDER=hms` |
| Razorpay | Payments on the website | [razorpay.md](razorpay.md) | `PAYMENTS_PROVIDER=razorpay` |
| Google Play Billing | Payments in the Android app | [play-billing.md](play-billing.md) | `PLAY_BILLING_PROVIDER=google` |
| Google Play Integrity | Checks walkthrough videos come from our app on a genuine phone | [play-billing.md](play-billing.md#play-integrity-walkthrough-videos-t36) | `PLAY_INTEGRITY_PROVIDER=google` |
| Google Maps | Place search and the Discover map | [google-maps.md](google-maps.md) | `PLACES_PROVIDER=google` and two map keys |
| Sentry | Errors and crashes of every part, without personal data | [monitoring.md](monitoring.md#sentry-errors-and-crashes) | `SENTRY_DSN`, `EXPO_PUBLIC_SENTRY_DSN` |
| Cloudflare R2 | Walkthrough videos | [r2-walkthroughs.md](r2-walkthroughs.md) | the `R2_*` settings |
| WhatsApp and Message Central SMS | Phone sign-in codes. **Off for now** (28 Dec 2026) | [whatsapp-sms.md](whatsapp-sms.md) | `SMS_PROVIDER`, unset |
| PostHog | Usage numbers, only for members who allow it | [analytics.md](analytics.md) | `POSTHOG_KEY` |

Every setting is listed in docs/03 §5.2. Before paying for anything, get the written confirmations
in docs/launch/lean-launch-plan.md, step 3.

## Which of these production needs before it can start

The production API refuses to start while any of these is still the test provider:
`DIGILOCKER_PROVIDER`, `PAYMENTS_PROVIDER`, `EMAIL_PROVIDER`, `PLACES_PROVIDER`,
`PLAY_INTEGRITY_PROVIDER`. To launch without paid plans, set `PAYMENTS_PROVIDER=none`: no Razorpay account
is needed, and nothing is offered for sale. It also needs the three `R2_*` values and `SEND_EMAIL_HOOK_SECRETS`. Video tours, the selfie check, the
automatic photo check, Play Billing and the maps can stay off: leave their settings unset, never
`mock`.

`PLAY_INTEGRITY_PROVIDER=google` needs `GOOGLE_PLAY_PACKAGE_NAME`. The API starts with these two before
the Play Console project exists, but walkthrough video uploads are refused until it does.

## How to add a value

**Secrets** (keys, tokens, passwords) go in Secret Manager. Terraform creates the empty entries
(`secret_ids`); you add the value. Never put one in Git, in `terraform.tfvars` or in a chat. This
reads the value without showing it or keeping it in the shell history:

```bash
read -rs VALUE && printf '%s' "$VALUE" | gcloud secrets versions add SECRET_NAME --data-file=- --project PROJECT_ID; unset VALUE
```

**Settings** go in `terraform.tfvars` of the environment, then `terraform plan` and
`terraform apply`:

| Where | Plain settings | Secrets to mount |
| --- | --- | --- |
| API | `api_env` | `api_secrets` |
| Website | `web_env` | `web_secrets` (only `WEB_PROXY_SECRET`) |
| Admin app | `admin_env` | `admin_secrets` (only `WEB_PROXY_SECRET`) |
| Worker | `video_provider`, `supabase_url`, `web_app_url`, `push_provider` | Follow from those; `push_access_token = true` for `EXPO_ACCESS_TOKEN`. The email, R2, Google Play and PostHog settings are copied from the API's |

For example, video tours on the API and the worker:

```hcl
api_env = {
  # ... the settings already there
  VIDEO_PROVIDER = "hms"
}
api_secrets = [
  # ... the names already there
  "HMS_ACCESS_KEY", "HMS_APP_SECRET", "HMS_TEMPLATE_ID", "HMS_SUBDOMAIN",
]
video_provider = "hms"
```

- Add the secret's value first: a service cannot start with a secret that has no version.
- Set everything one provider needs in the **same** apply. The API checks its settings at startup,
  so a half-configured provider makes the new revision fail; the old one keeps serving.
- A changed secret value is picked up by a new revision, not by the running one.
- Never set these with `gcloud run services update`: Terraform owns the whole list, so the next
  apply removes what it does not know. Terraform refuses the names of secrets in `api_env`,
  `web_env` and `admin_env`.
- In production an apply does not move traffic: the new settings reach members with the next
  release ([release.md](release.md)).

**Push notifications** are sent by the worker: `push_provider = "expo"`, and
`push_access_token = true` when the Expo project enforces push security (add the value of
`EXPO_ACCESS_TOKEN` first).

## After connecting each one

1. The new revision started, and its logs show no `Invalid environment configuration` or
   `... needs ...` error. On staging it serves at once.
2. The guide's own check passes on staging.
3. Repeat on production with production keys. Never share a key between the two. The new revision
   serves nobody until the next release moves traffic ([release.md](release.md)), so do the guide's
   check after that release.
