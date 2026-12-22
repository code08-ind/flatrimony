# Connecting the outside services (T16)

Start here when an account or key arrives. The code for every service below is merged and off; each
is switched on with settings. Do **staging first**, check it, then production.

| Service | What it does | Guide | Switch |
| --- | --- | --- | --- |
| WhatsApp, with Message Central SMS as the fallback | Sign-in codes, trusted-contact and SOS texts | [whatsapp-sms.md](whatsapp-sms.md) | `SMS_PROVIDER=whatsapp` |
| Message Central eKYCNow | DigiLocker identity check | [digilocker.md](digilocker.md) | `DIGILOCKER_PROVIDER=messagecentral` |
| AWS Rekognition | Photo check, selfie liveness, face match | [aws-rekognition.md](aws-rekognition.md) | `IMAGE_MODERATION_PROVIDER=aws`, `LIVENESS_PROVIDER=aws` |
| 100ms | Live video tours | [video-100ms.md](video-100ms.md) | `VIDEO_PROVIDER=hms` |
| Resend | Work and college email links | [email-resend.md](email-resend.md) | `EMAIL_PROVIDER=resend` |
| Razorpay | Payments on the website | [razorpay.md](razorpay.md) | `PAYMENTS_PROVIDER=razorpay` |
| Google Play Billing | Payments in the Android app | [play-billing.md](play-billing.md) | `PLAY_BILLING_PROVIDER=google` |
| Google Play Integrity | Checks walkthrough videos come from our app on a genuine phone | [play-billing.md](play-billing.md#play-integrity-walkthrough-videos-t36) | `PLAY_INTEGRITY_PROVIDER=google` |
| Google Maps | Place search and the Discover map | [google-maps.md](google-maps.md) | `PLACES_PROVIDER=google` and two map keys |
| Cloudflare R2 | Walkthrough videos | [r2-walkthroughs.md](r2-walkthroughs.md) | the `R2_*` settings |

Every setting is listed in docs/03 §5.2. Before paying for anything, get the written confirmations
in docs/launch/lean-launch-plan.md, step 3.

## Which of these production needs before it can start

The production API refuses to start while any of these is still the test provider: `SMS_PROVIDER`,
`DIGILOCKER_PROVIDER`, `PAYMENTS_PROVIDER`, `EMAIL_PROVIDER`, `PLACES_PROVIDER`,
`PLAY_INTEGRITY_PROVIDER`. It also needs the three `R2_*` values. Video tours, the selfie check, the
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

**Settings on the API or the website** are set on the Cloud Run service. Plain settings and secrets
use different flags:

```bash
gcloud run services update api --region asia-south1 --project PROJECT_ID \
  --update-env-vars VIDEO_PROVIDER=hms \
  --update-secrets HMS_ACCESS_KEY=HMS_ACCESS_KEY:latest
```

- Add the secret's value first: a service cannot start with a secret that has no version.
- Set everything one provider needs in the **same** command. The API checks its settings at startup,
  so a half-configured provider makes the new revision fail; the old one keeps serving.
- A changed secret value is picked up by a new revision, not by the running one.
- If a value contains a comma, start the list with another separator:
  `--update-env-vars '^|^NAME=a, b|OTHER=c'`.

**Settings on the worker** come from Terraform (`texting_env`, `video_provider`, `web_app_url`,
`supabase_url` in `terraform.tfvars`), then `terraform apply`.

**Warning: Terraform does not know the API's and the website's settings.** It manages only
`APP_ENV`, `TRUST_PROXY_HOPS` and `ROUTING_URL` there, so an `apply` plans to **remove** what was
added with `gcloud`. Until the module has variables for them, read every `terraform plan` before
applying, and if it removes settings, add them again straight after. Keep a list of the plain
settings (no secrets) for each environment. The worker has the same gap for push notifications:
`PUSH_PROVIDER=expo` and `EXPO_ACCESS_TOKEN` have no Terraform variable yet.

## After connecting each one

1. The new revision is serving, and its logs show no `Invalid environment configuration` or
   `... needs ...` error.
2. The guide's own check passes on staging.
3. Repeat on production with production keys. Never share a key between the two.
