# --- Monitoring: alerts and the dashboard (docs/03 §13; T6.9) -------------------------------------
# Cloud Monitoring on the staging project. Alerts go to alert_email (and the Google Cloud mobile app,
# once someone signs in to it with that account); without alert_email the policies still open
# incidents in the console. Log-based alerts read the structured logs the API and the worker write
# (ids and counts only): the worker's `jobs.dead` and `worker run done` lines, the API's
# `event: "safety.sos"` and `event: "safety.report"`, and its request lines for the OTP guard.
#
# Not here: database metrics (Supabase's own dashboard and its log drain), crash-free sessions
# (Sentry, not set up), the product funnel (PostHog, not set up; the admin dashboard shows the daily
# numbers), and the budget alerts (main.tf).

locals {
  alert_channels = var.alert_email == "" ? [] : [google_monitoring_notification_channel.email[0].id]
  api_host       = trimprefix(google_cloud_run_v2_service.svc["api"].uri, "https://")
}

resource "google_monitoring_notification_channel" "email" {
  count        = var.alert_email == "" ? 0 : 1
  display_name = "Founder email (staging alerts)"
  type         = "email"
  labels       = { email_address = var.alert_email }

  depends_on = [google_project_service.apis]
}

# --- API: errors, latency, uptime ---------------------------------------------------------------

resource "google_monitoring_alert_policy" "api_errors" {
  display_name          = "API 5xx above 2% for 5 minutes (staging)"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "5xx share of API requests"

    condition_prometheus_query_language {
      query    = "sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\",response_code_class=\"5xx\"}[5m])) / sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m])) > 0.02"
      duration = "300s"
    }
  }

  documentation {
    content   = "The API answers more than 2% of requests with a server error. Check Cloud Run logs for the api service (severity error), the latest deploy, and Supabase status. Runbook: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "api_latency" {
  display_name          = "API p95 latency above 800 ms for 10 minutes (staging)"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "API p95 latency"

    condition_prometheus_query_language {
      query    = "histogram_quantile(0.95, sum by (le) (rate(run_googleapis_com:request_latencies_bucket{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m]))) > 800"
      duration = "600s"
    }
  }

  documentation {
    content   = "API p95 latency (NFR-PERF-01 asks for 300 ms on reads) has been over 800 ms for 10 minutes. Check the slowest routes in the logs (responseTime), database load, and cold starts. Runbook: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_uptime_check_config" "api_health" {
  display_name     = "API /healthz (staging)"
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
  display_name          = "API /healthz failing from 2 regions for 3 minutes (staging)"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "Uptime check failing"

    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND metric.label.check_id=\"${google_monitoring_uptime_check_config.api_health.uptime_check_id}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "180s"

      aggregations {
        alignment_period     = "60s"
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

# --- Jobs: dead jobs and the backlog --------------------------------------------------------------

resource "google_logging_metric" "jobs_dead" {
  name   = "worker_jobs_dead"
  filter = "resource.type=\"cloud_run_job\" AND jsonPayload.alert=\"jobs.dead\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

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
    exponential_buckets {
      num_finite_buckets = 16
      growth_factor      = 2
      scale              = 1
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "jobs_dead" {
  display_name          = "Worker jobs out of attempts (staging)"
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
        alignment_period   = "300s"
        per_series_aligner = "ALIGN_SUM"
      }
    }
  }

  documentation {
    content   = "A worker job used up its attempts (the log line carries its kind). Find it in private.jobs (done_at null, attempts = max_attempts), fix the cause, then reset its attempts. Runbook: docs/runbooks/worker.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "job_backlog" {
  display_name          = "Oldest pending job older than 30 minutes (staging)"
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
    content   = "Jobs are waiting more than 30 minutes: the worker is not running (Cloud Scheduler, the job's executions) or cannot keep up. Runbook: docs/runbooks/worker.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

# --- Safety: SOS and new safety reports (pushed at once) ------------------------------------------

resource "google_monitoring_alert_policy" "sos" {
  display_name          = "SOS raised (staging)"
  combiner              = "OR"
  notification_channels = local.alert_channels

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
    content   = "A member raised an SOS (the log line has the safety session id; never their location). Their trusted contacts were texted. Follow the safety procedure: docs/runbooks/monitoring.md."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "safety_report" {
  display_name          = "New safety report (staging)"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "A new harassment or threat report"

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
    content   = "A harassment or threat report was made (FR-ADM-05: reviewed within 2 hours, 9 AM to 11 PM IST). Open it in the admin app's report queue."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}

# --- Auth abuse: OTP requests (only once the founder sets a threshold) ---------------------------

resource "google_logging_metric" "otp_requests" {
  name   = "api_otp_guard_requests"
  filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"api\" AND jsonPayload.msg=\"incoming request\" AND jsonPayload.req.url=\"/v1/auth/otp-guard\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "otp_abuse" {
  count                 = var.otp_requests_alert_per_10min > 0 ? 1 : 0
  display_name          = "OTP requests above the threshold in 10 minutes (staging)"
  combiner              = "OR"
  notification_channels = local.alert_channels

  conditions {
    display_name = "OTP guard requests"

    condition_threshold {
      filter          = "metric.type=\"logging.googleapis.com/user/${google_logging_metric.otp_requests.name}\" AND resource.type=\"cloud_run_revision\""
      comparison      = "COMPARISON_GT"
      threshold_value = var.otp_requests_alert_per_10min
      duration        = "0s"

      aggregations {
        alignment_period     = "600s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  documentation {
    content   = "More OTP requests than usual: possible SMS pumping (spec §7.2). Check the API logs for the OTP guard's refusals and the SMS vendor's spend; tighten the limits if needed."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.apis]
}
