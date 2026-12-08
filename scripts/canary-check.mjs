#!/usr/bin/env node
/* eslint-disable no-console -- CLI script: output is the point. */
// Canary check for a production API release (docs/03 §10.3 step 3; T6.8; docs/runbooks/release.md).
//
//   node scripts/canary-check.mjs --project <gcp project> --revision <api revision> --url <rc URL>
//        [--minutes 15] [--interval 60]
//
// While the new revision takes 10% of the API's traffic, every --interval seconds it:
//   - probes the revision's own URL (the `rc` tag): /healthz and /v1/config must answer 200;
//   - reads the revision's Cloud Run metrics over the last 5 minutes (Cloud Monitoring, PromQL):
//     the share of 5xx answers and the p95 latency, with the thresholds of the alerts
//     (modules/platform/monitoring.tf): over 2% with at least 3 errors, or over 800 ms with at
//     least 6 requests a minute.
// Exits 1 at the first breach, after 3 failed probes in a row, or when the metrics could not be
// read 3 rounds in a row; 0 when the time is up. Little traffic is not a failure: the probes still
// run (and count in the metrics). Cloud Run metrics arrive a few minutes late, so the last rounds
// see part of the traffic. The token comes from ACCESS_TOKEN or gcloud.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const LIMITS = {
  errorShare: 0.02,
  minErrors: 3,
  p95Ms: 800,
  minRequestsPerMinute: 6,
  probeFailuresInARow: 3,
  metricsFailuresInARow: 3,
};

/** PromQL for one revision's errors, requests (5-minute increase) and p95 latency (ms). */
export function queries(revision) {
  const sel = (extra = '') =>
    `{monitored_resource="cloud_run_revision",service_name="api",revision_name="${revision}"${extra}}`;
  return {
    errors: `sum(increase(run_googleapis_com:request_count${sel(',response_code_class="5xx"')}[5m]))`,
    requests: `sum(increase(run_googleapis_com:request_count${sel()}[5m]))`,
    p95: `histogram_quantile(0.95, sum by (le) (rate(run_googleapis_com:request_latencies_bucket${sel()}[5m])))`,
  };
}

/** A breach of the alert thresholds, or null. Missing numbers (no traffic yet) are not a breach. */
export function breach({ errors = 0, requests = 0, p95 = null }, limits = LIMITS) {
  if (requests > 0 && errors >= limits.minErrors && errors / requests > limits.errorShare)
    return `5xx ${((100 * errors) / requests).toFixed(1)}% (${errors} of ${requests} in 5 minutes)`;
  if (p95 !== null && requests >= limits.minRequestsPerMinute * 5 && p95 > limits.p95Ms)
    return `p95 latency ${Math.round(p95)} ms over ${requests} requests in 5 minutes`;
  return null;
}

/** The single value of an instant PromQL answer, or null when there is no series. */
export function scalar(body) {
  const r = body?.data?.result;
  if (!Array.isArray(r) || r.length === 0) return null;
  const v = Number(r[0].value?.[1]);
  return Number.isFinite(v) ? v : null;
}

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: 'string' },
      revision: { type: 'string' },
      url: { type: 'string' },
      minutes: { type: 'string', default: '15' },
      interval: { type: 'string', default: '60' },
    },
  });
  if (!values.project || !values.revision || !values.url) {
    console.error('--project, --revision and --url are required');
    process.exit(2);
  }
  const minutes = Number(values.minutes);
  const interval = Number(values.interval);
  if (!(minutes > 0 && minutes <= 60) || !(interval >= 10 && interval <= 600)) {
    console.error('--minutes must be 1 to 60 and --interval 10 to 600');
    process.exit(2);
  }
  if (!/^[a-z0-9-]+$/.test(values.revision)) {
    console.error('--revision must be a Cloud Run revision name');
    process.exit(2);
  }
  const token =
    process.env.ACCESS_TOKEN ??
    execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' }).trim();
  const endpoint = `https://monitoring.googleapis.com/v1/projects/${values.project}/location/global/prometheus/api/v1/query`;
  const q = queries(values.revision);
  const promql = async (query) => {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ query }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Cloud Monitoring answered ${res.status}`);
    return scalar(await res.json());
  };
  const probe = async () => {
    for (const p of ['/healthz', '/v1/config']) {
      const res = await fetch(`${values.url}${p}`, {
        headers: { 'x-app-platform': 'web', 'x-app-version': '0.0.0' },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (res?.status !== 200) return `${p} answered ${res?.status ?? 'nothing'}`;
    }
    return null;
  };

  const end = Date.now() + minutes * 60_000;
  let failedProbes = 0;
  let failedMetrics = 0;
  for (let round = 1; ; round++) {
    const probeFailure = await probe();
    failedProbes = probeFailure ? failedProbes + 1 : 0;
    if (failedProbes >= LIMITS.probeFailuresInARow) {
      console.error(`canary FAIL: ${probeFailure} (${failedProbes} probes in a row)`);
      process.exit(1);
    }
    let numbers;
    try {
      const [errors, requests, p95] = await Promise.all([q.errors, q.requests, q.p95].map(promql));
      numbers = { errors: errors ?? 0, requests: requests ?? 0, p95 };
      failedMetrics = 0;
    } catch (err) {
      failedMetrics += 1;
      console.log(`round ${round}: metrics unavailable (${err.message})`);
      if (failedMetrics >= LIMITS.metricsFailuresInARow) {
        console.error(`canary FAIL: metrics unavailable ${failedMetrics} rounds in a row`);
        process.exit(1);
      }
    }
    if (numbers) {
      const why = breach(numbers);
      console.log(
        `round ${round}: ${numbers.requests} requests, ${numbers.errors} 5xx, p95 ${numbers.p95 === null ? 'n/a' : `${Math.round(numbers.p95)} ms`}${probeFailure ? `; probe: ${probeFailure}` : ''}`,
      );
      if (why) {
        console.error(`canary FAIL: ${why}`);
        process.exit(1);
      }
    }
    if (Date.now() >= end) break;
    await new Promise((r) => setTimeout(r, interval * 1000));
  }
  console.log('canary PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((err) => {
    console.error(`canary check failed: ${err.message}`);
    process.exit(1);
  });
