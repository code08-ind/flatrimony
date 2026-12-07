# Monitoring and alerts

What each alert means and what to do (docs/03 §13; T6.9). The alerts and the operations dashboard
are defined in Terraform (`infra/terraform/envs/staging/monitoring.tf`, `dashboard.tf`) and go to
`alert_email`. Install the Google Cloud mobile app and sign in with that account to get them as
push notifications too.

**Status: Blocked** until the GCP project exists (T1.10); nothing here has been applied. Production
gets the same set with T6.8.

## The dashboard

Cloud Monitoring → Dashboards → "Flatrimony operations": API requests, the server-error share,
latency p50/p95/p99, Cloud Run instances, dead jobs, the oldest pending job, and OTP guard requests.
Elsewhere: the database (the Supabase dashboard), the product's daily numbers (the admin app's
dashboard), crashes (Sentry, not set up yet).

## Alerts

| Alert | Means | Do |
| --- | --- | --- |
| API 5xx above 2% for 5 minutes | The API is failing requests | Cloud Run logs for `api` (level ≥ 50, the `err` field); was there a deploy? Roll back the revision if so (docs/03 §10). Check Supabase status |
| API p95 above 800 ms for 10 minutes | The API is slow | The slowest routes (`responseTime` in the request lines); database load in Supabase; Cloud Run instance count (is it at its maximum?) |
| API /healthz failing from 2 regions for 3 minutes | The API is down or not starting | Cloud Run revisions and their logs (a missing or invalid setting or secret stops it at startup) |
| Worker jobs out of attempts | A job failed every retry | docs/runbooks/worker.md: find it in `private.jobs`, fix the cause, reset its attempts |
| Oldest pending job older than 30 minutes | The worker is not running, or is behind | Cloud Scheduler (`worker-tick`, `worker-daily`) and the worker job's executions; docs/runbooks/worker.md |
| SOS raised | A member pressed SOS during a visit; their trusted contacts were texted with a live location link | Look up the session in `public.safety_sessions` by the session id in the log (the log never holds a location; the admin app has no safety view yet). The app shows the member 112, the emergency number; Flatrimony does not dispatch help. Review the related chat and any report |
| New safety report | A harassment or threat report: review within 2 hours, 9 AM to 11 PM IST (FR-ADM-05) | The admin app's report queue, priority 1 |
| OTP requests above the threshold in 10 minutes | Possibly SMS pumping (costly texts to many numbers) | The OTP guard's refusals in the API logs; the SMS vendor's spend; tighten the limits (docs/05 §6.3). Created only once `otp_requests_alert_per_10min` is set (a founder number) |
| Budget at 50/80/100% | Spend is rising | The billing report by service (main.tf's budget) |

Not alerted yet: crash spikes (Sentry, not set up), database health (Supabase's own alerts).

## Testing an alert

Before relying on them, trigger each once in staging: stop the API's revision (uptime), point the
worker at a failing job kind (dead jobs), raise an SOS with a test member (SOS), report a test
member for harassment (safety report). Each should reach `alert_email` within a few minutes.
