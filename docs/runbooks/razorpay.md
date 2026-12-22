# Payments on the website: Razorpay (T16.7)

Razorpay sells Move Pass and boosts on the **website only**. The Android app uses Google Play Billing
([play-billing.md](play-billing.md)) and must not link to the website's checkout. Code:
`apps/api/src/modules/payments`. How to add settings: [vendor-setup.md](vendor-setup.md).

## Set up

1. Get written confirmation that an individual account may sell Move Pass, described as flatmate and
   roommate finding (lean launch plan, step 3).
2. Open the account and finish KYC. Test keys work before that.
3. Account & Settings → Payment Capture: keep **automatic capture** on. Orders do not set it
   themselves, and a payment that is never captured is refunded and grants nothing.
   Guide: https://razorpay.com/docs/us/payments/payments/capture-settings
4. Generate API keys: **test** keys for staging, **live** keys for production.
5. Add a webhook in the same mode (test or live) as the keys:
   - URL: `<API address>/v1/webhooks/razorpay`
   - Secret: a new random value of at least 16 characters (`openssl rand -hex 32`)
   - Events: `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`

| Setting | Where |
| --- | --- |
| `PAYMENTS_PROVIDER=razorpay` | API (`api_env`) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Secrets (`api_secrets`) |
| `RAZORPAY_WEBHOOK_SECRET` | Secret (`api_secrets`), the same value as in the webhook |

6. Set the prices in the admin app. Nothing is on sale until a product has one (OQ-05).

## Check on staging (test mode)

1. Buy a Move Pass with a Razorpay test card: it turns active within a few seconds. **Only the
   webhook grants it**, so if the payment succeeds and nothing happens, look at the webhook first.
2. Fail a payment: nothing is granted.
3. Refund it in full from the admin app: the pass ends. A **partial** refund made in Razorpay's
   dashboard is only logged, and the pass stays.
4. The API's logs show no `captured payment did not grant` and no `payment webhook rejected` (the
   second means the two webhook secrets differ).

Payment records are kept for 8 years after the financial year of the payment (founder's decision,
22 Dec 2026; the Privacy Policy says so). Webhook events hold references, amounts and statuses only,
and are kept as long, unless `payments.event_retention_days` says sooner. The worker deletes both
once their time is over (docs/04 §12).
