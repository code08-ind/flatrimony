// node --test scripts/*.test.mjs (CI: setup-and-static)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breach, queries, scalar } from './canary-check.mjs';

test('breaches only on the alert thresholds, with enough traffic', () => {
  assert.equal(breach({ errors: 0, requests: 0, p95: null }), null);
  assert.equal(breach({ errors: 2, requests: 10, p95: 100 }), null); // 20%, but only 2 errors
  assert.match(breach({ errors: 3, requests: 100, p95: 100 }), /^5xx 3\.0%/);
  assert.equal(breach({ errors: 3, requests: 200, p95: 100 }), null); // 1.5%
  assert.equal(breach({ errors: 0, requests: 20, p95: 2000 }), null); // too few requests
  assert.match(breach({ errors: 0, requests: 30, p95: 801 }), /^p95 latency 801 ms/);
  assert.equal(breach({ errors: 0, requests: 30, p95: 800 }), null);
});

test('reads an instant PromQL answer', () => {
  assert.equal(scalar({ data: { result: [{ value: [1, '4.5'] }] } }), 4.5);
  assert.equal(scalar({ data: { result: [] } }), null);
  assert.equal(scalar({ data: { result: [{ value: [1, 'NaN'] }] } }), null);
  assert.equal(scalar(null), null);
});

test('queries one revision of the api service', () => {
  const q = queries('api-00042-abc');
  for (const v of Object.values(q)) {
    assert.match(v, /service_name="api",revision_name="api-00042-abc"/);
  }
  assert.match(q.errors, /response_code_class="5xx"/);
  assert.match(q.p95, /^histogram_quantile\(0\.95/);
});
