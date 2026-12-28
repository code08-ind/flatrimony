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
latency p50/p95/p99, the ten slowest routes, server errors by route, Cloud Run instances, dead-job
alert lines by kind, the oldest pending job, sign-in codes sent, and SOS and safety reports a day.
Elsewhere: the database (the Supabase dashboard), the product's daily numbers (the admin app's
dashboard), errors and crashes with their place in the code (Sentry, below).

## Sentry: errors and crashes

In the code, off until it has a DSN (the address a project's events go to; not a secret). What reports:

| Part | What is sent |
| --- | --- |
| API, worker | Every log line at error level, with its request id or task (not SOS, safety reports or dead jobs: they have their own alerts) |
| Website, admin app | Errors while the server renders a page, and errors in the browser |
| Android app | JavaScript errors, crashes of the app itself, and the share of crash-free sessions |

**Personal data stays out.** Every event is rebuilt from a list of allowed fields
(`packages/shared/src/error-reports.ts`): no user, request body, header, screenshot, click or console
line, and phone numbers, emails, codes, tokens and coordinates are cut from error messages. Browsers
send their reports to our own site (`/api/error-reports`), which passes them on, so Sentry never sees
a visitor's address. Crashes inside Android's own code are sent by Sentry's Android SDK and do not pass
through that list; screenshots, screen contents and replays are switched off for them.

### Setting it up

1. Create the organisation at sentry.io. The data region (EU or US; there is none in India) cannot
   be changed later. Make three projects: `server` (Node.js, for the API and the worker), `websites`
   (Next.js) and `mobile` (React Native).
2. In the organisation's Security & Privacy settings, turn on **Prevent Storing of IP Addresses** and
   keep **Data Scrubber** on: a second net under ours.
3. Copy each project's DSN (Settings → Client Keys):
   - `api_env`: `SENTRY_DSN` = the `server` one (the worker gets the same by itself);
   - `web_env` and `admin_env`: `SENTRY_DSN` = the `websites` one;
   - Expo (`eas env:create`, production and preview): `EXPO_PUBLIC_SENTRY_DSN` = the `mobile` one.
4. Readable Android crashes need source maps. Create an organisation token (Settings → Auth
   Tokens) and set `SENTRY_ORG`, `SENTRY_PROJECT` and, as a secret, `SENTRY_AUTH_TOKEN`. **Set all three both
   in Expo and wherever `eas update` runs** (the GitHub environment `production-mobile`), then make
   a new build: they change the app's fingerprint, and an update made without them never reaches
   builds made with them.
5. In Sentry, add the alerts by email: a new issue in any project; an issue seen more than 20 times
   in an hour; crash-free sessions under 99 % for a release (docs/03 §13.3).
6. Before the first Play release with it, update the data safety form
   ([play-store.md](../launch/play-store.md)).

### Finding the cause

An issue from the API carries `requestId`: search it in Cloud Logging
(`jsonPayload.requestId="..."`) for the request's route, status, time and the member's id, which
Sentry does not get. The free plan has a monthly limit on errors; each process sends at most 30 a
minute, so an outage cannot use it up at once.

## Alerts

| Alert                                             | Means                                                                                                                                                                                                  | Do                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API 5xx above 2% for 5 minutes                    | The API is failing requests                                                                                                                                                                            | Sentry; Cloud Run logs for `api` (severity ERROR, the `err` field); was there a deploy? Roll back the revision if so (docs/03 §10). Check Supabase status                                                                                                                                      |
| API p95 above 800 ms for 10 minutes               | The API is slow                                                                                                                                                                                        | The dashboard's slowest routes (`latencyMs` in the `request completed` lines); database load in Supabase; Cloud Run instance count (is it at its maximum?)                                                                                                                                              |
| API /healthz failing from 2 regions for 3 minutes | The API is down or not starting                                                                                                                                                                        | Cloud Run revisions and their logs (a missing or invalid setting or secret stops it at startup)                                                                                                                                                                                    |
| Worker scheduled task failed | A purge, export or refresh failed. **At most one notification an hour** | The log line (`task failed`) or Sentry has the task and the error. The 5-minute tasks run again by themselves; after fixing a daily one, start the worker job with the argument `daily` |
| Worker jobs out of attempts                       | A job of that kind failed every retry (one incident per kind; it closes 30 minutes after the dead jobs are fixed)                                                                                      | docs/runbooks/worker.md: find it in `private.jobs`, fix the cause, reset its attempts                                                                                                                                                                                              |
| Worker has not finished a run for 30 minutes      | The worker is not running: Cloud Scheduler is not starting it, or its executions fail or time out                                                                                                      | Cloud Scheduler (`worker-tick`, `worker-daily`) and the worker job's executions and logs; docs/runbooks/worker.md                                                                                                                                                                  |
| Oldest pending job older than 30 minutes          | The worker runs but cannot keep up (runs end at their time limit with jobs left)                                                                                                                       | The worker's `worker run done` lines (`jobsReturned`, `backlogReady`); a slow job kind; docs/runbooks/worker.md                                                                                                                                                                    |
| SOS raised                                        | A member pressed SOS during a visit; their trusted contacts were emailed a live location link. **At most one notification every 5 minutes**: always check the logs for further `safety.sos` events | Look up the session in `public.safety_sessions` by the session id in the log (the log never holds a location; the admin app has no safety view yet). The app shows the member 112, the emergency number; Flatrimony does not dispatch help. Review the related chat and any report |
| New safety report                                 | A new harassment or threat report, or an open report moved up to one: review within 2 hours, 9 AM to 11 PM IST (FR-ADM-05). **At most one notification every 5 minutes**: check the queue for others   | The admin app's report queue, priority 1                                                                                                                                                                                                                                           |
| Sign-in codes sent above the threshold in 10 minutes    | Possibly someone sending codes to many addresses, which uses up Resend's daily limit and hurts the domain's reputation. Counts the Send Email hook's sends (`event: otp.sent`), which every code goes through                                                                | The hook's refusals (`event: otp.refused`) in the API logs; Resend's dashboard; tighten the limits (docs/05 §6.3). Created only once `otp_sms_alert_per_10min` is set (a founder number)                                                                                       |
| Budget at 50/80/100%                              | Spend is rising                                                                                                                                                                                        | The billing report by service (main.tf's budget)                                                                                                                                                                                                                                   |

Alerted elsewhere: new errors and crash spikes (Sentry, above), database health (Supabase's own alerts).

## Testing an alert

Before relying on them, trigger each once in staging: stop the API's revision (uptime), point the
worker at a failing job kind (dead jobs), raise an SOS with a test member (SOS), report a test
member for harassment (safety report), pause Cloud Scheduler's `worker-tick` for 35 minutes (worker
stopped). Each should reach `alert_email` (and the phone, for the urgent ones) within a few minutes.
