# --- The operations dashboard (docs/03 §13.2; T6.9) ----------------------------------------------
# API health (requests, server errors, latency, instances; the slowest and failing routes), jobs (dead jobs, the backlog's age) and
# safety events (SOS, safety reports). Database and product numbers live elsewhere (monitoring.tf).

locals {
  dashboard_tiles = [
    { title = "API requests per second", query = "sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m]))" },
    { title = "API server errors (share of requests)", query = "sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\",response_code_class=\"5xx\"}[5m])) / sum(rate(run_googleapis_com:request_count{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m]))" },
    { title = "API latency p50 (ms)", query = "histogram_quantile(0.5, sum by (le) (rate(run_googleapis_com:request_latencies_bucket{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m])))" },
    { title = "API latency p95 (ms)", query = "histogram_quantile(0.95, sum by (le) (rate(run_googleapis_com:request_latencies_bucket{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m])))" },
    { title = "API latency p99 (ms)", query = "histogram_quantile(0.99, sum by (le) (rate(run_googleapis_com:request_latencies_bucket{monitored_resource=\"cloud_run_revision\",service_name=\"api\"}[5m])))" },
    { title = "Cloud Run instances by service", query = "sum by (service_name) (run_googleapis_com:container_instance_count{monitored_resource=\"cloud_run_revision\"})" },
    { title = "Dead-job alert lines per hour (by kind)", query = "sum by (kind) (increase(logging_googleapis_com:user_${google_logging_metric.jobs_dead.name}{monitored_resource=\"cloud_run_job\"}[1h]))" },
    { title = "Oldest pending job (minutes, p99)", query = "histogram_quantile(0.99, sum by (le) (rate(logging_googleapis_com:user_${google_logging_metric.job_backlog_minutes.name}_bucket{monitored_resource=\"cloud_run_job\"}[30m])))" },
    { title = "Sign-in codes sent per 10 minutes", query = "sum(increase(logging_googleapis_com:user_${google_logging_metric.otp_sent.name}{monitored_resource=\"cloud_run_revision\"}[10m]))" },
    { title = "Slowest routes, p95 (ms)", query = "topk(10, histogram_quantile(0.95, sum by (le, route) (rate(logging_googleapis_com:user_${google_logging_metric.route_latency.name}_bucket{monitored_resource=\"cloud_run_revision\"}[30m]))))" },
    { title = "Server errors per hour, by route", query = "sum by (route) (increase(logging_googleapis_com:user_${google_logging_metric.route_errors.name}{monitored_resource=\"cloud_run_revision\"}[1h]))" },
    { title = "SOS and safety reports per day", query = "sum by (event) (increase(logging_googleapis_com:user_${google_logging_metric.safety_events.name}{monitored_resource=\"cloud_run_revision\"}[1d]))" },
  ]
}

resource "google_monitoring_dashboard" "operations" {
  dashboard_json = jsonencode({
    displayName = "Flatrimony operations (${var.environment})"

    mosaicLayout = {
      columns = 12

      tiles = [
        for i, t in local.dashboard_tiles : {
          xPos   = (i % 2) * 6
          yPos   = floor(i / 2) * 4
          width  = 6
          height = 4
          widget = {
            title = t.title

            xyChart = {
              dataSets = [{
                plotType        = "LINE"
                timeSeriesQuery = { prometheusQuery = t.query }
              }]
            }
          }
        }
      ]
    }
  })

  depends_on = [google_project_service.apis]
}
