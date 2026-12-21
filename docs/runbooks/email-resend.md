# Transactional email through Resend (T16.6)

The API sends work and college email links (T3.3) through Resend's HTTP API
(`POST https://api.resend.com/emails`). Locally and in CI `EMAIL_PROVIDER=mock` is used; staging
and production use `EMAIL_PROVIDER=resend` (production refuses `mock`). The free tier is enough
for about 100 members (docs/launch/lean-launch-plan.md).

## What the founder sets up

1. Create a Resend account and add the sending domain (`flatrimony.in`, or a subdomain such as
   `mail.flatrimony.in`) under Domains. Use a separate Resend project or domain for staging.
2. Add the DNS records Resend shows for that domain in the DNS host of `flatrimony.in`. The record
   types, names and values are generated per domain in the Resend dashboard (Domains > your domain
   > DNS records); copy them exactly and do not write them in this repo. They are:
   - SPF: a TXT record (Resend puts it on a `send.` subdomain, together with an MX record, as the
     return path / bounce address);
   - DKIM: a TXT record with Resend's public key (name and value from the dashboard);
   - optional custom return path subdomain (Resend: "custom return path");
   - recommended: a DMARC TXT record at `_dmarc` (start with `p=none` and a report address).
   Wait until the domain shows "Verified". Setup guide: https://resend.com/docs/dashboard/domains/introduction
3. Create an API key with "Sending access" limited to that domain. Store it as the secret
   `RESEND_API_KEY` in Secret Manager (it is in Terraform's secret list).
4. Set the plain settings on the API service: `EMAIL_PROVIDER=resend`,
   `EMAIL_FROM=Flatrimony <no-reply@flatrimony.in>` (an address on the verified domain), and
   optionally `EMAIL_REPLY_TO=<a mailbox someone reads>`. `WEB_APP_URL` must be the https origin of
   the web app: it is the host of the link in the email.

If `EMAIL_PROVIDER=resend` is set without `RESEND_API_KEY` and `EMAIL_FROM`, the API refuses to
start.

## Behaviour

- Each message carries an `Idempotency-Key` (`email-verification-<verification id>`; Resend keeps
  keys 24 hours), so a retried request never delivers twice.
- 429, 409 (same key in flight) and 5xx, timeouts and network errors become `EmailUnavailable`
  (retryable): the member sees "The email could not be sent. Try again in a moment" and the link
  is released so they can ask again. 400/401/403/422 become `EmailRejected` (not retryable: wrong
  key, unverified sender domain, bad address); look at the Resend dashboard logs.
- The address, the link and the response body are never logged; only the error class name is.
- Messages are plain text plus a simple HTML copy, English or Hindi by the member's language.

## Checking it

Send a work-email link to a mailbox you own from staging, open it, and look at the headers: SPF,
DKIM and DMARC should show `pass`. Resend's dashboard shows delivery, bounces and complaints.
