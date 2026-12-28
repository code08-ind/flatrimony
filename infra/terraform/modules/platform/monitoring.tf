# --- Monitoring: alerts and the dashboard (docs/03 §13; T6.9) -------------------------------------
# Cloud Monitoring on the environment's project. Alerts go to alert_email; the urgent ones (uptime, 5xx,
# SOS, safety reports, OTP abuse; docs/03 §13.3) also go to the Google Cloud mobile app's channels
# listed in alert_mobile_channel_ids (the app creates that channel; see the runbook). Without either
# the policies still open incidents in the console. Log-based alerts read the structured logs the
# API and the worker write (ids and counts only): the worker's `jobs.dead`, `task failed` and `worker
# run done` lines, and the API's `request completed` lines and `event` tags `safety.sos`,
# `safety.report` and `otp.sent`.
#
# Not here: database metrics (Supabase's own dashboard and its log drain), errors with their stack and
# crash-free sessions (Sentry: docs/runbooks/monitoring.md), the product funnel (PostHog, not set up; the admin dashboard shows the daily
# numbers), and the budget alerts (main.tf).

locals {
  alert_channels = var.alert_email == "" ? [] : [google_monitoring_notification_channel.email[0].id]
  push_channels  = concat(local.alert_channels, var.alert_mobile_channel_ids)
  api_host       = trimprefix(google_cloud_run_v2_service.svc["api"].uri, "https://")
}

resource "google_monitoring_notification_channel" "email" {
  count        = var.alert_email == "" ? 0 : 1
  display_name = "Founder email (${var.environment} alerts)"
  type         = "email"
  labels       = { email_address = var.alert_email }

  depends_on = [google_project_service.apis]
}

# --- API: errors, latency, uptime ---------------------------------------------------------------

resource "google_monitoring_alert_policy" "api_errors" {
  display_name          = "API 5xx above 2% for 5 minutes (${var.environment})"
  combiner              = "OR"
  notification_channels = local.push_channels

  conditions {
    display_name = "5xx share of API requests"

    condition_prometheus_query_language {
      query    = "sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\",response_code_class=\"5xx\"}[5m])) / sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m])) > 0.02 and on() sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\",response_code_class=\"5xx\"}[5m])) > 0.01"
      duration = "300s"
    }
  }

  documentation {
    content   = "The API answers more than 2% of requests with a server error (and at least 3 in 5 minutes). Check Sentry, the Cloud Run logs for the api service (severity>=ERROR), the latest deploy, and Supabase status. Runbook: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "api_latency" {
  display_name          = "API p95 latency above 800 ms for 10 minutes (${var.environment})"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "API p95 latency"

    condition_prometheus_query_language {
      query    = "histogram_quantile(0.95, sum by (le) (rate(run_googleapis_com:request_latencies_bucket{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m]))) > 800 and on() sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m])) > 0.1"
      duration = "600s"
    }
  }

  documentation {
    content   = "API p95 latency (NFR-PERF-01 asks for 300 ms on reads) has been over 800 ms for 10 minutes, with at least 6 requests a minute (so the uptime checks alone and a quiet cold start do not page; they are still in the p95). Check the slowest routes on the operations dashboard (latencyMs in the logs), database load, and cold starts. Runbook: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_uptime_check_config" "api_health" {
  display_name     = "API /healthz (${var.environment})"
  timeout          = "10s"
  period           = "60s"
  selected_regions = ["ASIA_PACIFIC", "EUROPE", "USA_VIRGINIA"]

  http_check {
    path         = "/healthz"
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }

  monitored_resource {
    type   = "uptime_url"
    labels = { project_id = var.project_id, host = local.api_host }
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "api_uptime" {
  display_name          = "API /healthz failing from 2 regions for 3 minutes (${var.environment})"
  combiner              = "OR"
  notification_channels = local.push_channels

  conditions {
    display_name = "Uptime check failing"

    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND metric.label.check_id=\"${google_monitoring_uptime_check_config.api_health.uptime_check_id}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "180s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.host"]
      }
    }
  }

  documentation {
    content   = "The API's /healthz fails from at least 2 regions. The service may be down or failing to start: check Cloud Run revisions and logs. Runbook: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

# --- API: per route (docs/03 §13.2) ------------------------------------------------------------------
# From the API's `request completed` lines (apps/api/src/plugins/logging.ts): Cloud Run's own metrics
# do not know the routes. `route` is the pattern (/v1/listings/:id), so there are few values.

resource "google_logging_metric" "route_latency" {
  name            = "api_route_latency_ms"
  filter          = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"api\" AND jsonPayload.message=\"request completed\""
  value_extractor = "EXTRACT(jsonPayload.latencyMs)"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "DISTRIBUTION"
    unit        = "ms"

    labels {
      key        = "route"
      value_type = "STRING"
    }
  }

  label_extractors = { route = "EXTRACT(jsonPayload.route)" }

  bucket_options {
    explicit_buckets {
      bounds = [25, 50, 100, 200, 300, 500, 800, 1200, 2000, 5000, 10000]
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_logging_metric" "route_errors" {
  name   = "api_route_server_errors"
  filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"api\" AND jsonPayload.message=\"request completed\" AND jsonPayload.status>=500"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"

    labels {
      key        = "route"
      value_type = "STRING"
    }
  }

  label_extractors = { route = "EXTRACT(jsonPayload.route)" }

  depends_on = [google_project_service.apis]
}

# SOS and safety reports over time, for the dashboard; the alerts on them are below.
resource "google_logging_metric" "safety_events" {
  name   = "api_safety_events"
  filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"api\" AND jsonPayload.event=(\"safety.sos\" OR \"safety.report\")"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"

    labels {
      key        = "event"
      value_type = "STRING"
    }
  }

  label_extractors = { event = "EXTRACT(jsonPayload.event)" }

  depends_on = [google_project_service.apis]
}

# --- Scheduled tasks: a purge or a refresh that failed ------------------------------------------------
# Such a run still logs `worker run done`, so the worker-stopped alert below stays quiet. The daily
# tasks run once a day: without this a failing data purge would go unnoticed.

resource "google_monitoring_alert_policy" "task_failed" {
  display_name          = "Worker scheduled task failed (${var.environment})"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "A failed task"

    condition_matched_log {
      filter = "resource.type=\"cloud_run_job\" AND jsonPayload.message=\"task failed\""

      label_extractors = { task = "EXTRACT(jsonPayload.task)" }
    }
  }

  alert_strategy {
    notification_rate_limit {
      period = "3600s"
    }
    auto_close = "86400s"
  }

  documentation {
    content   = "A scheduled worker task (data purges, exports, refreshes) failed; the log line and Sentry carry its name and the error. The 5-minute tasks run again by themselves; a daily one waits until the next night: fix the cause, then start the worker job with the argument daily. Runbook: docs/runbooks/worker.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

# --- Jobs: dead jobs and the backlog --------------------------------------------------------------

resource "google_logging_metric" "jobs_dead" {
  name   = "worker_jobs_dead"
  filter = "resource.type=\"cloud_run_job\" AND jsonPayload.alert=\"jobs.dead\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"

    labels {
      key        = "kind"
      value_type = "STRING"
    }
  }

  label_extractors = { kind = "EXTRACT(jsonPayload.kind)" }

  depends_on = [google_project_service.apis]
}

resource "google_logging_metric" "job_backlog_minutes" {
  name            = "worker_job_backlog_oldest_minutes"
  filter          = "resource.type=\"cloud_run_job\" AND jsonPayload.message=\"worker run done\""
  value_extractor = "EXTRACT(jsonPayload.backlogOldestMinutes)"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "DISTRIBUTION"
    unit        = "min"
  }

  bucket_options {
    # 30 is a bucket boundary, so samples up to 30 minutes never estimate above the alert's 30.
    explicit_buckets {
      bounds = [1, 5, 10, 15, 20, 30, 45, 60, 120, 240, 1440]
    }
  }

  depends_on = [google_project_service.apis]
}

# Counts the 5-minute `tick` runs that finished, for the "worker stopped" alert below.
resource "google_logging_metric" "worker_ticks" {
  name   = "worker_tick_runs"
  filter = "resource.type=\"cloud_run_job\" AND jsonPayload.message=\"worker run done\" AND jsonPayload.mode=\"tick\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "worker_stopped" {
  display_name          = "Worker has not finished a run for 30 minutes (${var.environment})"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "No finished worker tick"

    condition_absent {
      filter   = "metric.type=\"logging.googleapis.com/user/${google_logging_metric.worker_ticks.name}\" AND resource.type=\"cloud_run_job\""
      duration = "1800s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  documentation {
    content   = "No 5-minute worker run has finished for 30 minutes: Cloud Scheduler is not starting the job, or its executions fail or time out. Jobs (notifications, purges, matching) are waiting. Check the worker job's executions and Cloud Scheduler. Runbook: docs/runbooks/worker.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "jobs_dead" {
  display_name          = "Worker jobs out of attempts (${var.environment})"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "Dead jobs"

    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/${google_logging_metric.jobs_dead.name}\" AND resource.type=\"cloud_run_job\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["metric.label.kind"]
      }
    }
  }

  # One incident per job kind; it closes 30 minutes after the worker stops logging that kind.
  alert_strategy {
    auto_close = "1800s"
  }

  documentation {
    content   = "A worker job used up its attempts (the log line carries its kind). Find it in private.jobs (done_at null, attempts = max_attempts), fix the cause, then reset its attempts. Runbook: docs/runbooks/worker.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "job_backlog" {
  display_name          = "Oldest pending job older than 30 minutes (${var.environment})"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "Job backlog age"

    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/${google_logging_metric.job_backlog_minutes.name}\" AND resource.type=\"cloud_run_job\""
      comparison      = "COMPARISON_GT"
      threshold_value = 30
      duration        = "0s"

      aggregations {
        alignment_period   = "600s"
        per_series_aligner = "ALIGN_PERCENTILE_99"
      }
    }
  }

  documentation {
    content   = "Jobs are still waiting more than 30 minutes after a worker run: the runs hit their time limit and cannot keep up (a stopped worker raises the worker-stopped alert instead). Runbook: docs/runbooks/worker.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

# --- Safety: SOS and new safety reports (pushed at once) ------------------------------------------

resource "google_monitoring_alert_policy" "sos" {
  display_name          = "SOS raised (${var.environment})"
  combiner              = "OR"
  notification_channels = local.push_channels

  conditions {
    display_name = "An SOS"

    condition_matched_log {
      filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"api\" AND jsonPayload.event=\"safety.sos\""
    }
  }

  alert_strategy {
    notification_rate_limit {
      period = "300s"
    }
    auto_close = "1800s"
  }

  documentation {
    content   = "A member raised an SOS (the log line has the safety session id; never their location). Their trusted contacts were texted. Follow the safety procedure: docs/runbooks/monitoring.md. At most one notification every 5 minutes: check the logs for further safety.sos events."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "safety_report" {
  display_name          = "New safety report (${var.environment})"
  combiner              = "OR"
  notification_channels = local.push_channels

  conditions {
    display_name = "A new or escalated harassment or threat report"

    condition_matched_log {
      filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"api\" AND jsonPayload.event=\"safety.report\""
    }
  }

  alert_strategy {
    notification_rate_limit {
      period = "300s"
    }
    auto_close = "1800s"
  }

  documentation {
    content   = "A harassment or threat report was made (FR-ADM-05: reviewed within 2 hours, 9 AM to 11 PM IST). Open it in the admin app's report queue. At most one notification every 5 minutes: check the logs for further safety.report events. Runbook: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

# --- Auth abuse: sign-in codes sent (only once the founder sets a threshold) ---------------------------
# Counts the Send Email hook's sends, which every code goes through (the client's /v1/auth/otp-guard
# pre-check can be skipped by calling Supabase Auth directly).

resource "google_logging_metric" "otp_sent" {
  name   = "api_otp_sms_sent"
  filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"api\" AND jsonPayload.event=\"otp.sent\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "otp_abuse" {
  count                 = var.otp_sms_alert_per_10min > 0 ? 1 : 0
  display_name          = "Sign-in codes sent above the threshold in 10 minutes (${var.environment})"
  combiner              = "OR"
  notification_channels = local.push_channels

  conditions {
    display_name = "Sign-in codes sent"

    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/${google_logging_metric.otp_sent.name}\" AND resource.type=\"cloud_run_revision\""
      comparison      = "COMPARISON_GT"
      threshold_value = var.otp_sms_alert_per_10min
      duration        = "0s"

      aggregations {
        alignment_period     = "600s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  documentation {
    content   = "More sign-in codes sent than usual: possibly someone sending codes to many addresses (spec §7.2). Check the API logs for event otp.refused (the hook's refusals) and Resend's daily limit; tighten the limits if needed. Runbook: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}
