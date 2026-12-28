# Sign-in codes and safety texts: WhatsApp and Message Central SMS (T16.1)

> **Off for now (28 Dec 2026).** Members sign in by email code or Google, and trusted contacts get
> emails, so none of this is needed for launch. The server code stays, unused, until `SMS_PROVIDER` is
> set. Bringing phones back also needs the steps in
> [supabase-auth-settings.md](supabase-auth-settings.md); the worker no longer sends texts, and its
> `texting_env` setting is gone.

Sign-in codes go by WhatsApp (Meta's Cloud API). If that fails at once, or the member asks for it,
the same code goes by SMS through Message Central. Trusted-contact and SOS texts use the same route.
Code: `packages/texting`. How to add settings: [vendor-setup.md](vendor-setup.md).

## 1. WhatsApp (Meta)

1. Confirm that an individual may run a WhatsApp Business account (lean launch plan, step 3).
2. In Meta for Developers, create a Business app, add WhatsApp, and register a phone number that is
   **not already used on WhatsApp**. Note its **phone number ID** (not the number itself).
3. Create a permanent token: Business Settings → System users → add one → assign it the app and the
   WhatsApp account → Generate token with `whatsapp_business_messaging` and
   `whatsapp_business_management`. The token on the Get Started page expires quickly; do not use it.
   Guide: https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started
4. Create three templates, each in **English (`en`) and Hindi (`hi`) under the same name**. Members
   who use Hindi get the `hi` version, with no second try in English.

   | Template | Category | Body |
   | --- | --- | --- |
   | Sign-in code | Authentication, with the **copy code** button | Meta's fixed text; the code is the only variable |
   | Visit | Utility | `{{1}}` is the member's first name, `{{2}}` the link |
   | SOS | Utility | the same two variables |

   Use the app's own wording for the last two (`sms.safety` in `packages/i18n/src/messages`):
   - Visit: `Flatrimony: {{1}} is meeting someone about a flat and is sharing their live location with you: {{2}} If they need help, call 112.`
   - SOS: `Flatrimony SOS: {{1}} needs help. Their location: {{2}} If you cannot reach them, call 112.`

5. Wait until all of them are approved.

## 2. Message Central (the SMS fallback)

The code uses **Message Now** (plain SMS with our own text). VerifyNow cannot be used: it makes its
own codes, and Supabase must stay the one that issues ours.

1. Create the account. Note the customer ID and the sender ID.
2. **Ask support in writing** whether plain SMS can go under their DLT registration, and which
   template and entity IDs apply. The lean launch plan assumed VerifyNow's registration, so this
   decides whether the fallback works without a DLT registration of our own.
3. Register the exact code text with `{otp}` where the code goes, and the two safety texts above.
4. `MESSAGE_CENTRAL_KEY` is the account password **encoded in Base64**, without a line break:

   ```bash
   read -rs VALUE && printf '%s' "$VALUE" | base64 | tr -d '\n' | gcloud secrets versions add MESSAGE_CENTRAL_KEY --data-file=- --project PROJECT_ID; unset VALUE
   ```

## 3. Settings

In `terraform.tfvars`, "API" means `api_env` and "worker" means `texting_env`. Secrets get their value in
Secret Manager first, then their name goes in `api_secrets`; the worker mounts them by itself.

| Setting | Where | Needed |
| --- | --- | --- |
| `SMS_PROVIDER=whatsapp` | API and worker | Yes (`message_central` for SMS only) |
| `WHATSAPP_ACCESS_TOKEN` | Secret | Yes |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_OTP_TEMPLATE` | API and worker | Yes |
| `WHATSAPP_SAFETY_VISIT_TEMPLATE`, `WHATSAPP_SAFETY_SOS_TEMPLATE` | API and worker | Yes, unless Message Central is set |
| `MESSAGE_CENTRAL_KEY` | Secret | For the fallback |
| `MESSAGE_CENTRAL_CUSTOMER_ID`, `MESSAGE_CENTRAL_SENDER_ID`, `MESSAGE_CENTRAL_OTP_MESSAGE` | API and worker | For the fallback, all together |
| `MESSAGE_CENTRAL_TEMPLATE_ID`, `MESSAGE_CENTRAL_ENTITY_ID` | API and worker | Only if support says so; both or neither |

### The worker needs them too: `texting_env`

If the first try at an SOS or visit text fails, **the worker** sends it again. It does that only when
Terraform gives it the same settings. Without them the API still tries once, but nothing retries.
In `terraform.tfvars` (no secrets here; Terraform refuses them):

```hcl
web_app_url = "https://flatrimony.in"
texting_env = {
  SMS_PROVIDER                   = "whatsapp"
  WHATSAPP_PHONE_NUMBER_ID       = "<phone number id>"
  WHATSAPP_OTP_TEMPLATE          = "<template name>"
  WHATSAPP_SAFETY_VISIT_TEMPLATE = "<template name>"
  WHATSAPP_SAFETY_SOS_TEMPLATE   = "<template name>"
  MESSAGE_CENTRAL_CUSTOMER_ID    = "<customer id>"
  MESSAGE_CENTRAL_SENDER_ID      = "<sender id>"
  MESSAGE_CENTRAL_OTP_MESSAGE    = "<registered text with {otp}>"
}
```

Leave out the `MESSAGE_CENTRAL_*` lines if there is no SMS fallback. Add the values of
`WHATSAPP_ACCESS_TOKEN` and `MESSAGE_CENTRAL_KEY` to Secret Manager **before** `terraform apply`.
`web_app_url` is required: without it the worker skips the retries.

## 4. Check on staging

1. Supabase's Send SMS hook points at the API (docs/runbooks/supabase-auth-settings.md).
2. Sign in on a real phone in English, then in Hindi: the code arrives on WhatsApp and the button
   copies it.
3. Choose "Send the code by SMS instead": the code arrives by SMS.
4. Add your own second number as a trusted contact, then share a visit and send an SOS: both arrive
   and the link opens.
5. The worker's logs do not list `safety.alerts` among the skipped tasks.

Not confirmed against live accounts, so watch the first sends: the exact shape of an authentication
template message, and Message Central's token response. Failures are logged as `WhatsAppError<code>`
or `MessageCentralError<code>`, never with the number or the code.
