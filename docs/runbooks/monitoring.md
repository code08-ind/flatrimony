# Monitoring and alerts

What each alert means and what to do (docs/03 §13; T6.9). The alerts and the operations dashboard
are defined in Terraform (`infra/terraform/modules/platform/monitoring.tf`, `dashboard.tf`, for staging and production) and go to
`alert_email`. The urgent ones (uptime, 5xx, SOS, safety reports, OTP abuse; docs/03 §13.3) also
push to the phone, once its channel is listed in Terraform:

1. Install the Google Cloud mobile app and sign in with the founder's account. The app creates a
   "Cloud Console Mobile App" notification channel in the project.
2. Find its id: Cloud Monitoring → Alerting → Edit notification channels → Mobile Devices, or
   `gcloud beta monitoring channels list --filter='type="mobile"' --format='value(name)'`.
3. Put it in `alert_mobile_channel_ids` (tfvars) and apply. Signing in alone sends no alerts.

**Status: Blocked** until the GCP project exists (T1.10); nothing here has been applied. Production
gets the same set with T6.8.

## The dashboard

Cloud Monitoring → Dashboards → "Flatrimony operations": API requests, the server-error share,
latency p50/p95/p99, Cloud Run instances, dead-job alert lines by kind, the oldest pending job, and OTP SMS sent.
Elsewhere: the database (the Supabase dashboard), the product's daily numbers (the admin app's
dashboard), crashes (Sentry, not set up yet).

## Alerts

| Alert                                             | Means                                                                                                                                                                                                  | Do                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API 5xx above 2% for 5 minutes                    | The API is failing requests                                                                                                                                                                            | Cloud Run logs for `api` (level ≥ 50, the `err` field); was there a deploy? Roll back the revision if so (docs/03 §10). Check Supabase status                                                                                                                                      |
| API p95 above 800 ms for 10 minutes               | The API is slow                                                                                                                                                                                        | The slowest routes (`responseTime` in the request lines); database load in Supabase; Cloud Run instance count (is it at its maximum?)                                                                                                                                              |
| API /healthz failing from 2 regions for 3 minutes | The API is down or not starting                                                                                                                                                                        | Cloud Run revisions and their logs (a missing or invalid setting or secret stops it at startup)                                                                                                                                                                                    |
| Worker jobs out of attempts                       | A job of that kind failed every retry (one incident per kind; it closes 30 minutes after the dead jobs are fixed)                                                                                      | docs/runbooks/worker.md: find it in `private.jobs`, fix the cause, reset its attempts                                                                                                                                                                                              |
| Worker has not finished a run for 30 minutes      | The worker is not running: Cloud Scheduler is not starting it, or its executions fail or time out                                                                                                      | Cloud Scheduler (`worker-tick`, `worker-daily`) and the worker job's executions and logs; docs/runbooks/worker.md                                                                                                                                                                  |
| Oldest pending job older than 30 minutes          | The worker runs but cannot keep up (runs end at their time limit with jobs left)                                                                                                                       | The worker's `worker run done` lines (`jobsReturned`, `backlogReady`); a slow job kind; docs/runbooks/worker.md                                                                                                                                                                    |
| SOS raised                                        | A member pressed SOS during a visit; their trusted contacts were texted with a live location link. **At most one notification every 5 minutes**: always check the logs for further `safety.sos` events | Look up the session in `public.safety_sessions` by the session id in the log (the log never holds a location; the admin app has no safety view yet). The app shows the member 112, the emergency number; Flatrimony does not dispatch help. Review the related chat and any report |
| New safety report                                 | A new harassment or threat report, or an open report moved up to one: review within 2 hours, 9 AM to 11 PM IST (FR-ADM-05). **At most one notification every 5 minutes**: check the queue for others   | The admin app's report queue, priority 1                                                                                                                                                                                                                                           |
| OTP SMS sent above the threshold in 10 minutes    | Possibly SMS pumping (costly texts to many numbers). Counts the Send SMS hook's sends (`event: otp.sent`), which every OTP goes through                                                                | The hook's refusals (`event: otp.refused`) in the API logs; the SMS vendor's spend; tighten the limits (docs/05 §6.3). Created only once `otp_sms_alert_per_10min` is set (a founder number)                                                                                       |
| Budget at 50/80/100%                              | Spend is rising                                                                                                                                                                                        | The billing report by service (main.tf's budget)                                                                                                                                                                                                                                   |

Not alerted yet: crash spikes (Sentry, not set up), database health (Supabase's own alerts).

## Testing an alert

Before relying on them, trigger each once in staging: stop the API's revision (uptime), point the
worker at a failing job kind (dead jobs), raise an SOS with a test member (SOS), report a test
member for harassment (safety report), pause Cloud Scheduler's `worker-tick` for 35 minutes (worker
stopped). Each should reach `alert_email` (and the phone, for the urgent ones) within a few minutes.
