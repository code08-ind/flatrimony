#!/usr/bin/env node
/**
 * OWASP ZAP baseline (passive) scan of the web app and the API (spec §7.7; T6.6): spiders each
 * target for a minute, reports every alert, and fails only on high-risk ones (PRD §14: "OWASP ZAP
 * scan has no high findings"). Medium and lower are printed for review (docs/runbooks/security-
 * checklist.md lists the accepted ones).
 *
 *   node scripts/zap-baseline.mjs                       # CI (Linux): targets on localhost
 *   ZAP_HOST=host.docker.internal node scripts/zap-baseline.mjs   # Docker Desktop (macOS)
 *   ZAP_TARGETS="https://staging.example/en https://api.staging.example/v1/config" node ...
 *
 * Needs Docker. Reports go to $ZAP_OUT (default ./zap-reports), one JSON per target.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ZAP 2.17.1 (`stable`), pinned by digest (supply chain, docs/03 §14); update deliberately.
const IMAGE =
  'ghcr.io/zaproxy/zaproxy@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c';
const host = process.env.ZAP_HOST ?? 'localhost';
const targets = (process.env.ZAP_TARGETS ?? `http://${host}:3000/en http://${host}:8080/v1/config`)
  .split(/\s+/)
  .filter(Boolean);
const out = resolve(process.env.ZAP_OUT ?? 'zap-reports');
mkdirSync(out, { recursive: true });
chmodSync(out, 0o777); // ZAP runs as its own user inside the container

const RISK = ['Informational', 'Low', 'Medium', 'High'];
let high = 0;
for (const [i, target] of targets.entries()) {
  const report = `zap-${i}.json`;
  try {
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        ...(host === 'localhost' ? ['--network', 'host'] : []),
        '-v',
        `${out}:/zap/wrk:rw`,
        IMAGE,
        'zap-baseline.py',
        '-t',
        target,
        '-m',
        '1',
        '-I',
        '-J',
        report,
      ],
      // ZAP's own output (progress and errors) goes to the log, so a failed scan says why.
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
  } catch (err) {
    // -I: warnings never fail the run; anything else (an unreachable target) does.
    console.error(`ZAP could not scan ${target}`);
    throw err;
  }
  const data = JSON.parse(readFileSync(`${out}/${report}`, 'utf8'));
  const alerts = (data.site ?? []).flatMap((s) => s.alerts ?? []);
  console.log(`\n${target}: ${alerts.length} alert type(s)`);
  for (const a of alerts.sort((x, y) => Number(y.riskcode) - Number(x.riskcode))) {
    const risk = Number(a.riskcode);
    if (risk >= 3) high += 1;
    console.log(`  [${RISK[risk]}] ${a.name} (${a.pluginid}) x${a.count}`);
  }
}
if (high) {
  console.error(`\n${high} high-risk ZAP finding(s): fix before merging.`);
  process.exit(1);
}
console.log('\nNo high-risk findings.');
